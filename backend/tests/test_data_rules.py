"""Règles de données de l'agence : une donnée absente n'est ni zéro, ni normale,
ni une panne ; l'état d'une source est unique ; les secrets restent secrets."""
import asyncio
from datetime import UTC, datetime, timedelta

import pytest
from collector.cycle import run_cycle
from collector.merge import attach_alerts, merge_nodes
from integrations.base import ToolUnavailable, _safe_error
from integrations.centreon import _last_check
from integrations.formulas import confirmed_state, freshness, in_service_pct, measure_interval_s
from integrations.models import Alert, Node
from integrations.zabbix import _host_state

from app.services import interop_service, kpi_service, live_service
from tests.fakes import FakeSource, MemoryStore

NOW = datetime.now(UTC)
OLD = NOW - timedelta(hours=3)


def node(**kw):
    return Node(**{"tool": "zabbix", "ref": "1", "name": "PA-RTR-01", "state": "up", **kw})


def alert(**kw):
    return Alert(**{"tool": "zabbix", "ref": "a", "severity": "high", "message": "m",
                    "since": NOW, "node_ref": "1", **kw})


# -- états ---------------------------------------------------------------
@pytest.mark.parametrize("state", ["up", "down", "degraded"])
def test_old_measure_proves_no_state(state):
    assert confirmed_state(state, OLD) == "silent"
    assert confirmed_state(state, NOW) == state


def test_maintenance_and_undated_states_are_kept():
    assert confirmed_state("maintenance", OLD) == "maintenance"
    assert confirmed_state("up", None) == "up"


def test_never_measured_zabbix_item_is_not_a_failure():
    item = {"key_": "icmpping", "lastvalue": "0", "lastclock": "0", "status": "0"}
    assert _host_state({"items": [item]}, []) == "silent"
    measured = {**item, "lastclock": str(int(NOW.timestamp()))}
    assert _host_state({"items": [measured]}, []) == "down"


def test_centreon_last_check_formats():
    assert abs((NOW - _last_check("1h 4m 12s")).total_seconds() - 3852) < 10
    assert _last_check("2026-11-25T10:00:00+00:00").hour == 10
    assert NOW - _last_check("2M 1w") > timedelta(minutes=5)
    assert _last_check("illisible") is None and _last_check(None) is None


def test_silent_tool_does_not_contradict_a_measuring_tool():
    merged, _ = merge_nodes([
        node(ip="10.0.0.1", hostname="r1"),
        node(tool="centreon", ref="9", ip="10.0.0.1", hostname="r1", state="silent"),
    ])
    assert len(merged) == 1 and merged[0].state == "up" and not merged[0].state_conflict


@pytest.mark.parametrize("change, expected", [
    ({}, "degraded"), ({"severity": "medium"}, "degraded"), ({"severity": "info"}, "up"),
    ({"stale": True}, "up"), ({"frozen": True}, "up"), ({"kind": "itsm_ticket"}, "up"),
])
def test_alert_makes_an_up_node_disturbed(change, expected):
    merged, _ = merge_nodes([node()])
    attach_alerts(merged, [alert(**change)])
    assert merged[0].state == expected


@pytest.mark.parametrize("state", ["unknown", "down", "maintenance"])
def test_alert_never_changes_another_state(state):
    merged, _ = merge_nodes([node(state=state)])
    attach_alerts(merged, [alert()])
    assert merged[0].state == state


def test_inventory_presence_is_not_an_observation():
    merged, _ = merge_nodes([node(state="silent")])
    assert merged[0].last_measured_at is None
    merged, _ = merge_nodes([node(state="silent", measured_at=OLD)])
    assert merged[0].last_measured_at == OLD.isoformat()
    assert live_service.last_seen_at({"last_measured_at": None, "sources": {"zabbix": "1"}},
                                     {"zabbix": NOW.isoformat()}) is None


# -- collecte ------------------------------------------------------------
def test_abnormal_empty_answer_keeps_last_inventory_as_unknown():
    store, source = MemoryStore(), FakeSource("zabbix", nodes=[node()])
    asyncio.run(run_cycle({"zabbix": source}, store, 5))
    assert store.nodes[0].state == "up"

    class NoRights(FakeSource):
        collection_warnings: list = []

        async def fetch_nodes(self):
            self.collection_warnings.append("aucun hôte visible")
            return []

    asyncio.run(run_cycle({"zabbix": NoRights("zabbix")}, store, 5))
    assert [n.state for n in store.nodes] == ["unknown"]
    assert store.health[-1].partial and store.health[-1].nodes is None

    # Reprise après rétablissement : l'état mesuré revient, sans doublon.
    asyncio.run(run_cycle({"zabbix": source}, store, 5))
    assert [n.state for n in store.nodes] == ["up"]


def test_last_success_and_error_are_recorded_and_survive_recovery():
    store, source = MemoryStore(), FakeSource("zabbix", nodes=[node()])
    asyncio.run(run_cycle({"zabbix": source}, store, 5))
    success = store.tool_logs["zabbix"]["last_success_at"]
    down = FakeSource("zabbix", reachable=False, error="HTTP 503")
    asyncio.run(run_cycle({"zabbix": down}, store, 5))
    assert store.tool_logs["zabbix"]["last_success_at"] == success
    asyncio.run(run_cycle({"zabbix": source}, store, 5))
    assert store.tool_logs["zabbix"]["last_error"] == "HTTP 503"


def test_failed_measures_are_reported_not_silent():
    class NoMeasures(FakeSource):
        async def fetch_fleet_latest(self):
            raise ToolUnavailable("zabbix", "password=topsecret")

    store = MemoryStore()
    asyncio.run(run_cycle({"zabbix": NoMeasures("zabbix", nodes=[node()])}, store, 5))
    health = store.health[-1]
    assert health.reachable and health.metrics is None
    assert "mesures non lues" in health.notes[0] and "topsecret" not in health.notes[0]


# -- état unique des sources ----------------------------------------------
@pytest.mark.parametrize("tool, stale, until, log, expected", [
    ({"not_configured": True}, True, None, {}, "not_configured"),
    ({"never_collected": True}, True, None, {}, "unknown"),
    ({"never_collected": True}, True, None, {"last_success_at": "x"}, "stale"),
    ({"reachable": True, "nodes": 3}, True, None, {}, "stale"),
    ({"reachable": False}, False, None, {}, "error"),
    ({"reachable": False, "partial": True}, False, None, {}, "partial"),
    ({"reachable": True, "nodes": 3}, False, "2026-08-07", {}, "stopped"),
    ({"reachable": True, "nodes": 3, "notes": ["x"]}, False, None, {}, "partial"),
    ({"reachable": True, "nodes": 0, "alerts": 0}, False, None, {}, "no_data"),
    ({"reachable": True, "nodes": 3, "alerts": 0}, False, None, {}, "ok"),
])
def test_source_state(tool, stale, until, log, expected):
    assert interop_service.source_state(tool, stale, until, log) == expected
    assert expected in interop_service.STATE_LABEL


def _status(monkeypatch, role):
    async def tools():
        return [{"tool": "itop", "configured": True, "reachable": False,
                 "error": "HTTP 403 sur 10.1.1.1", "checked_at": NOW.isoformat()}]

    def value(result):
        async def read(*_args):
            return result
        return read

    monkeypatch.setattr(live_service, "get_tools_health", tools)
    for name, result in (
        ("source_collected_at", {}), ("frozen_sources", {}), ("get_meta", {}),
        ("snapshot_age_s", 1.0), ("is_stale", False),
        ("tool_log", {"last_success_at": OLD.isoformat(), "last_error": "HTTP 403"}),
    ):
        monkeypatch.setattr(live_service, name, value(result))
    monkeypatch.setattr(interop_service, "_nodes_by_tool", value({}))
    return asyncio.run(interop_service.status(role))


def test_status_gives_every_requested_field(monkeypatch):
    result = _status(monkeypatch, "chef_noc")
    row = result["tools"][0]
    assert row["state"] == "error" and row["failing"]
    assert row["last_success_at"] == OLD.isoformat()
    assert 10700 < row["data_age_s"] < 10900
    assert row["nb_nodes"] is None  # inconnu, pas zéro
    assert row["last_error"] == "HTTP 403" and "SLA" in row["kpis"]
    assert result["tools_total"] == 1 and result["tools_healthy"] == 0


def test_field_agent_sees_the_failure_but_not_the_raw_error(monkeypatch):
    row = _status(monkeypatch, "agent_terrain")["tools"][0]
    assert row["failing"] and row["error"] is None and row["last_error"] is None


# -- jamais zéro à la place d'une donnée absente -----------------------------
def test_unread_source_is_unavailable_not_zero(monkeypatch):
    async def meta():
        return {"source_data": {"itop": {"alerts": {"collected_at": None}},
                                "zabbix": {"alerts": {"collected_at": NOW.isoformat()}}}}

    monkeypatch.setattr(live_service, "_meta_or_empty", meta)
    assert asyncio.run(live_service.never_read("alerts", ("itop",))) is True
    assert asyncio.run(live_service.never_read("alerts", live_service.ALERT_TOOLS)) is False

    from app.services.geo_service import mask_unread
    row = {"incidents": 0, "alerts": 2}
    asyncio.run(mask_unread([row]))
    assert row == {"incidents": None, "alerts": 2}


def test_health_score_declares_missing_alerts():
    score = kpi_service.health_score(99.0, 0, None, 10, 10)
    assert "alerts" in score["missing"]


# -- secrets -----------------------------------------------------------------
@pytest.mark.parametrize("text", [
    "password=S3cr3t!", "token: S3cr3t!", '{"auth_pwd": "S3cr3t!"}',
    "Authorization: Bearer S3cr3t!abcdefgh".replace("!", ""), "https://u:S3cr3t!@h/x",
])
def test_errors_never_carry_secrets(text):
    assert "S3cr3t" not in _safe_error(text)


# -- référentiel affiché (INC-23, INC-35, AM-31) -------------------------------
def _curated(*nodes):
    from collector.curate import curate
    merged, _ = merge_nodes(list(nodes))
    return curate(merged)


def test_spellings_are_merged_inside_one_province_only():
    nodes, report = _curated(
        node(ref="1", site="Zorgho", province="Ganzourgou"),
        node(ref="2", site="Zorgho", province="Ganzourgou"),
        node(ref="3", site="Zôrgho", province=None),
        node(ref="4", site="ZORGHO", province="Passoré"),
    )
    # « ZORGHO » a deux provinces possibles pour l'équipement sans province,
    # qui n'est donc rattaché à aucune.
    by_ref = {n.sources["zabbix"]: n.site for n in nodes}
    assert by_ref["1"] == by_ref["2"] == "Zorgho" and by_ref["4"] == "ZORGHO"
    nodes, report = _curated(
        node(ref="1", site="Zorgho", province="Ganzourgou"), node(ref="3", site="Zôrgho"),
    )
    assert {n.site for n in nodes} == {"Zôrgho"}
    assert report["site_spellings"] == [
        {"kept": "Zôrgho", "names": ["Zorgho", "Zôrgho"], "nodes": 2}
    ]


def test_test_sites_never_hide_a_supervised_node():
    nodes, report = _curated(
        node(ref="1", name="real", site="Grenoble"),
        node(tool="itop", ref="9", name="demo", site="Bordeaux", state="unknown"),
    )
    assert [(n.name, n.site) for n in nodes] == [("real", None)]
    assert report["test_sites"]["removed"] == report["test_sites"]["cleared"] == 1


@pytest.mark.parametrize("name, expected", [
    ("PA-RTR-01", "Router"), ("OUAG-MDENP_ANPTIC-RT01", "Router"), ("PA-SW-02", "Switch"),
    ("PA2BONI", None), ("PA-SW-RT-01", None), (None, None),
])
def test_role_from_name(name, expected):
    from collector.curate import role_from_name
    assert role_from_name(name) == expected


@pytest.mark.parametrize("raw, expected", [
    ("host", ("Hôte", None, None)),
    ("NetworkDevice", ("Équipement réseau", None, None)),
    ("Router", ("Équipement réseau", "Routeur", None)),
    ("Server", ("Serveur", None, None)),
    ("VirtualMachine", ("Machine virtuelle", None, None)),
    ("7750 SR-7", ("Équipement réseau", "Routeur", "7750 SR-7")),   # un MODÈLE, pas un type
    ("UPS", ("Onduleur", None, None)),                          # hors des 4 : pas inventé
    ("Équipement réseau", ("Équipement réseau", None, None)),   # déjà normalisé
    ("Routeur", ("Équipement réseau", "Routeur", None)),
    ("Bidule", ("Bidule", None, None)),
    # Cas réels du parc : libellés libres d'iTop et modèle publié comme type.
    ("Routeur de site (fibre)", ("Équipement réseau", "Routeur", None)),
    ("Routeur de cœur", ("Équipement réseau", "Routeur", None)),
    ("Commutateur de distribution", ("Équipement réseau", "Commutateur", None)),
    ("Terminal VSAT", ("Équipement réseau", "Terminal VSAT", None)),
    ("Wavence UBT-SA", ("Équipement réseau", "Faisceau hertzien", "Wavence UBT-SA")),
    (None, (None, None, None)),
])
def test_type_role_and_model_are_three_fields(raw, expected):
    from integrations.normalize import classify_type
    assert classify_type(raw) == expected


@pytest.mark.parametrize("model, expected", [
    ("WS-C2960X-24PS-L", ("Équipement réseau", "Commutateur")),
    ("Catalyst 37xx Switch Stack", ("Équipement réseau", "Commutateur")),
    ("ASR-920-10SZ-PD", ("Équipement réseau", "Routeur")),
    ("CISCO2921/K9", ("Équipement réseau", "Routeur")),
    ("CCR1072-1G-8S+", ("Équipement réseau", "Routeur")),
    ("7705 SAR-8", ("Équipement réseau", "Routeur")),
    ("VirtualBox", ("Machine virtuelle", None)),
    ("V2", None), ("SparX-IV_34", None), (None, None),   # ne disent rien
])
def test_known_model_families(model, expected):
    from integrations.normalize import classify_model
    assert classify_model(model) == expected


def test_model_completes_a_missing_type_but_never_contradicts_one():
    nodes, _ = _curated(
        node(ref="1", name="abc", details={"inventory": {"model": "WS-C3850-48P-S"}}),
        node(
            ref="2",
            name="def",
            node_type="Server",
            details={"inventory": {"model": "WS-C3850-48P-S"}},
        ),
    )
    by_ref = {n.sources["zabbix"]: n for n in nodes}
    assert (by_ref["1"].node_type, by_ref["1"].role, by_ref["1"].node_type_inferred) == (
        "Équipement réseau",
        "Commutateur",
        True,
    )
    assert (by_ref["2"].node_type, by_ref["2"].role) == ("Serveur", None)


def test_inventory_is_normalized_in_french_with_distinct_model_and_role():
    nodes, _ = _curated(
        node(
            ref="1",
            name="PA-RTR-01",
            node_type="host",
            details={"inventory": {"model": "Cisco ISR 4331"}},
        ),
        node(ref="2", name="SRV-WEB", node_type="7750 SR-7"),
        node(ref="3", name="PA2BONI", node_type=None),
    )
    by_ref = {n.sources["zabbix"]: n for n in nodes}
    # Type « host » + nom SITE-RTR-NN : routeur, modèle lu dans l'inventaire.
    assert (by_ref["1"].node_type, by_ref["1"].role, by_ref["1"].model) == (
        "Équipement réseau",
        "Routeur",
        "Cisco ISR 4331",
    )
    assert (by_ref["2"].node_type, by_ref["2"].model) == ("Équipement réseau", "7750 SR-7")
    # Rien de publié : rien d'inventé.
    assert (by_ref["3"].node_type, by_ref["3"].role, by_ref["3"].model) == (None, None, None)


def test_declared_type_wins_and_inferred_type_is_flagged():
    nodes, _ = _curated(
        node(ref="1", details={"inventory": {"type": "Pare-feu"}}),
        node(ref="2", name="PA-SW-02"),
        node(ref="3", name="PA-SW-03", node_type="Server"),
    )
    got = {n.sources["zabbix"]: (n.node_type, n.role, n.node_type_inferred) for n in nodes}
    # Normalisé en français (INC-33) : la catégorie en type, le détail en rôle.
    assert got == {
        "1": ("Équipement réseau", "Pare-feu", False),
        "2": ("Équipement réseau", "Commutateur", True),
        "3": ("Serveur", None, False),
    }


def test_previous_period_is_the_adjacent_window_on_the_same_sample(monkeypatch):
    from app.services import history_service, metrics_service

    calls = []

    async def series(item, metric, start, end):
        calls.append((item["id"], start, end))
        return {"points": [], "errors": []}

    monkeypatch.setattr(history_service, "serves_history", lambda tool: True)
    monkeypatch.setattr(history_service, "fetch_node_series", series)
    nodes = [{"id": str(i), "sources": {"zabbix": str(i)}} for i in range(20)]
    for previous in (False, True):
        asyncio.run(
            metrics_service.network_series("latency_ms", "24h", 5, nodes=nodes, previous=previous)
        )
    now, before = calls[:5], calls[5:]
    assert [c[0] for c in now] == [c[0] for c in before]
    assert before[0][2] - before[0][1] == now[0][2] - now[0][1]
    assert abs(before[0][2] - now[0][1]) < timedelta(minutes=2)


# -- fraîcheur en intervalles réels (KPI-17, KPI-27) ---------------------------
@pytest.mark.parametrize(
    "intervals, level", [(1, "fresh"), (2, "fresh"), (2.1, "late"), (5, "late"), (5.1, "expired")]
)
def test_freshness_thresholds(intervals, level):
    assert freshness(intervals * 600, 600) == level
    assert freshness(None, 600) == "never"


def test_freshness_follows_the_real_check_period(monkeypatch):
    monkeypatch.setenv("COLLECT_INTERVAL_S", "60")
    seen = NOW - timedelta(minutes=20)
    assert confirmed_state("up", seen, 60) == "silent"  # contrôlé chaque minute
    assert confirmed_state("up", seen, 3600) == "up"  # contrôlé chaque heure
    assert measure_interval_s(10) == 60  # jamais moins que la collecte


def test_zabbix_delay_is_read():
    from integrations.zabbix import _delay_s

    assert [_delay_s(x) for x in ("30s", "1m", "2h", "60", "1m;30s/1-5,9:00-18:00")] == [
        30,
        60,
        7200,
        60,
        60,
    ]
    assert [_delay_s(x) for x in ("0", "{$DELAY}", None, "")] == [None] * 4


# -- une seule formule, les mêmes nombres partout ------------------------------
def test_every_aggregate_gives_the_same_in_service_rate():
    from collector.trend import _STATES, sample

    from app.services.geo_service import kpis
    from app.services.node_service import supervision_coverage

    states = ["up"] * 6 + ["degraded"] * 2 + ["down"] * 2 + ["unknown"] * 5 + ["maintenance"] * 3
    nodes = [
        {
            "id": str(i),
            "name": f"n{i}",
            "site": "S",
            "organisation": "O",
            "state": s,
            "sources": {"zabbix": str(i)},
        }
        for i, s in enumerate(states)
    ]
    fleet = asyncio.run(live_service.fleet_summary(nodes, []))
    site = asyncio.run(live_service.sites_summary(nodes, []))[0]
    org = asyncio.run(live_service.summarise_organisations(nodes))[0]
    area = kpis(nodes, [], [])
    merged, _ = merge_nodes([node(ref=str(i), name=f"n{i}", state=s) for i, s in enumerate(states)])
    point = sample(merged, [], set(), NOW)["g"]
    assert {
        fleet["fleet_availability_pct"],
        site["availability_pct"],
        org["availability_pct"],
        area["availability_pct"],
        point["av"],
    } == {60.0}
    assert {
        fleet["nodes_unsupervised"],
        site["unsupervised"],
        org["unsupervised"],
        area["unsupervised"],
    } == {5}
    coverage = asyncio.run(supervision_coverage(nodes))
    assert (coverage["monitored_assets"], coverage["coverage_pct"]) == (10, 66.7)
    assert in_service_pct({"unknown": 4}) is None and "unk" in _STATES.values()
    assert area["zone_state"] == "critical"
    assert kpis([{"state": "unknown"}], [], [])["zone_state"] == "unsupervised"


def test_stalled_collector_makes_every_state_unknown(monkeypatch):
    fleet = [{"id": "1", "state": "up"}, {"id": "2", "state": "maintenance"}]
    stamp = {"at": NOW}

    async def read(key):
        return fleet if key == live_service.KEY_NODES else {"collected_at": stamp["at"].isoformat()}

    monkeypatch.setattr(live_service, "_read_cached", read)
    assert asyncio.run(live_service.get_nodes()) is fleet
    stamp["at"] = NOW - timedelta(days=1)
    states = [n["state"] for n in asyncio.run(live_service.get_nodes())]
    assert states == ["unknown", "maintenance"] and fleet[0]["state"] == "up"
    assert asyncio.run(live_service.get_nodes()) is asyncio.run(live_service.get_nodes())


def test_month_trend_and_ranking_share_the_journal(monkeypatch):
    from types import SimpleNamespace as Row

    from app.services import availability_service as av

    lo = datetime(2026, 10, 1, tzinfo=UTC)
    rows = [
        Row(
            started_at=lo,
            ended_at=lo + timedelta(hours=36),
            last_seen_at=None,
            state="up",
            node_id="a",
            name="a",
            site="S",
            region=None,
            province=None,
        ),
        Row(
            started_at=lo + timedelta(hours=36),
            ended_at=lo + timedelta(hours=48),
            last_seen_at=None,
            state="down",
            node_id="a",
            name="a",
            site="S",
            region=None,
            province=None,
        ),
        Row(
            started_at=lo + timedelta(hours=48),
            ended_at=lo + timedelta(hours=96),
            last_seen_at=None,
            state="unknown",
            node_id="a",
            name="a",
            site="S",
            region=None,
            province=None,
        ),
    ]
    monkeypatch.setattr(
        av, "_subjects", lambda *a, **k: ({"a": (rows, av.OBSERVATION, None)}, None)
    )
    hi = lo + timedelta(days=4)
    days = av.daily(None, lo, hi)
    assert {d: v["availability_pct"] for d, v in days.items()} == {
        "2026-10-01": 100.0,
        "2026-10-02": 50.0,
    }  # non supervisé : aucun jour inventé
    ranking = av.ranking(None, start=lo, end=hi)
    assert ranking["average_pct"] == 75.0 == av.by_site(None, lo, hi)["S"]
    assert ranking["basis"]["start"] == lo.isoformat() and ranking["basis"]["computed_at"]


# -- référentiel des KPI ----------------------------------------------------------
def test_catalog_has_the_29_kpis_with_a_complete_sheet():
    from app.services.kpi_catalog import CATALOG, EVALUATORS

    assert [k["id"] for k in CATALOG] == [f"KPI-{i:02d}" for i in range(1, 30)]
    assert set(EVALUATORS) == {k["id"] for k in CATALOG}
    for kpi in CATALOG:
        for field in (
            "definition",
            "formula",
            "unit",
            "source",
            "frequency",
            "screen",
            "thresholds",
        ):
            assert kpi[field], (kpi["id"], field)
        assert kpi["thresholds_status"].startswith("proposition")


def test_uncomputable_kpis_say_what_is_missing_and_never_show_a_value(monkeypatch):
    from app.services import kpi_catalog

    async def no_snapshot(*_a, **_k):
        raise live_service.SnapshotUnavailable()

    monkeypatch.setattr(kpi_catalog.geo_service, "scoped", no_snapshot)
    monkeypatch.setattr(kpi_catalog.kpi_service, "live_summary", no_snapshot)
    monkeypatch.setattr(live_service, "snapshot_age_s", no_snapshot)
    result = asyncio.run(
        kpi_catalog.evaluate(None, {}, 24, ["KPI-02", "KPI-04", "KPI-17", "KPI-23", "KPI-25"])
    )
    for kpi in result["kpis"]:
        assert kpi["status"] == "unavailable" and kpi["value"] is None
        assert kpi["missing"] and kpi["missing_source"]
    by_id = {k["id"]: k for k in result["kpis"]}
    assert by_id["KPI-04"]["prerequisites"] and by_id["KPI-25"]["prerequisites"]
    assert by_id["KPI-02"]["missing_source"] == "collecteur du NOC"
    assert result["period"]["hours"] == 24 and result["computed_at"]


def test_ack_rate_counts_only_dated_acknowledgements():
    from types import SimpleNamespace as R

    from app.services import availability_service as av

    t = NOW - timedelta(hours=2)
    rows = [
        R(node_id="a", opened_at=t, acknowledged_at=t + timedelta(minutes=5), acknowledged=True),
        R(node_id="a", opened_at=t, acknowledged_at=t + timedelta(hours=1), acknowledged=True),
        R(node_id="a", opened_at=t, acknowledged_at=None, acknowledged=False),
        R(node_id="a", opened_at=t, acknowledged_at=None, acknowledged=True),
    ]

    class Q:
        def __init__(self, *a):
            pass

        def filter(self, *a):
            return self

        def all(self):
            return rows

    db = type("Db", (), {"query": lambda self, *a: Q()})()
    assert av.ack_rate(db, t - timedelta(hours=1), NOW) == {
        "critical": 3,
        "acknowledged": 1,
        "undated": 1,
        "rate_pct": 33.3,
    }
    assert av.alerts_opened(db, t, NOW, exclude={"a"})["count"] == 0


def test_mtta_follows_the_evaluated_period(monkeypatch):
    """INC-34 : KPI-05 (MTTA) est lu sur la période évaluée, pas sur 30 j fixes."""
    from app.services import kpi_catalog

    seen = {}

    async def summary(_db, **kwargs):
        seen.update(kwargs)
        return {"alerts_mtta_minutes": 12.0, "alerts_mtta_count": 4}

    async def no_sla(*_a, **_k):
        raise live_service.SnapshotUnavailable()

    monkeypatch.setattr(kpi_catalog.kpi_service, "live_summary", summary)
    monkeypatch.setattr(kpi_catalog._Context, "sla", no_sla, raising=False)
    result = asyncio.run(kpi_catalog.evaluate(None, {}, 168, ["KPI-05"]))
    assert seen["mtta_days"] == 7
    assert result["kpis"][0]["value"] == 12.0
