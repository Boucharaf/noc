"""
Métriques — état instantané depuis Redis, courbes depuis les outils sources.

DEUX CHEMINS TRÈS DIFFÉRENTS, et il faut savoir lequel on emprunte :

  `network_snapshot()`, `top_nodes()`  — lisent l'instantané Redis. Quelques
      microsecondes, jamais en échec tant que le collecteur tourne. Ce sont
      eux qui alimentent le mur et les tuiles.

  `node_series()`, `network_series()`  — interrogent l'OUTIL SOURCE, avec
      cache. Quelques centaines de millisecondes au premier appel, et
      dépendantes de la disponibilité de Zabbix ou Centreon. Ils
      n'alimentent que les écrans qu'un exploitant ouvre explicitement.

Ne jamais mettre le second chemin sur un écran qui se rafraîchit tout seul :
ce serait rendre au parc de production la charge qu'on vient de lui retirer.
"""
from __future__ import annotations

import asyncio
import hashlib
import logging
import statistics
from datetime import UTC, datetime

from sqlalchemy.orm import Session

from app.core.config import METRIC_TYPES, link_class
from app.services import history_service, live_service, node_service

logger = logging.getLogger(__name__)


async def network_snapshot(
    db: Session, nodes: list[dict] | None = None, records: list[dict] | None = None
) -> dict:
    """Santé du réseau à l'instant présent, sur le périmètre fourni."""
    nodes = await node_service.nodes_with_maintenance(db) if nodes is None else nodes
    summary = await live_service.fleet_summary(nodes, records)
    no_alerts = await live_service.never_read("alerts", live_service.ALERT_TOOLS)

    return {
        "nodes_total": summary["nodes_total"],
        "nodes_up": summary["nodes_by_state"].get("up", 0),
        "nodes_down": summary["nodes_by_state"].get("down", 0),
        "nodes_degraded": summary["nodes_by_state"].get("degraded", 0),
        # « silent » n'est pas « up ». Un équipement dont l'outil ne dit plus
        # rien est un trou de supervision, et le compter comme sain est la
        # façon la plus sûre de rater une panne.
        "nodes_silent": summary["nodes_by_state"].get("silent", 0),
        "nodes_maintenance": summary["nodes_by_state"].get("maintenance", 0),
        "nodes_unknown": summary["nodes_by_state"].get("unknown", 0),
        "fleet_health_pct": summary["fleet_health_pct"],
        "fleet_availability_pct": summary["fleet_availability_pct"],
        "nodes_supervised": summary["nodes_supervised"],
        "nodes_unsupervised": summary["nodes_unsupervised"],
        "availability_basis": summary["availability_basis"],
        "alerts_total": None if no_alerts else summary["alerts_total"],
        "alerts_critical": (
            None if no_alerts else summary["alerts_by_severity"].get("critical", 0)
        ),
        "tools_covering": len(
            {tool for node in nodes for tool in (node.get("sources") or {})}
        ),
        # Latence, pertes, débits, CPU… : dernières valeurs relevées par le
        # collecteur, moyennées sur le périmètre.
        **_fleet_averages(nodes, await live_service.get_latest()),
        "links": link_summary(nodes),
        "agency_availability": agency_availability(nodes),
        "snapshot_age_s": await live_service.snapshot_age_s(),
        "stale": await live_service.is_stale(),
    }


def percentile(values: list[float], rank: float) -> float:
    """Percentile par interpolation linéaire (méthode « inclusive »)."""
    ordered = sorted(values)
    if not ordered:
        raise ValueError("percentile d'une liste vide")
    position = (len(ordered) - 1) * rank / 100
    low = int(position)
    high = min(low + 1, len(ordered) - 1)
    return ordered[low] + (ordered[high] - ordered[low]) * (position - low)


def _facts(node: dict, key: str) -> list[dict]:
    """Un fait de fiche (Node.details) chez chaque outil qui le publie."""
    return [
        facts[key] for facts in (node.get("details") or {}).values()
        if isinstance(facts, dict) and isinstance(facts.get(key), dict)
    ]


def link_summary(nodes: list[dict]) -> dict | None:
    """Disponibilité des liens : état réel des interfaces (NetXMS).

    Deux lectures (voir integrations.netxms.interface_summary) : les
    interfaces ACTIVÉES — dont des ports libres, inactifs sans être en panne —
    et les interfaces SURVEILLÉES, que l'outil attend actives. La seconde est
    la disponibilité des liens au sens strict ; la première dit combien de
    ports activés ne transmettent rien. None si aucune source ne publie
    l'état des interfaces sur le périmètre.
    """
    totals = {key: 0 for key in (
        "total", "enabled", "enabled_up", "enabled_down", "watched", "watched_down",
        "capacity_bps",
    )}
    covered = 0
    unmeasured = 0
    for node in nodes:
        summaries = _facts(node, "interfaces")
        if not summaries:
            continue
        # INC-07 : l'inventaire d'interfaces d'un équipement non supervisé
        # (état inconnu) ou dont l'outil n'a pas répondu est DÉCLARATIF — la
        # configuration, pas l'état réel. Il n'entre pas dans les taux.
        if node.get("state") not in ("up", "degraded", "down") or (
            "netxms" in (node.get("stale_sources") or [])
        ):
            unmeasured += 1
            continue
        covered += 1
        for summary in summaries:
            for key in totals:
                totals[key] += int(summary.get(key) or 0)
    if not covered and not unmeasured:
        return None
    measured = totals["enabled_up"] + totals["enabled_down"]
    return {
        "nodes": covered,
        # Équipements dont l'inventaire d'interfaces existe mais n'est pas
        # mesuré : affichés à part (« Non mesuré »), jamais comptés.
        "unmeasured_nodes": unmeasured,
        **totals,
        "enabled_up_pct": round(100 * totals["enabled_up"] / measured, 2) if measured else None,
        "watched_up_pct": (
            round(100 * (totals["watched"] - totals["watched_down"]) / totals["watched"], 2)
            if totals["watched"] else None
        ),
    }


def agency_availability(nodes: list[dict]) -> dict | None:
    """Disponibilité calculée par l'agence dans NetXMS (attributs
    personnalisés), moyennée sur les équipements qui la portent. None si
    aucun équipement du périmètre n'en a."""
    values = [item for node in nodes for item in _facts(node, "availability")[:1]]
    if not values:
        return None

    def mean(key: str) -> float | None:
        numbers = [v[key] for v in values if v.get(key) is not None]
        return round(sum(numbers) / len(numbers), 3) if numbers else None

    return {
        "nodes": len(values),
        "avg_pct": mean("pct"),
        "avg_mttr_h": mean("mttr_h"),
        "avg_mtbf_h": mean("mtbf_h"),
        "failures": sum(v.get("failures") or 0 for v in values),
        "computed_at": max((v["computed_at"] for v in values if v.get("computed_at")),
                           default=None),
    }


# Ordre de préférence quand plusieurs outils mesurent le même équipement —
# le même que history_service.fetch_node_series.
_LATEST_ORDER = ("zabbix", "centreon", "netxms", "nagios", "nsp")

# Moyennes du parc publiées dans l'instantané réseau : champ de la réponse
# pour chaque type de métrique.
_FLEET_AVERAGES = {
    "latency_ms": "avg_latency_ms",
    "packet_loss_pct": "packet_loss_pct",
    "bandwidth_in_mbps": "avg_bandwidth_in_mbps",
    "bandwidth_out_mbps": "avg_bandwidth_out_mbps",
    "cpu_pct": "avg_cpu_pct",
    "ram_pct": "avg_ram_pct",
    "disk_pct": "avg_disk_pct",
    "uptime": "avg_uptime",
}


def _latest_of(node: dict, latest: dict[str, dict[str, float]]) -> dict[str, float]:
    """Dernière valeur de chaque mesure d'un équipement : premier outil qui la
    mesure, dans l'ordre de préférence."""
    sources = node.get("sources") or {}
    seen: dict[str, float] = {}
    for tool in _LATEST_ORDER:
        ref = sources.get(tool)
        values = latest.get(f"{tool}:{ref}") if ref else None
        for metric, value in (values or {}).items():
            seen.setdefault(metric, value)
    return seen


def _links_measured(node: dict) -> bool:
    """Même règle que link_summary (INC-07) : l'état des interfaces d'un
    équipement non supervisé, ou dont NetXMS n'a pas répondu, est déclaratif."""
    return node.get("state") in ("up", "degraded", "down") and (
        "netxms" not in (node.get("stale_sources") or [])
    )


def degraded_links(nodes: list[dict], latest: dict[str, dict[str, float]], limit: int = 20) -> dict:
    """Top des liens dégradés (AM-36).

    · Liens SURVEILLÉS hors service, un par un (NetXMS : interfaces activées
      que l'outil attend actives), les plus gros d'abord — la capacité perdue.
    · Équipements dont les liens sont les plus CHARGÉS : débit le plus fort
      des deux sens ÷ capacité installée. NetXMS publie la capacité par
      interface, mais les débits des outils sont par équipement : la charge
      est donc par équipement, et dite comme telle.

    Un équipement dont l'état des liens n'est pas mesuré est compté à part,
    jamais comme « 0 lien en panne ».
    """
    down, loaded = [], []
    watched = unknown = unmeasured = 0
    for node in nodes:
        links = [link for f in (node.get("details") or {}).values()
                 if isinstance(f, dict) for link in (f.get("links") or [])]
        capacity = _capacity_bps(node)
        if (links or capacity) and not _links_measured(node):
            unmeasured += 1
            continue
        base = {"node_id": node["id"], "node_name": node.get("name"), "site": node.get("site"),
                "role": node.get("role"), "link_class": link_class(node)}
        for link in links:
            watched += 1
            if link.get("state") == "down":
                down.append({**base, "link": link.get("name"),
                             "speed_bps": link.get("speed_bps") or 0})
            elif link.get("state") == "unknown":
                unknown += 1
        seen = _latest_of(node, latest)
        flows = [seen[m] for m in ("bandwidth_in_mbps", "bandwidth_out_mbps") if m in seen]
        if capacity and flows:
            used = max(flows) * 1e6
            loaded.append({**base, "used_bps": round(used), "capacity_bps": capacity,
                           "utilisation_pct": round(100.0 * used / capacity, 2)})
    down.sort(key=lambda row: (-row["speed_bps"], row["node_name"] or ""))
    loaded.sort(key=lambda row: -row["utilisation_pct"])
    return {
        "watched_links": watched,
        "links_down": len(down),
        "links_unknown": unknown,
        "unmeasured_nodes": unmeasured,
        "down": down[:limit],
        "loaded": loaded[:limit],
        "loaded_nodes": len(loaded),
    }


def _fleet_averages(nodes: list[dict], latest: dict[str, dict[str, float]]) -> dict:
    """Moyennes des dernières valeurs sur le périmètre.

    Chaque équipement compte UNE fois par métrique (premier outil qui la
    mesure, dans l'ordre de préférence) ; la moyenne porte sur les seuls
    équipements qui la mesurent, et ce nombre est publié à côté
    (`metric_nodes`) : une latence moyenne sur 6 équipements d'un parc de
    1 300 ne se lit pas comme une latence du parc.
    """
    sums: dict[str, float] = {}
    counts: dict[str, int] = {}
    latencies: list[float] = []
    used_bps = capacity_bps = 0.0
    usage_nodes = 0
    reporting = 0
    for node in nodes:
        seen = _latest_of(node, latest)
        if seen:
            reporting += 1
        for metric, value in seen.items():
            if metric in _FLEET_AVERAGES:
                sums[metric] = sums.get(metric, 0.0) + value
                counts[metric] = counts.get(metric, 0) + 1
        if "latency_ms" in seen:
            latencies.append(float(seen["latency_ms"]))
        # Capacité UTILISÉE (INC-08) : seulement sur un équipement dont on
        # connaît À LA FOIS le débit (Zabbix, Centreon) et la capacité installée
        # (NetXMS) ; le plus chargé des deux sens, liens en duplex intégral.
        capacity = sum(int(f.get("capacity_bps") or 0) for f in _facts(node, "interfaces"))
        flows = [seen[m] for m in ("bandwidth_in_mbps", "bandwidth_out_mbps") if m in seen]
        if capacity and flows:
            used_bps += max(flows) * 1e6
            capacity_bps += capacity
            usage_nodes += 1
    result = {
        field: (round(sums[metric] / counts[metric], 3) if counts.get(metric) else None)
        for metric, field in _FLEET_AVERAGES.items()
    }
    # KPI-19 : la latence se lit au 95e percentile, pas en moyenne.
    result["p95_latency_ms"] = round(percentile(latencies, 95), 1) if latencies else None
    result["capacity_usage"] = (
        {
            "nodes": usage_nodes,
            "used_bps": round(used_bps),
            "capacity_bps": round(capacity_bps),
            "utilisation_pct": round(100.0 * used_bps / capacity_bps, 2),
        }
        if usage_nodes else None
    )
    result["metric_types_available"] = sorted(counts)
    result["metric_nodes"] = counts
    result["nodes_measured"] = reporting
    return result


async def nodes_down(db: Session, nodes: list[dict] | None = None) -> list[dict]:
    """Équipements en panne ou muets, les plus critiques d'abord."""
    nodes = await node_service.nodes_with_maintenance(db) if nodes is None else nodes
    affected = [n for n in nodes if n.get("state") in ("down", "degraded", "unknown")]
    order = {"down": 0, "degraded": 1, "unknown": 2}
    affected.sort(
        key=lambda n: (order.get(n.get("state"), 9), -n.get("alerts", 0), n.get("name", ""))
    )
    return [
        {
            "id": node["id"],
            "name": node["name"],
            "hostname": node.get("hostname"),
            "ip": node.get("ip"),
            "state": node.get("state"),
            "site": node.get("site"),
            "alerts": node.get("alerts", 0),
            "worst_severity": node.get("worst_severity"),
            "tools": sorted((node.get("sources") or {}).keys()),
        }
        for node in affected
    ]


async def top_nodes(limit: int, db: Session, nodes: list[dict] | None = None) -> list[dict]:
    """Équipements les plus alertants.

    Classement fait sur l'instantané et non sur un historique : la question
    posée est « qui me pose problème MAINTENANT », pas « qui m'a posé
    problème ce mois-ci » — celle-là est dans les KPI.
    """
    nodes = await node_service.nodes_with_maintenance(db) if nodes is None else nodes
    ranked = sorted(nodes, key=lambda n: -n.get("alerts", 0))
    return [
        {
            "id": node["id"],
            "name": node["name"],
            "site": node.get("site"),
            "state": node.get("state"),
            "alerts": node.get("alerts", 0),
            "worst_severity": node.get("worst_severity"),
            "node_type": node.get("node_type"),
        }
        for node in ranked[:limit]
        if node.get("alerts", 0) > 0
    ]


async def node_series(
    node_id: str,
    metric_type: str,
    period: str | None = None,
    start: datetime | None = None,
    end: datetime | None = None,
) -> dict:
    """Courbe d'un équipement, lue chez son outil source."""
    node = await live_service.get_node(node_id)
    if node is None:
        return {"error": "Équipement inconnu de l'instantané courant", "points": []}

    window_start, window_end = history_service.resolve_window(period, start, end)
    result = await history_service.fetch_node_series(
        node, metric_type, window_start, window_end
    )
    return {
        **result,
        "node_id": node_id,
        "node_name": node.get("name"),
        "start": window_start.isoformat(),
        "end": window_end.isoformat(),
    }


async def node_all_series(
    node_id: str, period: str | None = None
) -> dict:
    """Toutes les métriques d'un équipement, en parallèle.

    Les sept types sont demandés en même temps et non l'un après l'autre :
    en série, ouvrir une fiche d'équipement coûterait sept allers-retours
    vers Zabbix, soit plusieurs secondes d'attente pour l'exploitant.
    """
    node = await live_service.get_node(node_id)
    if node is None:
        return {"error": "Équipement inconnu de l'instantané courant", "series": {}}

    window_start, window_end = history_service.resolve_window(period, None, None)
    results = await asyncio.gather(
        *(
            history_service.fetch_node_series(node, metric, window_start, window_end)
            for metric in METRIC_TYPES
        ),
        return_exceptions=True,
    )

    series: dict[str, dict] = {}
    for metric, result in zip(METRIC_TYPES, results, strict=True):
        if isinstance(result, BaseException):
            logger.warning("Série %s de %s en échec : %s", metric, node_id, result)
            series[metric] = {"points": [], "source": None, "errors": [str(result)]}
        else:
            series[metric] = result

    return {
        "node_id": node_id,
        "node_name": node.get("name"),
        "start": window_start.isoformat(),
        "end": window_end.isoformat(),
        "series": series,
    }


async def node_latest(node_id: str) -> dict:
    node = await live_service.get_node(node_id)
    if node is None:
        return {"error": "Équipement inconnu de l'instantané courant", "latest": {}}
    result = await history_service.fetch_node_latest(node)
    return {
        "node_id": node_id,
        "node_name": node.get("name"),
        **result,
    }


def _jitter_points(points: list[dict]) -> list[dict]:
    """Gigue (KPI-21, au sens de la RFC 3550) : écart absolu entre deux
    mesures de latence successives, daté de la seconde. Une seule mesure ne
    donne aucune gigue — et non une gigue nulle."""
    ordered = sorted(points, key=lambda point: point["at"])
    return [
        {"at": current["at"], "value": abs(float(current["value"]) - float(previous["value"]))}
        for previous, current in zip(ordered, ordered[1:], strict=False)
    ]


def _capacity_bps(node: dict) -> int:
    return sum(int(f.get("capacity_bps") or 0) for f in _facts(node, "interfaces"))


async def _fetch_metric(node: dict, metric_type: str, start: datetime, end: datetime) -> dict:
    """Série d'un équipement, mesures calculées par le NOC comprises."""
    if metric_type == "jitter_ms":
        result = await history_service.fetch_node_series(node, "latency_ms", start, end)
        return {**result, "points": _jitter_points(result.get("points") or [])}
    if metric_type == "bandwidth_util_pct":
        # KPI-22 : débit (le plus chargé des deux sens, à la minute) ÷ capacité
        # installée du MÊME équipement. Sans capacité connue : pas de mesure.
        capacity = _capacity_bps(node)
        if not capacity:
            return {"points": [], "errors": []}
        flows = await asyncio.gather(
            history_service.fetch_node_series(node, "bandwidth_in_mbps", start, end),
            history_service.fetch_node_series(node, "bandwidth_out_mbps", start, end),
        )
        by_minute: dict[str, float] = {}
        for flow in flows:
            for point in flow.get("points") or []:
                at = datetime.fromisoformat(point["at"]).astimezone(UTC)
                minute = at.replace(second=0, microsecond=0).isoformat()
                by_minute[minute] = max(by_minute.get(minute, 0.0), float(point["value"]))
        return {
            "points": [
                {"at": minute, "value": round(100.0 * mbps * 1e6 / capacity, 3)}
                for minute, mbps in sorted(by_minute.items())
            ],
            "errors": [error for flow in flows for error in flow.get("errors", [])],
        }
    return await history_service.fetch_node_series(node, metric_type, start, end)


async def network_series(
    metric_type: str,
    period: str | None = None,
    sample: int = 12,
    site: str | None = None,
    organisation: str | None = None,
    node_type: str | None = None,
    nodes: list[dict] | None = None,
    previous: bool = False,
) -> dict:
    """Courbe agrégée du réseau, sur un ÉCHANTILLON d'équipements.

    Interroger tout le parc produirait autant d'appels qu'il y a
    d'équipements — exactement ce que cette architecture évite. On échantillonne
    un échantillon stable réparti sans privilégier les équipements en alerte.
    L'écran indique la taille de l'échantillon et combien d'équipements ont
    réellement fourni des mesures; ce résultat ne prétend pas être le parc
    entier.
    """
    # `nodes` : le périmètre déjà filtré (région, province, site, recherche).
    nodes = await live_service.get_nodes() if nodes is None else nodes
    if site:
        nodes = [node for node in nodes if node.get("site") == site]
    if organisation:
        nodes = [node for node in nodes if node.get("organisation") == organisation]
    if node_type:
        nodes = [node for node in nodes if node.get("node_type") == node_type]
    window_start, window_end = history_service.resolve_window(period, None, None)
    span = window_end - window_start
    if previous:
        # AM-18 : la période de même durée qui précède, sur le MÊME
        # échantillon (le tirage ne dépend que de la période et de la mesure).
        window_start, window_end = window_start - span, window_start
    population = len(nodes)
    # On n'échantillonne que les équipements qu'un outil À COURBES voit : la
    # base NetXMS, Nagios et iTop n'en fournissent pas. Tirer parmi tout le
    # parc rendait des courbes vides sur un périmètre dominé par NetXMS, même
    # quand Zabbix y mesurait des équipements.
    measurable_tools = {
        tool
        for node in nodes
        for tool in (node.get("sources") or {})
    }
    measurable_tools = {tool for tool in measurable_tools if history_service.serves_history(tool)}
    candidates = [
        node for node in nodes
        if measurable_tools.intersection((node.get("sources") or {}).keys())
        # L'utilisation n'existe que là où la capacité installée est connue.
        and (metric_type != "bandwidth_util_pct" or _capacity_bps(node))
    ]
    ranked = sorted(
        candidates,
        key=lambda node: hashlib.sha256(
            f"{period or '24h'}|{metric_type}|{node.get('id', '')}".encode()
        ).digest(),
    )[:sample]

    results = await asyncio.gather(
        *(
            _fetch_metric(node, metric_type, window_start, window_end)
            for node in ranked
        ),
        return_exceptions=True,
    )

    # Moyenne par minute et par équipement, puis entre équipements. Sans
    # cette étape, une source qui publie plus de points pèse davantage dans
    # la moyenne qu'une source moins fréquente.
    buckets: dict[str, dict[str, list[float]]] = {}
    contributing = 0
    node_ranking = []
    source_errors = []
    for node, result in zip(ranked, results, strict=True):
        if isinstance(result, BaseException):
            source_errors.append(
                {"node_id": node["id"], "error": str(result)}
            )
            continue
        for error in result.get("errors", []):
            source_errors.append({"node_id": node["id"], **error})
        if not result.get("points"):
            continue
        contributing += 1
        values = [float(point["value"]) for point in result["points"]]
        node_ranking.append(
            {
                "node_id": node["id"],
                "node_name": node.get("name"),
                "site": node.get("site"),
                # Les seuils dépendent de la classe de liaison (config.METRIC_BANDS).
                "role": node.get("role"),
                "link_class": link_class(node),
                "avg_value": round(sum(values) / len(values), 3),
                # AM-17, KPI-19/22 : le p95 écarte les pics isolés que le
                # maximum retient, sans masquer une dégradation durable.
                "p95_value": round(percentile(values, 95), 3),
                "max_value": round(max(values), 3),
                # KPI-21 : la gigue est l'écart-type de la latence.
                "stddev_value": (
                    round(statistics.pstdev(values), 3) if len(values) > 1 else None
                ),
                "nb_points": len(values),
            }
        )
        for point in result["points"]:
            at = datetime.fromisoformat(point["at"]).astimezone(UTC)
            minute = at.replace(second=0, microsecond=0).isoformat()
            buckets.setdefault(minute, {}).setdefault(node["id"], []).append(
                float(point["value"])
            )

    points = [
        {
            "at": minute,
            "contributing_nodes": len(node_values),
            "value": round(
                sum(sum(values) / len(values) for values in node_values.values())
                / len(node_values),
                3,
            ),
        }
        for minute, node_values in sorted(buckets.items())
    ]

    # Distingue « la mesure n'est pas publiée » de « l'historique se
    # construit » : un graphique vide ne dit pas lequel des deux.
    if not candidates:
        history_status = "not_published"
    elif not points:
        history_status = "source_error" if source_errors else "building"
    else:
        first = datetime.fromisoformat(points[0]["at"])
        covered = (window_end - first).total_seconds() / max(1.0, span.total_seconds())
        history_status = "partial" if covered < 0.5 else "ok"

    return {
        "metric_type": metric_type,
        "previous": previous,
        "history_status": history_status,
        "span_s": int(span.total_seconds()),
        "points": points,
        "sampled_nodes": len(ranked),
        "population_nodes": population,
        # Équipements du périmètre vus par un outil qui fournit des courbes.
        "measurable_nodes": len(candidates),
        "contributing_nodes": contributing,
        "sample_coverage_pct": (
            round(100.0 * len(ranked) / len(candidates), 1) if candidates else 0.0
        ),
        "sampled_contribution_pct": (
            round(100.0 * contributing / len(ranked), 1) if ranked else 0.0
        ),
        "sampling_method": "stable_hash_sample",
        "source_errors": source_errors,
        "node_ranking": node_ranking,
        "start": window_start.isoformat(),
        "end": window_end.isoformat(),
    }
