import asyncio

from app.services import geo_service, history_service, metrics_service


def test_network_snapshot_scopes_live_metrics_and_alerts_to_site(monkeypatch):
    nodes = [
        {
            "id": "node-a",
            "name": "RT-A",
            "site": "Ouagadougou",
            "state": "up",
            "sources": {"zabbix": "101"},
        },
        {
            "id": "node-b",
            "name": "RT-B",
            "site": "Bobo-Dioulasso",
            "state": "down",
            "sources": {"zabbix": "102"},
        },
        {
            "id": "node-c",
            "name": "SW-C",
            "site": "Ouagadougou",
            "state": "silent",
            "sources": {"centreon": "103"},
        },
    ]
    alerts = [
        {"tool": tool, "ref": ref, "node_ref": node_ref, "severity": severity}
        for tool, ref, node_ref, severity in (
            ("zabbix", "1", "101", "medium"),
            ("zabbix", "2", "102", "critical"),
            ("centreon", "3", "103", "critical"),
        )
    ]
    latest = {
        "zabbix:101": {"latency_ms": 20.0},
        "zabbix:102": {"latency_ms": 400.0},
        "centreon:103": {"latency_ms": 40.0},
    }

    async def get_nodes():
        return [dict(node) for node in nodes]

    async def get_alerts():
        return [dict(alert) for alert in alerts]

    async def get_latest():
        return latest

    async def snapshot_age_s():
        return 1

    async def is_stale():
        return False

    async def no_windows(_at=None):
        return []

    live = metrics_service.live_service
    monkeypatch.setattr(live, "get_nodes", get_nodes)
    monkeypatch.setattr(live, "get_alerts", get_alerts)
    monkeypatch.setattr(live, "get_latest", get_latest)
    monkeypatch.setattr(live, "snapshot_age_s", snapshot_age_s)
    monkeypatch.setattr(live, "is_stale", is_stale)
    monkeypatch.setattr(geo_service.node_service, "active_windows", no_windows)

    # Même chemin que GET /network/snapshot : périmètre, puis indicateurs.
    async def snapshot():
        scoped_nodes, scoped_alerts, _incidents = await geo_service.scoped(
            None, site="Ouagadougou"
        )
        return await metrics_service.network_snapshot(None, scoped_nodes, scoped_alerts)

    result = asyncio.run(snapshot())

    assert result["nodes_total"] == 2
    assert result["nodes_up"] == 1
    assert result["nodes_down"] == 0
    assert result["nodes_silent"] == 1
    # Un équipement muet n'est pas supervisé : ni disponible ni en panne,
    # il sort du dénominateur et est compté à part (AM-29).
    assert result["fleet_availability_pct"] == 100.0
    assert result["nodes_unsupervised"] == 1
    assert result["alerts_total"] == 2
    assert result["alerts_critical"] == 1
    assert result["tools_covering"] == 2
    # Bobo-Dioulasso (400 ms) est hors périmètre.
    assert result["avg_latency_ms"] == 30.0


def test_three_day_history_window_is_exactly_three_days():
    start, end = history_service.resolve_window("3d", None, None)

    assert (end - start).total_seconds() == 3 * 24 * 60 * 60


def test_percentile_p95_ignores_isolated_peak():
    from app.services.metrics_service import percentile

    values = [10.0] * 99 + [1000.0]
    assert percentile(values, 95) == 10.0
    assert percentile([1.0, 2.0, 3.0, 4.0, 5.0], 50) == 3.0
    assert round(percentile([1.0, 2.0], 95), 2) == 1.95


# -- Performance réseau : seuils, mesures calculées, liens (KPI-19 à KPI-24) ----
from datetime import datetime, timezone  # noqa: E402

from app.core import config  # noqa: E402

T = datetime(2025, 1, 1, tzinfo=timezone.utc)


def _iso(minute):
    return datetime(2025, 1, 1, 8, minute, tzinfo=timezone.utc).isoformat()


def test_thresholds_follow_the_agency_proposal_and_the_link_class():
    assert config.METRIC_BANDS["latency_ms"]["default"] == (50.0, 150.0)
    assert config.METRIC_BANDS["packet_loss_pct"]["default"] == (0.5, 2.0)
    assert config.METRIC_BANDS["bandwidth_util_pct"]["default"] == (70.0, 85.0)
    bands = config.METRIC_BANDS
    assert bands["cpu_pct"]["default"] == bands["ram_pct"]["default"] == (80.0, 90.0)
    # Une latence de VSAT n'est pas jugée comme une latence de fibre.
    assert bands["latency_ms"]["vsat"][0] > bands["latency_ms"]["default"][1]
    # Une classe sans valeur propre reprend la valeur par défaut.
    assert config.METRIC_BANDS["cpu_pct"]["vsat"] == config.METRIC_BANDS["cpu_pct"]["default"]
    assert config.link_class({"role": "Terminal VSAT"}) == "vsat"
    assert config.link_class({"role": "Faisceau hertzien"}) == "radio"
    assert config.link_class({"role": "Routeur"}) == config.link_class(None) == "default"


def test_threshold_band_rejects_an_inverted_override(monkeypatch):
    monkeypatch.setenv("THRESHOLD_TEST", "150,50")
    assert config._band("THRESHOLD_TEST", "50,150") == (50.0, 150.0)
    monkeypatch.setenv("THRESHOLD_TEST", "40,120")
    assert config._band("THRESHOLD_TEST", "50,150") == (40.0, 120.0)


def test_jitter_is_the_gap_between_successive_latencies():
    points = [{"at": _iso(2), "value": 30}, {"at": _iso(0), "value": 10},
              {"at": _iso(1), "value": 25}]
    assert metrics_service._jitter_points(points) == [
        {"at": _iso(1), "value": 15.0}, {"at": _iso(2), "value": 5.0},
    ]
    # Une seule mesure : pas de gigue — et non une gigue nulle.
    assert metrics_service._jitter_points(points[:1]) == []


def _patch_series(monkeypatch, nodes, series):
    async def get_nodes():
        return nodes

    async def fetch(node, metric, _start, _end):
        return {"points": series.get((node["id"], metric), []), "errors": []}

    monkeypatch.setattr(metrics_service.live_service, "get_nodes", get_nodes)
    monkeypatch.setattr(metrics_service.history_service, "resolve_window",
                        lambda *_a: (T, datetime(2025, 1, 2, tzinfo=timezone.utc)))
    monkeypatch.setattr(metrics_service.history_service, "fetch_node_series", fetch)
    monkeypatch.setattr(metrics_service.history_service, "serves_history", lambda _tool: True)


def test_utilisation_uses_the_busiest_direction_over_installed_capacity(monkeypatch):
    nodes = [
        {"id": "a", "sources": {"zabbix": "1"}, "role": "Faisceau hertzien",
         "details": {"netxms": {"interfaces": {"capacity_bps": 100_000_000}}}},
        # Sans capacité connue : aucune utilisation, jamais 0 %.
        {"id": "b", "sources": {"zabbix": "2"}, "details": {}},
    ]
    _patch_series(monkeypatch, nodes, {
        ("a", "bandwidth_in_mbps"): [{"at": _iso(0), "value": 20}],
        ("a", "bandwidth_out_mbps"): [{"at": _iso(0), "value": 60}],
        ("b", "bandwidth_in_mbps"): [{"at": _iso(0), "value": 5}],
    })
    result = asyncio.run(metrics_service.network_series("bandwidth_util_pct", sample=5))
    assert result["measurable_nodes"] == 1
    assert [p["value"] for p in result["points"]] == [60.0]
    assert result["node_ranking"][0]["link_class"] == "radio"


def test_history_status_tells_unpublished_from_building(monkeypatch):
    _patch_series(monkeypatch, [{"id": "a", "sources": {"zabbix": "1"}}], {})
    def status():
        return asyncio.run(metrics_service.network_series("cpu_pct"))["history_status"]

    assert status() == "building"
    _patch_series(monkeypatch, [{"id": "a", "sources": {}}], {})
    assert status() == "not_published"
    # Des mesures qui ne couvrent que la fin de la période : historique partiel.
    _patch_series(monkeypatch, [{"id": "a", "sources": {"zabbix": "1"}}],
                  {("a", "cpu_pct"): [{"at": "2025-01-01T23:00:00+00:00", "value": 5}]})
    assert status() == "partial"


def test_degraded_links_never_count_unmeasured_links_as_healthy():
    links = [{"name": "ge-0/0/1", "state": "down", "speed_bps": 1_000_000_000},
             {"name": "ge-0/0/2", "state": "up", "speed_bps": 1_000_000_000}]
    nodes = [
        {"id": "a", "name": "RT-A", "state": "up", "sources": {"zabbix": "1", "netxms": "9"},
         "details": {"netxms": {"links": links, "interfaces": {"capacity_bps": 1_000_000_000}}}},
        # État des liens déclaratif (équipement non supervisé) : à part.
        {"id": "b", "name": "RT-B", "state": "unknown", "sources": {"netxms": "8"},
         "details": {"netxms": {"links": links}}},
    ]
    latest = {"zabbix:1": {"bandwidth_in_mbps": 900.0, "bandwidth_out_mbps": 100.0}}
    result = metrics_service.degraded_links(nodes, latest)
    assert (result["watched_links"], result["links_down"], result["unmeasured_nodes"]) == (2, 1, 1)
    assert result["down"][0]["link"] == "ge-0/0/1"
    assert result["loaded"][0]["utilisation_pct"] == 90.0


def test_snapshot_publishes_p95_latency_and_used_capacity():
    nodes = [
        {"id": str(i), "sources": {"zabbix": str(i)},
         "details": {"netxms": {"interfaces": {"capacity_bps": 100_000_000}}} if i == 0 else {}}
        for i in range(20)
    ]
    # Latences 1 à 20 ms : moyenne 10,5, p95 19,05 (interpolation).
    latest = {f"zabbix:{i}": {"latency_ms": float(i + 1)} for i in range(20)}
    latest["zabbix:0"]["bandwidth_in_mbps"] = 50.0
    averages = metrics_service._fleet_averages(nodes, latest)
    assert (averages["avg_latency_ms"], averages["p95_latency_ms"]) == (10.5, 19.1)
    assert averages["capacity_usage"] == {
        "nodes": 1, "used_bps": 50_000_000, "capacity_bps": 100_000_000, "utilisation_pct": 50.0,
    }
