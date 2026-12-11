"""
Écran Interopérabilité — l'état de la chaîne de collecte, vu par l'exploitant.

C'EST L'ÉCRAN LE PLUS IMPORTANT DU TABLEAU DE BORD, et c'est contre-intuitif.
Tous les autres écrans montrent le réseau ; celui-ci montre si l'on a le
DROIT de croire les autres écrans. Un mur d'alertes vide peut vouloir dire
« tout va bien » ou « le collecteur est mort depuis quatre heures », et
personne ne doit avoir à deviner lequel.

D'où trois règles suivies partout dans ce module :

  * un outil configuré dont le collecteur n'a jamais joint l'API apparaît
    comme « jamais collecté », il ne disparaît pas de la liste ;
  * le message d'erreur brut de l'outil est affiché TEL QUEL — « HTTP 401 »,
    « certificat expiré », « profil REST Services User requis » disent
    chacun quoi faire, là où « intégration en erreur » ne dit rien ;
  * l'âge de l'instantané est toujours rendu, même quand tout va bien.
"""
from __future__ import annotations

import logging
from datetime import UTC, datetime

from integrations import formulas

from app.core.config import COLLECT_INTERVAL_S, COLLECT_SLOW_INTERVAL_S, COLLECT_SLOW_TOOLS
from app.services import live_service, node_service

logger = logging.getLogger(__name__)


def _freshness(checked_at: str | None, tool: str | None = None) -> tuple[float | None, bool]:
    """Âge d'un contrôle et sa péremption.

    Le seuil est de deux cycles : un cycle raté est un incident de parcours,
    deux cycles ratés sont une panne. Alerter au premier ferait clignoter
    l'écran à chaque hoquet réseau, et l'exploitant cesserait de le regarder.
    """
    if not checked_at:
        return None, True
    try:
        at = datetime.fromisoformat(checked_at)
    except (TypeError, ValueError):
        return None, True
    if at.tzinfo is None:
        at = at.replace(tzinfo=UTC)
    age = (datetime.now(UTC) - at).total_seconds()
    interval = COLLECT_SLOW_INTERVAL_S if tool in COLLECT_SLOW_TOOLS else COLLECT_INTERVAL_S
    return age, age > interval * 2


# Indicateurs qui dépendent de chaque source : affichés sur Collecte ETL et
# repris par le bandeau. Seule table de la plateforme.
_STATES_KPI = (
    "États du parc",
    "Équipements hors service",
    "Disponibilité",
    "Alertes",
    "Santé réseau",
)
_MEASURES_KPI = ("Latence", "Perte de paquets", "Débits", "CPU / mémoire / disque")
KPI_BY_TOOL: dict[str, tuple[str, ...]] = {
    "zabbix": _STATES_KPI + _MEASURES_KPI + ("Maintenances",),
    "centreon": _STATES_KPI + _MEASURES_KPI,
    "netxms": _STATES_KPI + ("Interfaces et liens", "Disponibilité calculée par l'agence"),
    "nagios": _STATES_KPI,
    "nsp": _STATES_KPI,
    "itop": (
        "Incidents",
        "SLA",
        "Maintenances",
        "Interventions",
        "Couverture CMDB",
        "Santé réseau (part incidents)",
    ),
}

# États d'une source, calculés ICI et nulle part ailleurs : chaque écran qui
# refaisait ce calcul finissait par donner une autre réponse.
STATE_LABEL = {
    "ok": "opérationnelle",
    "partial": "lecture partielle",
    "no_data": "opérationnelle, ne retourne aucune donnée",
    "stale": "collecte en retard ou interrompue",
    "stopped": "source arrêtée, données figées",
    "error": "indisponible",
    "unknown": "jamais collectée",
    "not_configured": "non configurée",
}


def source_state(tool: dict, stale: bool, data_until: str | None, log: dict) -> str:
    if tool.get("not_configured"):
        return "not_configured"
    if tool.get("never_collected"):
        # Clé de santé expirée (collecteur arrêté) ≠ source jamais collectée.
        return "stale" if log.get("last_success_at") or log.get("last_error_at") else "unknown"
    if stale:
        return "stale"
    if not tool.get("reachable"):
        return "partial" if tool.get("partial") else "error"
    if data_until:
        return "stopped"
    if tool.get("notes"):
        return "partial"
    if tool.get("nodes") == 0 and tool.get("alerts") == 0:
        return "no_data"
    return "ok"


def _age_s(stamp: str | None) -> float | None:
    if not stamp:
        return None
    try:
        at = datetime.fromisoformat(stamp)
    except (TypeError, ValueError):
        return None
    at = at if at.tzinfo else at.replace(tzinfo=UTC)
    return max(0.0, (datetime.now(UTC) - at).total_seconds())


async def _nodes_by_tool() -> dict[str, int] | None:
    try:
        rows = await node_service.coverage_by_tool()
    except live_service.SnapshotUnavailable:
        return None
    return {row["tool"]: row["nodes"] for row in rows}


# Un message d'erreur peut citer une adresse interne : réservé à l'exploitation.
_ERROR_ROLES = ("directeur", "chef_noc", "technicien")


async def status(role: str | None = None) -> dict:
    """État complet de la chaîne de collecte."""
    tools = await live_service.get_tools_health()
    # Heure de la dernière collecte RÉUSSIE de l'inventaire, par outil : ce
    # que les tuiles affichent comme « dernière donnée » quand l'outil est en
    # erreur (INC-24). `checked_at` n'est que l'heure du dernier essai.
    collected = await live_service.source_collected_at()
    frozen = await live_service.frozen_sources()

    by_tool = await _nodes_by_tool()
    show_errors = role is None or role in _ERROR_ROLES

    rows = []
    for tool in tools:
        age, stale = _freshness(tool.get("checked_at"), tool["tool"])
        log = await live_service.tool_log(tool["tool"])
        until = frozen.get(tool["tool"])
        state = source_state(tool, stale, until, log)
        # Dernière DONNÉE : celle d'une source arrêtée est sa date d'arrêt, pas
        # l'heure à laquelle on l'a relue.
        last_success = collected.get(tool["tool"]) or log.get("last_success_at")
        current_error = tool.get("error") or "; ".join(tool.get("notes") or ()) or None
        rows.append(
            {
                "tool": tool["tool"],
                "configured": bool(tool.get("configured")),
                "reachable": bool(tool.get("reachable")),
                "never_collected": bool(tool.get("never_collected")),
                "not_configured": bool(tool.get("not_configured")),
                "version": tool.get("version"),
                "latency_ms": tool.get("latency_ms"),
                # Message brut de l'outil. Volontairement non reformulé.
                "error": current_error if show_errors else None,
                # Reste lisible après le rétablissement.
                "last_error": (log.get("last_error") or current_error) if show_errors else None,
                "last_error_at": log.get("last_error_at"),
                "state": state,
                "state_label": STATE_LABEL[state],
                "failing": state not in ("ok", "not_configured"),
                "kpis": list(KPI_BY_TOOL.get(tool["tool"], ())),
                "data_age_s": _age_s(last_success),
                "freshness": formulas.freshness(
                    _age_s(last_success),
                    COLLECT_SLOW_INTERVAL_S
                    if tool["tool"] in COLLECT_SLOW_TOOLS
                    else COLLECT_INTERVAL_S,
                ),
                # Équipements de l'instantané que cette source décrit.
                "nb_nodes": None
                if by_tool is None
                else by_tool.get(tool["tool"], 0 if state in ("ok", "no_data") else None),
                "nb_metrics": tool.get("metrics"),
                "checked_at": tool.get("checked_at"),
                # Source arrêtée : joignable, mais sans donnée depuis cette date.
                "data_until": until,
                "last_success_at": last_success,
                "age_s": age,
                "stale": stale,
            }
        )

    # `get_meta` lève si la collecte est arrêtée. Ici on l'attrape : cet
    # écran doit RESTER affichable quand tout le reste ne l'est plus — c'est
    # précisément le moment où l'exploitant en a besoin.
    try:
        meta = await live_service.get_meta()
        collector_running = True
    except live_service.SnapshotUnavailable:
        meta = None
        collector_running = False

    return {
        "collector": {
            "running": collector_running,
            "collected_at": meta.get("collected_at") if meta else None,
            "duration_s": meta.get("duration_s") if meta else None,
            "interval_s": COLLECT_INTERVAL_S,
            "snapshot_age_s": await live_service.snapshot_age_s(),
            "stale": await live_service.is_stale(),
            "nodes": meta.get("nodes") if meta else None,
            "alerts": meta.get("alerts") if meta else None,
            "itsm_tickets": meta.get("itsm_tickets") if meta else None,
        },
        "tools": rows,
        "configured": [row["tool"] for row in rows if row["configured"]],
        # Statut global, le même sur toutes les pages.
        "tools_total": sum(1 for row in rows if row["configured"]),
        "tools_healthy": sum(1 for row in rows if row["state"] == "ok"),
        "tools_failing": [row["tool"] for row in rows if row["failing"]],
        "merge": (meta or {}).get("merge"),
        "source_data": (meta or {}).get("source_data"),
        "orphan_alerts": (meta or {}).get("orphan_alerts"),
    }


async def merge_report() -> dict:
    """Détail des rapprochements multi-outils.

    Cet écran répond à deux questions du responsable du NOC :
      « le parc affiché est-il le vrai parc, ou compte-t-il des doublons ? »
      « quels équipements ne sont vus que par un seul outil ? »

    La seconde est la plus utile : un équipement vu par un seul outil est un
    point de rupture — si cet outil tombe, on le perd de vue sans le savoir.
    """
    try:
        meta = await live_service.get_meta()
    except live_service.SnapshotUnavailable:
        return {
            "available": False,
            "reason": "Aucun instantané : le collecteur ne publie plus.",
        }

    merge = meta.get("merge") or {}
    raw = merge.get("raw", 0)
    merged = merge.get("merged", 0)
    return {
        "available": True,
        "raw_entries": raw,
        "merged_nodes": merged,
        # Nombre de vues qui ont été repliées sur un équipement existant.
        "duplicates_resolved": max(0, raw - merged),
        "matched_by_ip": merge.get("matched_by_ip", 0),
        "matched_by_name": merge.get("matched_by_name", 0),
        "matched_by_verified_identity": merge.get("matched_by_verified_identity", 0),
        "ambiguous_total": merge.get("ambiguous_total", 0),
        "ambiguities": merge.get("ambiguities", []),
        "state_conflicts": merge.get("state_conflicts", []),
        # Anciens instantanés : de simples noms, sans identifiant ni outil.
        "single_source_nodes": [
            item if isinstance(item, dict) else {"id": None, "name": item, "tool": None}
            for item in merge.get("single_source", [])
        ],
        "single_source_total": next(
            (
                row["nodes"]
                for row in await node_service.coverage_by_tool()
                if row["tool"] == "_single_source"
            ),
            0,
        ),
        "orphan_alerts": meta.get("orphan_alerts", 0),
        "orphan_samples": meta.get("orphan_samples", []),
    }
