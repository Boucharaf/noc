"""
Incidents — iTop, et iTop seulement.

LA RÈGLE. Une ALERTE est un signal technique émis par un outil de
supervision (Zabbix, Centreon, NetXMS, Nagios, NSP). Un INCIDENT est un
ticket ouvert dans iTop : une prise en charge, avec un responsable, une
priorité et un engagement de délai. Le NOC ne fabrique pas d'incident à
partir d'une alerte ; il montre, pour chaque incident iTop, les alertes
techniques qui l'expliquent.

LES SLA SE MESURENT SUR LES INCIDENTS. Délai de prise en charge (TTO :
assignation - ouverture) et de résolution (TTR : résolution - ouverture),
comparés aux objectifs par gravité (`ops_sla_target`).

ITOP FAIT FOI QUAND IL MESURE. Si l'instance rend ses compteurs SLA
(sla_ttr_passed, chronomètres tto/ttr, échéances — integrations/itop.py),
l'état d'un ticket est CELUI D'ITOP : ses chronomètres s'arrêtent pendant
l'attente du demandeur et hors des heures de couverture, contre les seuils
(SLT) du contrat qui s'applique. Le calcul du NOC en temps continu ne sert
plus que pour les tickets qu'aucun seuil iTop ne couvre. Chaque état dit sur
quoi il repose (`sla_source` : « itop » ou « noc »). Les tickets résolus
restent chez iTop et y sont lus à la demande (`fetch_incident_history`),
mis en cache quelques minutes, jamais recopiés.
"""
from __future__ import annotations

import asyncio
import hashlib
import logging
import os
from collections import Counter, defaultdict
from datetime import UTC, datetime, timedelta

from integrations.base import ToolUnavailable
from integrations.normalize import severity as normalise_severity
from sqlalchemy.orm import Session

from app.core.config import SEVERITIES
from app.db.redis_client import get_store
from app.services import geo_service, history_service, live_service, sla_service

logger = logging.getLogger(__name__)

_HISTORY_TTL_S = 300

# Tranches d'ancienneté des tickets ouverts (minutes) : au-delà d'un mois, un
# ticket « ouvert » est le plus souvent un ticket oublié.
AGE_BUCKETS = (
    ("lt4h", "< 4 h", 240),
    ("lt24h", "4 – 24 h", 1440),
    ("lt7d", "1 – 7 j", 10080),
    ("lt30d", "7 – 30 j", 43200),
    ("gt30d", "> 30 j", None),
)
# Ordre du circuit de traitement iTop, pour l'entonnoir.
STATUS_FLOW = ("new", "assigned", "escalated_tto", "escalated_ttr", "pending",
               "waiting_for_approval", "approved")

# CYCLE DE TRAITEMENT HARMONISÉ (AM-20) : Nouveau → Affecté → En cours →
# Résolu. iTop a plus de statuts que d'étapes ; chacun est rangé dans l'étape
# qu'il représente pour le demandeur :
#   Nouveau   pas encore pris par un agent (nouveau, escaladé faute de prise
#             en charge, en attente ou approuvé avant affectation) ;
#   Affecté   un agent ou une équipe l'a pris ;
#   En cours  le traitement est engagé au-delà de l'affectation : en attente
#             d'un tiers (pending) ou escaladé en résolution ;
#   Résolu    résolu ou clos.
# Un ticket rejeté sort du cycle (aucune étape).
STAGES = (
    ("new", "Nouveau"),
    ("assigned", "Affecté"),
    ("in_progress", "En cours"),
    ("resolved", "Résolu"),
)
_STAGE_OF = {
    "new": "new", "escalated_tto": "new", "waiting_for_approval": "new", "approved": "new",
    "assigned": "assigned", "dispatched": "assigned", "redispatched": "assigned",
    "pending": "in_progress", "escalated_ttr": "in_progress",
    "resolved": "resolved", "closed": "resolved",
}


def stage_of(status: str | None) -> str | None:
    """Étape du cycle harmonisé d'un statut iTop, ou None (rejeté, inconnu)."""
    return _STAGE_OF.get((status or "").lower())


# Durée maximale d'une lecture iTop à la demande, toutes pages comprises
# (INC-19) : au-delà, l'écran dit « iTop n'a pas répondu » au lieu de tourner.
ITOP_LIVE_TIMEOUT_S = float(os.getenv("ITOP_LIVE_TIMEOUT_S", "45") or 45)


async def _within_budget(call, what: str):
    try:
        return await asyncio.wait_for(call, ITOP_LIVE_TIMEOUT_S)
    except TimeoutError as exc:
        raise IncidentsUnavailable(
            f"iTop n'a pas répondu en {int(ITOP_LIVE_TIMEOUT_S)} s ({what})"
        ) from exc


def _freeze_sla(sla: dict, reason: str) -> dict:
    """INC-38 : sur des données iTop périmées, un délai n'est ni « dépassé »
    ni « dans les délais » — il est non évaluable, avec sa raison."""
    if sla.get("ttr_status") in ("breached", "running"):
        return {**sla, "ttr_status": "not_evaluable", "sla_reason": reason,
                "ttr_remaining_minutes": None}
    return sla


# Délai de résolution rapporté à l'objectif : la forme lisible d'une
# distribution quand les objectifs diffèrent selon la gravité.
TTR_RATIO_BUCKETS = (
    ("le50", "≤ 50 % de l'objectif", 0.5),
    ("le100", "50 – 100 %", 1.0),
    ("le200", "100 – 200 %", 2.0),
    ("gt200", "> 200 %", None),
)


def _age_bucket(minutes: float | None) -> str | None:
    if minutes is None:
        return None
    for key, _label, limit in AGE_BUCKETS:
        if limit is None or minutes < limit:
            return key
    return None
GROUP_LEVELS = ("region", "province", "site", "node")


class IncidentsUnavailable(RuntimeError):
    def __init__(self, detail: str):
        self.detail = detail
        super().__init__(detail)


def _parse(value):
    if not value:
        return None
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=UTC)
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)


def _minutes(start, end) -> float | None:
    if start is None or end is None:
        return None
    return round((end - start).total_seconds() / 60.0, 1)


class Goals(dict):
    """Objectifs du NOC par gravité (ops_sla_target), avec les seuils du
    contrat iTop (`contract` : {gravité: {"tto": min, "ttr": min}})."""

    contract: dict = {}


async def _goals(db: Session) -> Goals:
    goals = Goals(sla_service.targets(db))
    try:
        goals.contract = (await contract_targets()).get("by_severity") or {}
    except Exception as exc:  # noqa: BLE001 — sans SLT, les objectifs du NOC suffisent
        logger.info("Seuils SLA iTop non lus : %s", exc)
        goals.contract = {}
    return goals


def _itop_status(facts: dict, metric: str, done: bool, now: datetime,
                 covered: bool) -> tuple[str, float | None] | None:
    """État d'un délai (tto ou ttr) selon les compteurs d'iTop, ou None si
    iTop ne le mesure pas pour ce ticket (aucun seuil ne s'applique)."""
    passed = facts.get(f"{metric}_passed")
    deadline = _parse(facts.get(f"{metric}_deadline"))
    if passed is None and deadline is None:
        return None
    if not (covered or deadline is not None or passed):
        return None
    if passed:
        return "breached", None
    if done:
        return "met", None
    if deadline is not None and now > deadline:
        # iTop lève le drapeau à son passage de tâche planifiée : l'échéance
        # dépassée suffit.
        return "breached", round((deadline - now).total_seconds() / 60, 1)
    remaining = round((deadline - now).total_seconds() / 60, 1) if deadline else None
    return "running", remaining


def _sla_state(severity: str, opened, assigned, resolved, goals: dict, now: datetime,
               itop: dict | None = None) -> dict:
    """État d'engagement d'un incident.

    Un incident encore ouvert dont l'objectif est DÉJÀ dépassé compte comme
    non tenu : attendre sa clôture pour le compter masquerait précisément
    les dépassements en cours.

    `itop` : compteurs SLA du ticket lus dans iTop. Quand iTop mesure le
    délai, son verdict et son temps compté (hors attente, hors heures de
    couverture) remplacent le calcul du NOC.
    """
    goal = goals.get(severity)
    contract = (getattr(goals, "contract", None) or {}).get(severity) or {}
    tto = _minutes(opened, assigned)
    ttr = _minutes(opened, resolved)
    elapsed = _minutes(opened, resolved or now)
    result = {
        "tto_minutes": tto,
        "ttr_minutes": ttr,
        "elapsed_minutes": elapsed,
        "tto_target_minutes": goal.tta_target_minutes if goal else None,
        "ttr_target_minutes": goal.ttr_target_minutes if goal else None,
        "ttr_status": "no_target",
        "sla_source": "noc",
    }
    facts = itop or {}
    verdict = _itop_status(facts, "ttr", resolved is not None, now, "ttr" in contract)
    if verdict is not None:
        status, remaining = verdict
        result["sla_source"] = "itop"
        result["ttr_status"] = status
        if contract.get("ttr") is not None:
            result["ttr_target_minutes"] = contract["ttr"]
        if remaining is not None:
            result["ttr_remaining_minutes"] = remaining
        # Temps COMPTÉ par iTop une fois le ticket résolu ; le temps écoulé
        # reste publié à côté (wall).
        spent = facts.get("ttr_spent_s")
        if resolved is not None and spent is not None:
            result["ttr_wall_minutes"] = ttr
            result["ttr_minutes"] = round(spent / 60, 1)
        if facts.get("ttr_over_s"):
            result["ttr_overrun_minutes"] = round(facts["ttr_over_s"] / 60, 1)
        tto_verdict = _itop_status(facts, "tto", assigned is not None, now, "tto" in contract)
        if tto_verdict is not None:
            result["tto_status"] = tto_verdict[0]
            if contract.get("tto") is not None:
                result["tto_target_minutes"] = contract["tto"]
            spent = facts.get("tto_spent_s")
            if assigned is not None and spent is not None:
                result["tto_wall_minutes"] = tto
                result["tto_minutes"] = round(spent / 60, 1)
        return result
    if goal is None or goal.ttr_target_minutes is None:
        result["sla_reason"] = (
            "aucun objectif de résolution pour cette gravité, ni dans iTop ni dans le NOC"
        )
        return result
    if elapsed is None:
        result["sla_reason"] = "date d'ouverture du ticket inconnue"
        return result
    if resolved is not None:
        result["ttr_status"] = "met" if ttr <= goal.ttr_target_minutes else "breached"
    elif elapsed > goal.ttr_target_minutes:
        result["ttr_status"] = "breached"
    else:
        result["ttr_status"] = "running"
        result["ttr_remaining_minutes"] = round(goal.ttr_target_minutes - elapsed, 1)
    return result


def _locate(record: dict, node: dict | None) -> dict:
    return {
        "node_key": node["id"] if node else None,
        "node_name": (node or {}).get("name") or record.get("node_name"),
        "site": (node or {}).get("site"),
        "province": (node or {}).get("province"),
        "region": (node or {}).get("region"),
    }


def _related_alerts(node: dict | None, alerts: list[dict], index) -> list[dict]:
    """Alertes techniques de l'équipement concerné — et de ses homonymes
    supervisés quand le CI iTop n'a pas pu être fusionné avec eux."""
    if node is None:
        return []
    node_ids = {node["id"]} | {other["id"] for other in index.namesakes(node)}
    related = [alert for alert in alerts if alert.get("node_key") in node_ids]
    related.sort(key=lambda a: a.get("since") or "", reverse=True)
    return related


def _incident_row(record: dict, node: dict | None, alerts: list[dict], index,
                  goals: dict, now: datetime) -> dict:
    details = record.get("details") or {}
    opened = _parse(record.get("since"))
    related = _related_alerts(node, alerts, index)
    return {
        "key": record["key"],
        "ref": record.get("ticket_ref") or record.get("ref"),
        "title": record.get("message"),
        "severity": record.get("severity", "unknown"),
        "status": details.get("status") or ("assigned" if record.get("acknowledged") else "new"),
        "stage": stage_of(
            details.get("status") or ("assigned" if record.get("acknowledged") else "new")
        ),
        # D'où vient l'équipement : « ci » (lié dans iTop), « manual » (saisi
        # dans le NOC), « title » (cité dans le titre) ou None (non localisé).
        "link_source": record.get("link_source"),
        "priority": details.get("priority"),
        "class": details.get("class"),
        "organisation": details.get("organisation"),
        "caller": details.get("caller"),
        "agent": details.get("agent"),
        "team": details.get("team"),
        "opened_at": opened.isoformat() if opened else None,
        "assigned_at": details.get("assignment_date"),
        "age_minutes": _minutes(opened, now),
        **_locate(record, node),
        "cis": details.get("cis") or [],
        "related_alerts": len(related),
        "related_alerts_critical": sum(1 for a in related if a.get("severity") == "critical"),
        "sla": _sla_state(
            record.get("severity", "unknown"),
            opened,
            _parse(details.get("assignment_date")),
            _parse(details.get("resolution_date")),
            goals,
            now,
            details.get("itop_sla"),
        ),
    }


async def list_incidents(
    db: Session,
    region: str | None = None,
    province: str | None = None,
    site: str | None = None,
    search: str | None = None,
    severity: str | None = None,
    status: str | None = None,
    limit: int = 500,
    offset: int = 0,
    organisation: str | None = None,
    node_type: str | None = None,
    unlocated: bool = False,
) -> dict:
    """Incidents iTop ouverts, dans le périmètre.

    `unlocated` : la file des tickets SANS équipement identifiable (AM-19),
    à rattacher — ceux qu'aucune vue territoriale ne montre.

    Les compteurs portent sur TOUS les incidents filtrés ; seule la liste
    est découpée en page (`offset`, `limit`).
    """
    nodes, alerts, incidents, index = await geo_service.snapshot(db)
    scoped_ids = geo_service.scope_ids(nodes, region, province, site, organisation, node_type)
    goals = await _goals(db)
    now = datetime.now(UTC)
    needle = (search or "").strip().casefold()
    itop = await live_service.source_stream("itop", "alerts")
    # INC-38 : un délai n'est affirmé que sur des données iTop À JOUR.
    itop_fresh = bool(itop.get("collected_at")) and not itop.get("stale")
    stale_reason = (
        "iTop n'a jamais été lu"
        if not itop.get("collected_at")
        else "données iTop non mises à jour depuis le "
        f"{itop['collected_at'][:16].replace('T', ' ')} (UTC)"
    )

    rows = []
    stage_counts: Counter = Counter()
    link_sources: Counter = Counter()
    # Répartition de TOUS les tickets ouverts, avant le filtre de localité :
    # un écran filtré sur une région doit pouvoir dire combien de tickets il
    # ne montre pas, et pourquoi (ticket sans équipement identifiable).
    network_by_region: dict[str, int] = defaultdict(int)
    network_unlocated = 0
    status_counts: Counter = Counter()
    for record in incidents:
        node = index.by_id.get(record.get("node_key") or "")
        network_by_region[geo_service.locality_of(node or {}, "region")] += 1
        if node is None:
            network_unlocated += 1
        if unlocated:
            if node is not None:
                continue
        elif scoped_ids is not None and (node is None or node["id"] not in scoped_ids):
            continue
        row = _incident_row(record, node, alerts, index, goals, now)
        if not itop_fresh:
            row["sla"] = _freeze_sla(row["sla"], stale_reason)
        if severity and row["severity"] != severity:
            continue
        if needle:
            haystack = " ".join(
                str(row.get(field) or "")
                for field in (
                    "ref",
                    "title",
                    "node_name",
                    "site",
                    "province",
                    "region",
                    "organisation",
                    "agent",
                    "team",
                    "caller",
                )
            ).casefold()
            if needle not in haystack:
                continue
        # Circuit de traitement compté AVANT le filtre de statut : filtrer
        # sur « Nouveau » ne doit pas faire disparaître les autres étapes.
        status_counts[row["status"]] += 1
        stage_counts[row["stage"]] += 1
        link_sources[row["link_source"] or "none"] += 1
        if status and row["status"] != status and row["stage"] != status:
            continue
        rows.append(row)

    rank = {sev: i for i, sev in enumerate(SEVERITIES)}
    rows.sort(key=lambda r: r["opened_at"] or "", reverse=True)
    rows.sort(key=lambda r: rank.get(r["severity"], 99))
    # INC-38 : un dépassement de délai n'est affirmé que sur des données
    # iTop À JOUR et pour des tickets qui ont un objectif. Sinon l'écran dit
    # « non évaluable » au lieu d'annoncer « 228 hors délai ».
    sla_evaluated = sum(
        1 for r in rows if r["sla"]["ttr_status"] not in ("no_target", "not_evaluable")
    )
    located = len(incidents) - network_unlocated
    return {
        "incidents": rows[offset : offset + limit],
        "total": len(rows),
        "offset": offset,
        "limit": limit,
        "truncated": len(rows) > offset + limit,
        "by_severity": {sev: sum(1 for r in rows if r["severity"] == sev) for sev in SEVERITIES},
        "unassigned": sum(1 for r in rows if not r["agent"]),
        # « Critiques non traités » du document métier (cible : 0) — un
        # critique sans agent est un critique dont personne ne s'occupe.
        "critical_unassigned": sum(
            1 for r in rows if r["severity"] == "critical" and not r["agent"]
        ),
        # None, et non 0, quand rien ne permet de l'affirmer.
        "sla_breached": (
            sum(1 for r in rows if r["sla"]["ttr_status"] == "breached") if itop_fresh else None
        ),
        "sla_evaluated": sla_evaluated,
        "sla_evaluable": itop_fresh and sla_evaluated > 0,
        "sla_reason": (
            None
            if itop_fresh and sla_evaluated
            else stale_reason
            if not itop_fresh
            else "aucun ticket ouvert n'a d'objectif de résolution"
        ),
        # Cycle harmonisé Nouveau → Affecté → En cours → Résolu (AM-20).
        "by_stage": [
            {"stage": key, "label": label, "count": stage_counts.get(key, 0)}
            for key, label in STAGES
            if key != "resolved"
        ],
        "by_link_source": dict(link_sources),
        "unlocated_only": unlocated,
        "itop_collected_at": itop.get("collected_at"),
        "itop_stale": bool(itop.get("stale")) or not itop.get("collected_at"),
        "unlocated": sum(1 for r in rows if not r["node_key"]),
        # Formes de la file, sur TOUS les tickets filtrés (pas la seule page).
        "age_buckets": [
            {
                "key": key,
                "label": label,
                "count": sum(1 for r in rows if _age_bucket(r["age_minutes"]) == key),
                "breached": sum(
                    1
                    for r in rows
                    if _age_bucket(r["age_minutes"]) == key and r["sla"]["ttr_status"] == "breached"
                ),
            }
            for key, label, _limit in AGE_BUCKETS
        ],
        "by_status": sorted(
            ({"status": status, "count": count} for status, count in status_counts.items()),
            key=lambda item: (
                STATUS_FLOW.index(item["status"]) if item["status"] in STATUS_FLOW else 99
            ),
        ),
        "opened_last_hour": sum(
            1 for r in rows if r["age_minutes"] is not None and r["age_minutes"] <= 60
        ),
        "oldest_opened_at": min((r["opened_at"] for r in rows if r["opened_at"]), default=None),
        "scoped": scoped_ids is not None,
        "network_total": len(incidents),
        "network_unlocated": network_unlocated,
        # INC-11 / AM-19 : qualité de rattachement ticket → équipement (CI).
        # Les répartitions par région se lisent sur les tickets LOCALISABLES.
        "network_located": located,
        "attachment_rate_pct": (round(100.0 * located / len(incidents), 1) if incidents else None),
        "network_by_region": sorted(
            (
                {
                    "region": name,
                    "count": count,
                    "share_pct": (
                        None
                        if name == geo_service.UNKNOWN["region"]
                        else round(100.0 * count / located, 1)
                        if located
                        else None
                    ),
                }
                for name, count in network_by_region.items()
            ),
            key=lambda item: (item["region"] == geo_service.UNKNOWN["region"], -item["count"]),
        ),
        "by_organisation": [
            {"organisation": name, "count": count}
            for name, count in Counter(
                r["organisation"] or "Organisation non renseignée" for r in rows
            ).most_common(12)
        ],
        "snapshot_age_s": await live_service.snapshot_age_s(),
        "stale": await live_service.is_stale(),
    }


async def get_incident(db: Session, key: str) -> dict | None:
    """Fiche d'incident : le ticket iTop ET ce que les outils disent de
    l'équipement concerné (état, sources, alertes techniques en cours)."""
    nodes, alerts, incidents, index = await geo_service.snapshot(db)
    record = next((i for i in incidents if i["key"] == key), None)
    if record is None:
        return None
    node = index.by_id.get(record.get("node_key") or "")
    row = _incident_row(record, node, alerts, index, await _goals(db), datetime.now(UTC))
    itop = await live_service.source_stream("itop", "alerts")
    if not itop.get("collected_at") or itop.get("stale"):
        row["sla"] = _freeze_sla(
            row["sla"],
            "iTop n'a jamais été lu"
            if not itop.get("collected_at")
            else "données iTop non mises à jour : le délai ne peut pas être affirmé",
        )
    supervised = [node, *index.namesakes(node)] if node else []
    # Événement Zabbix à l'origine du ticket (champ ITOP_ZBX_EVENT_FIELD) :
    # le lien certain, là où le rattachement par équipement n'est qu'un
    # rapprochement. `active` : le problème est encore ouvert dans Zabbix.
    event = str((record.get("details") or {}).get("zbx_event") or "").strip()
    trigger = None
    if event and event != "0":
        trigger_key = f"zabbix:{event}"
        trigger = {
            "ref": event,
            "key": trigger_key,
            "active": any(alert.get("key") == trigger_key for alert in alerts),
        }
    return {
        **row,
        "trigger": trigger,
        "itop": record.get("details") or {},
        "node": (
            {
                "id": node["id"],
                "name": node.get("name"),
                "hostname": node.get("hostname"),
                "ip": node.get("ip"),
                "state": node.get("state"),
                "measured_state": node.get("measured_state"),
                "node_type": node.get("node_type"),
                "organisation": node.get("organisation"),
                "latitude": node.get("latitude"),
                "longitude": node.get("longitude"),
            }
            if node
            else None
        ),
        "position": geo_service.position(node, nodes),
        # Vue des OUTILS : chaque équipement supervisé lié au CI, avec l'état
        # et la référence que chaque outil lui donne.
        "tool_views": [
            {
                "node_key": item["id"],
                "name": item.get("name"),
                "state": item.get("state"),
                "sources": item.get("sources") or {},
                "state_conflict": item.get("state_conflict") or {},
            }
            for item in supervised
        ],
        "alerts": _related_alerts(node, alerts, index)[:100],
        # Rattachement saisi dans le NOC (AM-19) et son historique.
        "link": geo_service.ticket_links(db).get(key),
        "link_history": _link_history(db, key),
    }


def _link_history(db: Session, key: str) -> list[dict]:
    """Poses et retraits de rattachement d'un ticket, du plus récent au plus
    ancien, lus dans le journal d'audit."""
    from app.models import AuditLog, User

    try:
        entries = (
            db.query(AuditLog, User.username)
            .outerjoin(User, User.id == AuditLog.user_id)
            .filter(AuditLog.target == key)
            .filter(AuditLog.action.in_(("incident.ci_linked", "incident.ci_unlinked")))
            .order_by(AuditLog.created_at.desc())
            .limit(20)
            .all()
        )
    except Exception as exc:  # noqa: BLE001 — l'historique ne doit pas masquer la fiche
        logger.warning("Historique de rattachement illisible : %s", exc)
        return []
    return [
        {
            "action": entry.action,
            "at": entry.created_at.isoformat() if entry.created_at else None,
            "by": username,
            "detail": entry.detail or {},
        }
        for entry, username in entries
    ]


async def at_risk(
    db: Session,
    region: str | None = None,
    province: str | None = None,
    site: str | None = None,
    organisation: str | None = None,
    node_type: str | None = None,
) -> list[dict]:
    """Incidents iTop OUVERTS qui vont manquer leur objectif de résolution,
    ou l'ont déjà manqué — le seul indicateur SLA qui laisse encore agir.

    Seuil à 25 % du budget restant : assez tôt pour agir, assez tard pour ne
    pas noyer l'écran sous les tickets qui viennent d'être ouverts.
    """
    listing = await list_incidents(
        db,
        region,
        province,
        site,
        limit=5000,
        organisation=organisation,
        node_type=node_type,
    )
    rows = []
    for row in listing["incidents"]:
        sla = row["sla"]
        target = sla.get("ttr_target_minutes")
        if not target or sla["ttr_status"] not in ("running", "breached"):
            continue
        remaining = sla.get("ttr_remaining_minutes")
        if remaining is None:
            if sla.get("sla_source") == "itop" and sla["ttr_status"] == "running":
                continue  # iTop mesure, mais sans échéance lisible
            remaining = round(target - (sla["elapsed_minutes"] or 0), 1)
        if remaining > target * 0.25:
            continue
        rows.append(
            {
                "key": row["key"],
                "ref": row["ref"],
                "title": row["title"],
                "severity": row["severity"],
                "status": row["status"],
                "agent": row["agent"],
                "team": row["team"],
                "node_name": row["node_name"],
                "site": row["site"],
                "opened_at": row["opened_at"],
                "elapsed_minutes": sla["elapsed_minutes"],
                "target_minutes": target,
                "remaining_minutes": remaining,
                "breached": remaining < 0,
            }
        )
    rows.sort(key=lambda r: r["remaining_minutes"])
    return rows


# ---------------------------------------------------------------------------
# SLA des incidents
# ---------------------------------------------------------------------------
async def _history(start: datetime, end: datetime) -> list[dict]:
    """Tickets iTop ouverts sur la période, avec cache court."""
    store = get_store()
    step = _HISTORY_TTL_S
    raw = f"itop-incidents|{int(start.timestamp()) // step}|{int(end.timestamp()) // step}"
    fingerprint = hashlib.sha256(raw.encode()).hexdigest()[:32]
    cached = await store.get_history(fingerprint)
    if cached is not None:
        return cached
    try:
        client = history_service._client("itop")
    except history_service.HistoryUnavailable as exc:
        raise IncidentsUnavailable(exc.detail) from exc
    try:
        tickets = await _within_budget(
            client.fetch_incident_history(start, end), "historique des tickets"
        )
    except ToolUnavailable as exc:
        raise IncidentsUnavailable(str(exc)) from exc
    serialised = [
        {
            **ticket,
            **{
                field: ticket[field].isoformat() if ticket.get(field) else None
                for field in (
                    "start_date",
                    "assignment_date",
                    "resolution_date",
                    "close_date",
                    "last_update",
                )
            },
        }
        for ticket in tickets
    ]
    await store.set_history(fingerprint, serialised, _HISTORY_TTL_S)
    return serialised


async def _status_changes(start: datetime, end: datetime) -> list[dict] | None:
    """Changements de statut iTop sur la période (journal d'historique), avec
    le même cache court que les tickets. None si iTop ne les fournit pas —
    jamais une erreur : c'est un enrichissement du temps par étape."""
    store = get_store()
    step = _HISTORY_TTL_S
    raw = f"itop-status|{int(start.timestamp()) // step}|{int(end.timestamp()) // step}"
    fingerprint = hashlib.sha256(raw.encode()).hexdigest()[:32]
    cached = await store.get_history(fingerprint)
    if cached is not None:
        return cached.get("changes")
    try:
        client = history_service._client("itop")
        fetch = getattr(client, "fetch_status_changes", None)
        changes = await _within_budget(fetch(start, end), "journal des statuts") if fetch else None
    except (history_service.HistoryUnavailable, IncidentsUnavailable, ToolUnavailable) as exc:
        logger.info("Journal des statuts iTop indisponible : %s", exc)
        changes = None
    serialised = (
        [{**change, "at": change["at"].isoformat()} for change in changes]
        if changes is not None
        else None
    )
    await store.set_history(fingerprint, {"changes": serialised}, _HISTORY_TTL_S)
    return serialised


def _mean(values: list[float]) -> float | None:
    return round(sum(values) / len(values), 1) if values else None


def stage_times(tickets: list[dict], changes: list[dict] | None) -> dict:
    """Temps moyen passé dans chaque étape du cycle (AM-20).

    Avec le journal des statuts : durée réelle de chaque passage TERMINÉ
    (un ticket encore « Affecté » ne compte pas dans « Affecté », sa durée
    n'est pas connue). Sans lui : Nouveau = affectation − ouverture, puis
    « Affecté + En cours » = résolution − affectation, en un seul bloc.
    """
    labels = dict(STAGES)
    if changes is not None:
        by_ticket: dict[str, list[tuple[datetime, str]]] = defaultdict(list)
        for change in changes:
            at = _parse(change.get("at"))
            if at is not None and change.get("ticket_id"):
                by_ticket[str(change["ticket_id"])].append((at, change.get("to")))
        spent: dict[str, list[float]] = defaultdict(list)
        traced = 0
        for ticket in tickets:
            opened = _parse(ticket.get("start_date"))
            moves = sorted(by_ticket.get(str(ticket.get("id")), []))
            if opened is None or not moves:
                continue
            traced += 1
            per_stage: dict[str, float] = defaultdict(float)
            current, since = "new", opened
            for at, status in moves:
                stage = stage_of(current)
                if stage in ("new", "assigned", "in_progress") and at > since:
                    per_stage[stage] += (at - since).total_seconds() / 60
                current, since = status, at
            for stage, minutes in per_stage.items():
                spent[stage].append(minutes)
        return {
            "basis": "itop_history",
            "basis_label": "journal des changements de statut iTop",
            "tickets_traced": traced,
            "stages": [
                {
                    "stage": key,
                    "label": labels[key],
                    "mean_minutes": _mean(spent[key]),
                    "tickets": len(spent[key]),
                }
                for key in ("new", "assigned", "in_progress")
            ],
        }
    to_assign = [
        m
        for m in (
            _minutes(_parse(t.get("start_date")), _parse(t.get("assignment_date"))) for t in tickets
        )
        if m is not None and m >= 0
    ]
    to_resolve = [
        m
        for m in (
            _minutes(_parse(t.get("assignment_date")), _parse(t.get("resolution_date")))
            for t in tickets
        )
        if m is not None and m >= 0
    ]
    return {
        "basis": "dates",
        "basis_label": (
            "dates d'affectation et de résolution iTop : « Affecté » et « En cours » "
            "ne sont pas séparables sans le journal des statuts"
        ),
        "tickets_traced": None,
        "stages": [
            {
                "stage": "new",
                "label": labels["new"],
                "mean_minutes": _mean(to_assign),
                "tickets": len(to_assign),
            },
            {
                "stage": "assigned+in_progress",
                "label": "Affecté + En cours",
                "mean_minutes": _mean(to_resolve),
                "tickets": len(to_resolve),
            },
        ],
    }


_SLT_UNIT_MINUTES = {"minutes": 1, "minute": 1, "hours": 60, "hour": 60, "days": 1440, "day": 1440}


async def contract_targets() -> dict:
    """Engagements de service (SLT) déclarés dans iTop, en minutes.

    C'est iTop qui porte le contrat : ces seuils sont affichés à côté des
    objectifs du NOC (ops_sla_target), sans les remplacer — un écart entre
    les deux se voit, il ne se corrige pas en silence. Lus à la demande,
    avec le même cache court que l'historique des tickets.
    """
    store = get_store()
    fingerprint = hashlib.sha256(b"itop-slt").hexdigest()[:32]
    cached = await store.get_history(fingerprint)
    if cached is not None:
        return cached
    try:
        client = history_service._client("itop")
    except history_service.HistoryUnavailable as exc:
        raise IncidentsUnavailable(exc.detail) from exc
    try:
        raw = await _within_budget(client.fetch_sla_targets(), "contrats SLT")
    except ToolUnavailable as exc:
        # Module iTop des contrats absent : pas une panne, une instance sans SLT.
        if getattr(client, "_is_unknown_class", lambda _exc: False)(exc):
            result = {
                "available": False,
                "reason": "classe SLT absente de cette instance iTop",
                "targets": [],
                "by_severity": {},
            }
            await store.set_history(fingerprint, result, _HISTORY_TTL_S)
            return result
        raise IncidentsUnavailable(str(exc)) from exc

    targets = []
    by_severity: dict[str, dict[str, float]] = {}
    for slt in raw:
        metric = str(slt.get("metric") or "").lower()
        factor = _SLT_UNIT_MINUTES.get(str(slt.get("unit") or "").lower())
        try:
            minutes = float(slt.get("value")) * factor if factor else None
        except (TypeError, ValueError):
            minutes = None
        sev = normalise_severity("itop", slt.get("priority"))
        targets.append(
            {
                "ref": slt.get("ref"),
                "name": slt.get("name"),
                "metric": metric,
                "minutes": minutes,
                "priority": slt.get("priority"),
                "severity": sev,
                "request_type": slt.get("request_type"),
            }
        )
        # Plusieurs contrats peuvent fixer un seuil pour la même priorité :
        # le plus exigeant est retenu pour la comparaison.
        if (
            minutes is not None
            and metric in ("tto", "ttr")
            and slt.get("request_type")
            in (
                None,
                "",
                "incident",
            )
        ):
            current = by_severity.setdefault(sev, {}).get(metric)
            if current is None or minutes < current:
                by_severity[sev][metric] = minutes
    result = {"available": True, "reason": None, "targets": targets, "by_severity": by_severity}
    await store.set_history(fingerprint, result, _HISTORY_TTL_S)
    return result


async def incident_history(
    db: Session,
    days: int = 30,
    region: str | None = None,
    province: str | None = None,
    site: str | None = None,
    search: str | None = None,
    severity: str | None = None,
    status: str | None = None,
    offset: int = 0,
    limit: int = 50,
    organisation: str | None = None,
    node_type: str | None = None,
) -> dict:
    """Historique des tickets iTop ouverts sur la période, clos ou non,
    du plus récent au plus ancien, découpé en pages.

    Lu chez iTop (cache court), jamais recopié : même source que les SLA.
    """
    end = datetime.now(UTC)
    start = end - timedelta(days=days)
    tickets = await _history(start, end)

    nodes, _alerts, _incidents, index = await geo_service.snapshot(db)
    scoped_ids = geo_service.scope_ids(nodes, region, province, site, organisation, node_type)
    links = geo_service.ticket_links(db)
    goals = await _goals(db)
    needle = (search or "").strip().casefold()

    rows = []
    for ticket in tickets:
        ci = (ticket.get("cis") or [{}])[0] if ticket.get("cis") else {}
        node, _source = geo_service.locate_ticket(
            index, f"itop:{ticket.get('id')}", ticket.get("cis"), links
        )
        if scoped_ids is not None and (node is None or node["id"] not in scoped_ids):
            continue
        sev = ticket.get("severity") or normalise_severity("itop", ticket.get("priority"))
        if severity and sev != severity:
            continue
        if status and ticket.get("status") != status:
            continue
        opened = _parse(ticket.get("start_date"))
        resolved = _parse(ticket.get("resolution_date"))
        row = {
            "key": f"itop:{ticket.get('id')}",
            "ref": ticket.get("ref"),
            "title": ticket.get("title"),
            "severity": sev,
            "status": ticket.get("status"),
            "organisation": ticket.get("organisation"),
            "agent": ticket.get("agent"),
            "team": ticket.get("team"),
            "opened_at": ticket.get("start_date"),
            "resolved_at": ticket.get("resolution_date"),
            "closed_at": ticket.get("close_date"),
            "node_key": node["id"] if node else None,
            "node_name": (node or {}).get("name") or ci.get("name"),
            "site": (node or {}).get("site"),
            "province": (node or {}).get("province"),
            "region": (node or {}).get("region"),
            "sla": _sla_state(
                sev,
                opened,
                _parse(ticket.get("assignment_date")),
                resolved,
                goals,
                end,
                ticket.get("itop_sla"),
            ),
        }
        if needle:
            haystack = " ".join(
                str(row.get(field) or "")
                for field in (
                    "ref",
                    "title",
                    "node_name",
                    "site",
                    "province",
                    "region",
                    "organisation",
                    "agent",
                    "team",
                )
            ).casefold()
            if needle not in haystack:
                continue
        row["_node"] = node
        rows.append(row)

    rows.sort(key=lambda r: r["opened_at"] or "", reverse=True)
    page = rows[offset : offset + limit]
    # Position calculée pour la seule page servie : le repli sur le
    # barycentre du site parcourt tout le parc.
    for row in page:
        row["position"] = geo_service.position(row.pop("_node"), nodes)
    return {
        "incidents": page,
        "total": len(rows),
        "offset": offset,
        "limit": limit,
        "days": days,
        "start_at": start.isoformat(),
        "end_at": end.isoformat(),
        "resolved": sum(1 for r in rows if r["resolved_at"]),
        "sla_breached": sum(1 for r in rows if r["sla"]["ttr_status"] == "breached"),
    }


def _median(values: list[float]) -> float | None:
    if not values:
        return None
    ordered = sorted(values)
    middle = len(ordered) // 2
    if len(ordered) % 2:
        return round(ordered[middle], 1)
    return round((ordered[middle - 1] + ordered[middle]) / 2, 1)


def _empty_group() -> dict:
    return {
        "incidents": 0,
        "resolved": 0,
        "evaluated": 0,
        "breached": 0,
        "running": 0,
        "tto": [],
        "ttr": [],
        "sources": Counter(),
    }


async def sla_by_group(
    db: Session,
    group_by: str = "region",
    days: int = 30,
    start_at: datetime | None = None,
    end_at: datetime | None = None,
    region: str | None = None,
    province: str | None = None,
    site: str | None = None,
    organisation: str | None = None,
    node_type: str | None = None,
) -> dict:
    """Respect des engagements sur les incidents iTop, ventilé par région,
    province, site ou équipement.

    Taux = incidents tenus / incidents évalués. Sont évalués les incidents
    résolus dotés d'un objectif ET les incidents ouverts qui l'ont déjà
    dépassé. Un incident en cours encore dans les délais n'est pas compté :
    il peut encore être tenu.
    """
    if group_by not in GROUP_LEVELS:
        raise ValueError(f"Regroupement inconnu : {group_by}")
    end = end_at or datetime.now(UTC)
    start = start_at or (end - timedelta(days=days))
    tickets = await _history(start, end)

    nodes, _alerts, _incidents, index = await geo_service.snapshot(db)
    scoped_ids = geo_service.scope_ids(nodes, region, province, site, organisation, node_type)
    links = geo_service.ticket_links(db)
    goals = await _goals(db)
    now = datetime.now(UTC)

    groups: dict[str, dict] = defaultdict(_empty_group)
    labels: dict[str, dict] = {}
    totals = _empty_group()
    by_severity: dict[str, dict] = defaultdict(_empty_group)
    # Semaine (lundi) d'OUVERTURE du ticket -> compteurs ; et délai de
    # résolution rapporté à l'objectif de sa gravité.
    weekly: dict[str, dict] = defaultdict(_empty_group)
    ratio_counts: dict[str, int] = {key: 0 for key, _l, _m in TTR_RATIO_BUCKETS}
    open_breached = 0

    for ticket in tickets:
        ci = (ticket.get("cis") or [{}])[0] if ticket.get("cis") else {}
        node, _source = geo_service.locate_ticket(
            index, f"itop:{ticket.get('id')}", ticket.get("cis"), links
        )
        if scoped_ids is not None and (node is None or node["id"] not in scoped_ids):
            continue
        severity = ticket.get("severity") or normalise_severity("itop", ticket.get("priority"))
        state = _sla_state(
            severity,
            _parse(ticket.get("start_date")),
            _parse(ticket.get("assignment_date")),
            _parse(ticket.get("resolution_date")),
            goals,
            now,
            ticket.get("itop_sla"),
        )
        if group_by == "node":
            key = node["id"] if node else "__none__"
            labels[key] = {
                "name": (node or {}).get("name") or ci.get("name") or "CI non rattaché",
                "site": (node or {}).get("site"),
                "province": (node or {}).get("province"),
                "region": (node or {}).get("region"),
            }
        else:
            key = geo_service.locality_of(node or {}, group_by)
            labels[key] = {"name": key}
        opened = _parse(ticket.get("start_date"))
        week = (opened - timedelta(days=opened.weekday())).date().isoformat() if opened else None
        goal = goals.get(severity)
        if state["ttr_minutes"] is not None and goal and goal.ttr_target_minutes:
            ratio = state["ttr_minutes"] / goal.ttr_target_minutes
            for bucket_key, _label, limit in TTR_RATIO_BUCKETS:
                if limit is None or ratio <= limit:
                    ratio_counts[bucket_key] += 1
                    break
        elif state["ttr_status"] == "breached":
            open_breached += 1
        targets_buckets = [groups[key], totals, by_severity[severity]]
        if week:
            targets_buckets.append(weekly[week])
        for bucket in targets_buckets:
            bucket["incidents"] += 1
            if ticket.get("resolution_date"):
                bucket["resolved"] += 1
            if state["ttr_status"] in ("met", "breached"):
                bucket["evaluated"] += 1
            if state["ttr_status"] == "breached":
                bucket["breached"] += 1
            if state["ttr_status"] == "running":
                bucket["running"] += 1
            if state["ttr_status"] != "no_target":
                bucket["sources"][state.get("sla_source", "noc")] += 1
            if state["tto_minutes"] is not None:
                bucket["tto"].append(state["tto_minutes"])
            if state["ttr_minutes"] is not None:
                bucket["ttr"].append(state["ttr_minutes"])

    def finish(bucket: dict) -> dict:
        evaluated, breached = bucket["evaluated"], bucket["breached"]
        return {
            "incidents": bucket["incidents"],
            "resolved": bucket["resolved"],
            "evaluated": evaluated,
            "breached": breached,
            "running": bucket["running"],
            "compliance_pct": (
                round(100.0 * (evaluated - breached) / evaluated, 1) if evaluated else None
            ),
            "mtto_minutes": (
                round(sum(bucket["tto"]) / len(bucket["tto"]), 1) if bucket["tto"] else None
            ),
            "mttr_minutes": (
                round(sum(bucket["ttr"]) / len(bucket["ttr"]), 1) if bucket["ttr"] else None
            ),
            # Sur combien de tickets portent ces moyennes, et leur médiane :
            # un ticket sans date d'assignation (passé directement à
            # « résolu ») n'a pas de délai de prise en charge, et une moyenne
            # sur deux tickets ne se lit pas comme une moyenne sur deux cents.
            "tto_count": len(bucket["tto"]),
            "ttr_count": len(bucket["ttr"]),
            "median_tto_minutes": _median(bucket["tto"]),
            "median_ttr_minutes": _median(bucket["ttr"]),
            # Sur quoi repose le respect : compteurs iTop (contrat) ou calcul
            # du NOC en temps continu (tickets sans seuil iTop).
            "sla_basis": {"itop": bucket["sources"]["itop"], "noc": bucket["sources"]["noc"]},
        }

    rows = [{"key": key, **labels[key], **finish(bucket)} for key, bucket in groups.items()]
    rows.sort(
        key=lambda r: (
            r["compliance_pct"] if r["compliance_pct"] is not None else 101,
            -r["breached"],
            str(r["name"]).lower(),
        )
    )
    return {
        "group_by": group_by,
        "start_at": start.isoformat(),
        "end_at": end.isoformat(),
        "scope": {"region": region, "province": province, "site": site},
        "totals": finish(totals),
        "by_severity": [
            {"severity": sev, **finish(by_severity[sev])}
            for sev in SEVERITIES
            if sev in by_severity
        ],
        "rows": rows,
        "weekly": [{"week": week, **finish(bucket)} for week, bucket in sorted(weekly.items())],
        "ttr_distribution": [
            {"key": key, "label": label, "count": ratio_counts[key]}
            for key, label, _limit in TTR_RATIO_BUCKETS
        ]
        + [{"key": "open_breached", "label": "Ouverts, déjà hors délai", "count": open_breached}],
        "targets": {
            sev: {"tto": goal.tta_target_minutes, "ttr": goal.ttr_target_minutes}
            for sev, goal in goals.items()
        },
    }


# ---------------------------------------------------------------------------
# Indicateurs d'incidents du document métier
# ---------------------------------------------------------------------------
# Statuts iTop d'un ticket traité. Un ticket qui porte une date de résolution
# sans être dans l'un d'eux a été rouvert.
_DONE_STATUSES = ("resolved", "closed")

# Un équipement est « récurrent » à partir de ce nombre de tickets sur la
# période : deux pannes peuvent être une coïncidence, trois sont un motif.
RECURRENT_MIN_TICKETS = 3


async def incident_kpis(
    db: Session,
    days: int = 30,
    region: str | None = None,
    province: str | None = None,
    site: str | None = None,
    start_at: datetime | None = None,
    end_at: datetime | None = None,
    organisation: str | None = None,
    node_type: str | None = None,
) -> dict:
    """Volumes, résolution, récurrence, causes et organisations des tickets
    iTop ouverts sur la période — les indicateurs « incidents » de la grille
    de l'agence qui ne se lisent pas sur la seule file en cours.

    Même source et même périmètre que `sla_by_group` : l'historique iTop, lu
    à la demande et jamais recopié. Bornes explicites (`start_at`, `end_at`)
    pour un mois de rapport ; sinon les `days` derniers jours.
    """
    now = datetime.now(UTC)
    end = end_at or now
    start = start_at or (end - timedelta(days=days))
    tickets = await _history(start, end)
    changes = await _status_changes(start, now)

    nodes, _alerts, _incidents, index = await geo_service.snapshot(db)
    scoped_ids = geo_service.scope_ids(nodes, region, province, site, organisation, node_type)
    links = geo_service.ticket_links(db)
    goals = await _goals(db)

    breaches: list[dict] = []
    scoped_tickets: list[dict] = []
    total = resolved = reopened = 0
    by_severity: Counter = Counter()
    causes: Counter = Counter()
    resolved_without_cause = 0
    cause_available = False
    per_equipment: dict[str, dict] = {}
    per_site: dict[str, dict] = {}
    per_org: dict[str, dict] = defaultdict(
        lambda: {"incidents": 0, "resolved": 0, "evaluated": 0, "breached": 0}
    )

    for ticket in tickets:
        ci = (ticket.get("cis") or [{}])[0] if ticket.get("cis") else {}
        node, _source = geo_service.locate_ticket(
            index, f"itop:{ticket.get('id')}", ticket.get("cis"), links
        )
        if scoped_ids is not None and (node is None or node["id"] not in scoped_ids):
            continue
        scoped_tickets.append(ticket)
        severity = ticket.get("severity") or normalise_severity("itop", ticket.get("priority"))
        status = ticket.get("status")
        is_resolved = bool(ticket.get("resolution_date"))
        state = _sla_state(
            severity,
            _parse(ticket.get("start_date")),
            _parse(ticket.get("assignment_date")),
            _parse(ticket.get("resolution_date")),
            goals,
            # État à l'instant, comme sla_by_group : un ticket du mois dernier
            # encore ouvert aujourd'hui a continué de dépasser.
            now,
            ticket.get("itop_sla"),
        )
        if state["ttr_status"] == "breached":
            elapsed = state["ttr_minutes"] or state["elapsed_minutes"]
            target_minutes = state["ttr_target_minutes"]
            breaches.append(
                {
                    "ref": ticket.get("ref"),
                    "title": ticket.get("title"),
                    "severity": severity,
                    "node_name": (node or {}).get("name") or ci.get("name"),
                    "site": (node or {}).get("site"),
                    # Encore ouvert : le dépassement continue de courir.
                    "open": not ticket.get("resolution_date"),
                    "ttr_minutes": elapsed,
                    "target_minutes": target_minutes,
                    "overrun_minutes": state.get("ttr_overrun_minutes")
                    or (
                        round(elapsed - target_minutes, 1)
                        if elapsed is not None and target_minutes is not None
                        else None
                    ),
                    "sla_source": state["sla_source"],
                }
            )

        total += 1
        by_severity[severity] += 1
        if is_resolved and status in _DONE_STATUSES:
            resolved += 1
            code = ticket.get("resolution_code")
            if code is not None:
                cause_available = True
                if code:
                    causes[code] += 1
                else:
                    resolved_without_cause += 1
        elif is_resolved:
            reopened += 1

        org = per_org[ticket.get("organisation") or "Organisation non renseignée"]
        org["incidents"] += 1
        org["resolved"] += int(is_resolved and status in _DONE_STATUSES)
        org["evaluated"] += int(state["ttr_status"] in ("met", "breached"))
        org["breached"] += int(state["ttr_status"] == "breached")

        name = (node or {}).get("name") or ci.get("name")
        if name:
            key = node["id"] if node else f"ci:{name.casefold()}"
            item = per_equipment.setdefault(
                key,
                {
                    "node_key": node["id"] if node else None,
                    "name": name,
                    "site": (node or {}).get("site"),
                    "incidents": 0,
                    "critical": 0,
                    "last_opened_at": None,
                },
            )
            item["incidents"] += 1
            item["critical"] += int(severity == "critical")
            item["last_opened_at"] = max(
                filter(None, (item["last_opened_at"], ticket.get("start_date"))), default=None
            )
        site_name = (node or {}).get("site")
        if site_name:
            entry = per_site.setdefault(
                site_name,
                {
                    "site": site_name,
                    "region": node.get("region"),
                    "incidents": 0,
                    "critical": 0,
                    "breached": 0,
                },
            )
            entry["incidents"] += 1
            entry["critical"] += int(severity == "critical")
            entry["breached"] += int(state["ttr_status"] == "breached")

    recurrent = sorted(
        (item for item in per_equipment.values() if item["incidents"] >= RECURRENT_MIN_TICKETS),
        key=lambda item: (-item["incidents"], -item["critical"], item["name"].lower()),
    )
    causes_total = sum(causes.values())
    breaches.sort(key=lambda row: -(row["overrun_minutes"] or 0))
    return {
        "days": max(1, (end - start).days),
        "start_at": start.isoformat(),
        "end_at": end.isoformat(),
        "total": total,
        "breached": len(breaches),
        # Les plus longs dépassements : la liste de la revue de service.
        "breaches": breaches[:15],
        "resolved": resolved,
        "resolution_rate_pct": round(100.0 * resolved / total, 1) if total else None,
        "by_severity": {sev: by_severity.get(sev, 0) for sev in SEVERITIES},
        "reopened": reopened,
        "reopened_pct": round(100.0 * reopened / total, 1) if total else None,
        # Temps moyen par étape du cycle harmonisé (AM-20).
        "stage_times": stage_times(scoped_tickets, changes),
        "recurrent_threshold": RECURRENT_MIN_TICKETS,
        "recurrent_nodes": len(recurrent),
        "recurrent_incidents": sum(item["incidents"] for item in recurrent),
        "recurrent": recurrent[:10],
        # None : l'instance iTop ne publie pas de code de résolution. Un
        # zéro ferait croire que toutes les causes sont renseignées.
        "cause_available": cause_available,
        "without_cause": resolved_without_cause if cause_available else None,
        "without_cause_pct": (
            round(100.0 * resolved_without_cause / resolved, 1)
            if cause_available and resolved
            else None
        ),
        "causes": [
            {
                "cause": cause,
                "count": count,
                "share_pct": round(100.0 * count / causes_total, 1),
            }
            for cause, count in causes.most_common(10)
        ],
        "top_sites": sorted(
            per_site.values(), key=lambda s: (-s["incidents"], -s["critical"], s["site"])
        )[:10],
        "by_organisation": sorted(
            (
                {
                    "organisation": name,
                    **bucket,
                    "compliance_pct": (
                        round(
                            100.0
                            * (bucket["evaluated"] - bucket["breached"])
                            / bucket["evaluated"],
                            1,
                        )
                        if bucket["evaluated"]
                        else None
                    ),
                }
                for name, bucket in per_org.items()
            ),
            key=lambda row: (-row["incidents"], row["organisation"]),
        )[:15],
    }


# ---------------------------------------------------------------------------
# Rattachement manuel ticket -> équipement (AM-19)
# ---------------------------------------------------------------------------
class LinkRefused(ValueError):
    """Rattachement impossible : la raison est destinée à l'utilisateur."""

    def __init__(self, status: int, message: str):
        self.status = status
        super().__init__(message)


async def link_ticket(db: Session, key: str, node_id: str, note: str | None, actor) -> dict:
    """Rattache un ticket iTop ouvert à un équipement connu du NOC.

    Refusé si iTop lie déjà le ticket à un CI reconnu : la correction se fait
    alors dans iTop, le NOC ne contredit pas la CMDB. Renvoie le détail
    « avant / après » à journaliser.
    """
    from app.models import TicketLink

    _nodes, _alerts, incidents, index = await geo_service.snapshot(db)
    record = next((item for item in incidents if item["key"] == key), None)
    if record is None:
        raise LinkRefused(404, "Ticket introuvable parmi les tickets iTop ouverts")
    if record.get("link_source") == "ci":
        raise LinkRefused(
            409,
            "Ce ticket est déjà lié à un équipement (CI) dans iTop : corrigez le lien dans iTop.",
        )
    node = index.by_id.get(node_id)
    if node is None:
        raise LinkRefused(404, "Équipement inconnu du NOC")
    previous = db.query(TicketLink).filter(TicketLink.ticket_key == key).one_or_none()
    before = {"node_id": previous.node_id, "node_name": previous.node_name} if previous else None
    if previous is None:
        previous = TicketLink(ticket_key=key)
        db.add(previous)
    previous.node_id = node["id"]
    previous.node_name = node.get("name")
    previous.note = (note or "").strip() or None
    previous.created_by = getattr(actor, "id", None)
    previous.created_at = datetime.now(UTC)
    db.commit()
    geo_service.invalidate_ticket_links()
    return {
        "ticket": record.get("ticket_ref") or key,
        "node": {"from": (before or {}).get("node_name"), "to": node.get("name")},
        "node_id": node["id"],
        "previous_source": record.get("link_source"),
        "note": previous.note,
    }


def unlink_ticket(db: Session, key: str) -> dict | None:
    """Retire le rattachement manuel d'un ticket ; None s'il n'y en avait pas."""
    from app.models import TicketLink

    link = db.query(TicketLink).filter(TicketLink.ticket_key == key).one_or_none()
    if link is None:
        return None
    detail = {"node": {"from": link.node_name, "to": None}, "node_id": link.node_id}
    db.delete(link)
    db.commit()
    geo_service.invalidate_ticket_links()
    return detail
