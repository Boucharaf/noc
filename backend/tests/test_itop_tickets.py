"""Tickets iTop : rattachement aux équipements, cycle de traitement, SLA non
évaluables et budget de lecture (INC-11, INC-19, INC-38, AM-19, AM-20)."""
import asyncio
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

from app.services import geo_service, incident_service, live_service, sla_service
from tests.test_territory import NODES, _patch_snapshot


def _ticket(ref, cis=None, status="new", since=None, **extra):
    return {
        "tool": "itop",
        "ref": ref,
        "severity": "critical",
        "kind": "itsm_ticket",
        "message": f"Ticket {ref}",
        "since": (since or datetime.now(timezone.utc) - timedelta(hours=5)).isoformat(),
        "ticket_ref": f"I-{ref}",
        "details": {"status": status, "agent": None, "cis": cis or []},
        **extra,
    }


def _targets(monkeypatch):
    monkeypatch.setattr(
        sla_service, "targets",
        lambda _db: {"critical": SimpleNamespace(tta_target_minutes=15, ttr_target_minutes=240)},
    )


# --- Rattachement ticket -> CI -> site -> région ----------------------------
def test_every_ci_of_a_ticket_is_tried_not_only_the_first():
    index = geo_service.NodeIndex([dict(node) for node in NODES])
    cis = [{"ref": "999", "name": "Application Paie"}, {"ref": None, "name": "RT-OUAGA"}]
    node, source = geo_service.locate_ticket(index, "itop:1", cis)
    assert node["id"] == "n1" and source == "ci"


def test_manual_link_beats_the_title_but_never_an_itop_ci():
    index = geo_service.NodeIndex([dict(node) for node in NODES])
    links = {"itop:1": {"node_id": "n3", "node_name": "RT-BOBO"}}
    title_only = [{"ref": None, "name": "RT-OUAGA", "from_title": True}]
    node, source = geo_service.locate_ticket(index, "itop:1", title_only, links)
    assert (node["id"], source) == ("n3", "manual")
    with_ci = [{"ref": None, "name": "RT-OUAGA"}]
    node, source = geo_service.locate_ticket(index, "itop:1", with_ci, links)
    assert (node["id"], source) == ("n1", "ci")


def test_dedicated_queue_lists_only_tickets_without_equipment(monkeypatch):
    records = [_ticket("1", [{"ref": None, "name": "RT-OUAGA"}]), _ticket("2")]
    _patch_snapshot(monkeypatch, records=records)
    _targets(monkeypatch)
    listing = asyncio.run(incident_service.list_incidents(None, unlocated=True))
    assert [row["key"] for row in listing["incidents"]] == ["itop:2"]
    assert listing["incidents"][0]["link_source"] is None
    # Les % régionaux restent calculés sur les seuls tickets localisables.
    full = asyncio.run(incident_service.list_incidents(None))
    assert full["network_unlocated"] == 1 and full["network_located"] == 1
    kadiogo = next(r for r in full["network_by_region"] if r["region"] == "Kadiogo")
    assert kadiogo["share_pct"] == 100.0


# --- Cycle de traitement harmonisé --------------------------------------------
def test_itop_statuses_map_to_the_four_stage_cycle():
    assert [incident_service.stage_of(s) for s in
            ("new", "escalated_tto", "assigned", "pending", "escalated_ttr", "resolved", "closed",
             "rejected")] == [
        "new", "new", "assigned", "in_progress", "in_progress", "resolved", "resolved", None,
    ]


def test_open_queue_counts_tickets_per_stage(monkeypatch):
    records = [_ticket("1"), _ticket("2", status="assigned"), _ticket("3", status="pending")]
    _patch_snapshot(monkeypatch, records=records)
    _targets(monkeypatch)
    listing = asyncio.run(incident_service.list_incidents(None))
    assert {row["stage"]: row["count"] for row in listing["by_stage"]} == {
        "new": 1, "assigned": 1, "in_progress": 1,
    }
    # Filtrer sur une étape garde les statuts iTop qu'elle regroupe.
    only = asyncio.run(incident_service.list_incidents(None, status="in_progress"))
    assert [row["key"] for row in only["incidents"]] == ["itop:3"]


def test_stage_times_use_the_itop_status_journal_when_available():
    opened = datetime(2026, 11, 1, 8, 0, tzinfo=timezone.utc)
    tickets = [{"id": "1", "start_date": opened.isoformat()}]
    changes = [
        {"ticket_id": "1", "to": "assigned", "at": (opened + timedelta(minutes=30)).isoformat()},
        {"ticket_id": "1", "to": "pending", "at": (opened + timedelta(minutes=90)).isoformat()},
        {"ticket_id": "1", "to": "resolved", "at": (opened + timedelta(minutes=210)).isoformat()},
    ]
    result = incident_service.stage_times(tickets, changes)
    assert result["basis"] == "itop_history"
    assert {s["stage"]: s["mean_minutes"] for s in result["stages"]} == {
        "new": 30.0, "assigned": 60.0, "in_progress": 120.0,
    }


def test_stage_times_fall_back_to_itop_dates_and_say_so():
    opened = datetime(2026, 11, 1, 8, 0, tzinfo=timezone.utc)
    tickets = [{
        "id": "1", "start_date": opened.isoformat(),
        "assignment_date": (opened + timedelta(minutes=20)).isoformat(),
        "resolution_date": (opened + timedelta(minutes=140)).isoformat(),
    }]
    result = incident_service.stage_times(tickets, None)
    assert result["basis"] == "dates"
    assert [s["mean_minutes"] for s in result["stages"]] == [20.0, 120.0]


# --- SLA non évaluables (INC-38) ---------------------------------------------
def test_stale_itop_never_shows_a_ticket_as_overdue(monkeypatch):
    records = [_ticket("1", [{"ref": None, "name": "RT-OUAGA"}])]
    _patch_snapshot(monkeypatch, records=records)
    _targets(monkeypatch)

    async def stale(_tool, _stream):
        return {"collected_at": "2026-11-20T08:00:00+00:00", "stale": True}

    monkeypatch.setattr(live_service, "source_stream", stale)
    listing = asyncio.run(incident_service.list_incidents(None))
    sla = listing["incidents"][0]["sla"]
    assert sla["ttr_status"] == "not_evaluable"
    assert "non mises à jour" in sla["sla_reason"]
    assert listing["sla_breached"] is None and listing["sla_evaluable"] is False
    assert asyncio.run(incident_service.at_risk(None)) == []


def test_ticket_without_target_is_not_evaluable_with_its_reason(monkeypatch):
    _patch_snapshot(monkeypatch, records=[_ticket("1")])
    monkeypatch.setattr(sla_service, "targets", lambda _db: {})
    sla = asyncio.run(incident_service.list_incidents(None))["incidents"][0]["sla"]
    assert sla["ttr_status"] == "no_target"
    assert "aucun objectif" in sla["sla_reason"]


# --- Délai maximal des lectures iTop (INC-19) --------------------------------
def test_live_itop_reads_stop_after_their_budget(monkeypatch):
    monkeypatch.setattr(incident_service, "ITOP_LIVE_TIMEOUT_S", 0.01)

    async def slow():
        await asyncio.sleep(1)

    with pytest.raises(incident_service.IncidentsUnavailable, match="n'a pas répondu"):
        asyncio.run(incident_service._within_budget(slow(), "test"))


# --- Rattachement manuel : contrôles ----------------------------------------
def test_manual_link_is_refused_when_itop_already_links_a_ci(monkeypatch):
    records = [_ticket("1", [{"ref": None, "name": "RT-OUAGA"}])]
    _patch_snapshot(monkeypatch, records=records)
    with pytest.raises(incident_service.LinkRefused) as refused:
        asyncio.run(incident_service.link_ticket(None, "itop:1", "n3", None, None))
    assert refused.value.status == 409


def test_manual_link_rejects_unknown_ticket_or_equipment(monkeypatch):
    _patch_snapshot(monkeypatch, records=[_ticket("2")])
    with pytest.raises(incident_service.LinkRefused) as unknown_ticket:
        asyncio.run(incident_service.link_ticket(None, "itop:404", "n3", None, None))
    assert unknown_ticket.value.status == 404
    with pytest.raises(incident_service.LinkRefused) as unknown_node:
        asyncio.run(incident_service.link_ticket(None, "itop:2", "absent", None, None))
    assert unknown_node.value.status == 404


def test_link_routes_require_an_operations_role():
    from app.main import app
    from tests.test_auth_hardening import api_routes

    roles = {}
    for path, route, _extra in api_routes(app):
        if path == "/api/incidents/links":
            for dependency in route.dependant.dependencies:
                call = dependency.call
                closure = getattr(call, "__closure__", None) or ()
                for cell in closure:
                    if isinstance(cell.cell_contents, (tuple, set, frozenset)):
                        roles[tuple(sorted(route.methods))] = set(cell.cell_contents)
    assert roles, "routes de rattachement introuvables"
    for allowed in roles.values():
        assert allowed == {"chef_noc", "technicien"}
