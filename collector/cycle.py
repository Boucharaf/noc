"""
Un cycle de collecte : interroger tous les outils, fusionner, publier.

TROIS PROPRIÉTÉS QUE CE MODULE DOIT GARANTIR, et qui expliquent sa forme :

1. **Un outil en panne n'en empêche aucun autre.** Chaque outil est
   interrogé dans sa propre tâche, et son échec est capturé au niveau de la
   tâche. Un `gather` sans `return_exceptions` propagerait la première
   exception et perdrait les réponses déjà obtenues des autres outils.

2. **Le cycle est borné dans le temps.** Un outil qui ne répond ni ne coupe
   — le cas le plus pénible — bloquerait la collecte indéfiniment. Au-delà
   de `CYCLE_TIMEOUT_S`, on publie ce qu'on a et on note l'outil en échec.

3. **Un instantané partiel est publié, jamais un instantané vide inventé.**
   Si Zabbix répond et Centreon non, le NOC affiche le parc Zabbix et signale
   Centreon en panne. Si aucune source ni aucun cache valide ne fournit de
   données, l'instantané précédent est conservé au lieu de présenter un parc
   vide comme sain.
"""
from __future__ import annotations

import asyncio
import logging
import time
from dataclasses import replace
from datetime import UTC, datetime, timedelta

from integrations.base import SourceClient, _safe_error
from integrations.models import Alert, Node, ToolHealth, ToolSnapshot

from . import config, downtime, history, identity, retention, tool_health
from .curate import curate
from .merge import MergedNode, attach_alerts, merge_nodes
from .operations import (
    active_maintenance_keys,
    link_operations,
    link_site_contacts,
    source_locations,
)
from .rollup import export_accumulator, observe, rollup_key
from .state import SnapshotStore, build_meta
from .trend import sample as trend_sample

logger = logging.getLogger(__name__)


def _cached_nodes(payload: dict | None) -> tuple[list[Node], str | None]:
    if payload is None:
        return [], None
    if (
        not isinstance(payload, dict)
        or not isinstance(payload.get("records"), list)
        or not isinstance(payload.get("collected_at"), str)
        or not payload["collected_at"]
    ):
        logger.error("Instantané source d'inventaire incomplet, rejeté")
        return [], None
    collected_at = payload.get("collected_at")
    nodes = []
    for record in payload["records"]:
        if not isinstance(record, dict):
            logger.error("Entrée d'inventaire mémorisée invalide, collecte rejetée")
            return [], None
        try:
            record = dict(record)
            record["groups"] = tuple(record.get("groups") or ())
            record["observed_at"] = datetime.fromisoformat(record["observed_at"])
            if record.get("measured_at"):
                record["measured_at"] = datetime.fromisoformat(record["measured_at"])
            record["stale"] = True
            nodes.append(Node(**record))
        except (KeyError, TypeError, ValueError):
            logger.exception("Équipement mémorisé invalide, collecte rejetée")
            return [], None
    return nodes, collected_at


def _cached_alerts(payload: dict | None) -> tuple[list[Alert], str | None]:
    if payload is None:
        return [], None
    if (
        not isinstance(payload, dict)
        or not isinstance(payload.get("records"), list)
        or not isinstance(payload.get("collected_at"), str)
        or not payload["collected_at"]
    ):
        logger.error("Instantané source d'alertes incomplet, rejeté")
        return [], None
    collected_at = payload.get("collected_at")
    alerts = []
    for record in payload["records"]:
        if not isinstance(record, dict):
            logger.error("Entrée d'alerte mémorisée invalide, collecte rejetée")
            return [], None
        try:
            record = dict(record)
            record["since"] = datetime.fromisoformat(record["since"])
            if record.get("acknowledged_at"):
                record["acknowledged_at"] = datetime.fromisoformat(
                    record["acknowledged_at"]
                )
            record["last_observed_at"] = datetime.fromisoformat(
                record["last_observed_at"]
            )
            record["stale"] = True
            alerts.append(Alert(**record))
        except (KeyError, TypeError, ValueError):
            logger.exception("Alerte mémorisée invalide, collecte rejetée")
            return [], None
    return alerts, collected_at


async def _fallback_source_data(store, name: str, collection: str):
    payload = await store.read_source_data(name, collection)
    if collection == "nodes":
        return _cached_nodes(payload)
    return _cached_alerts(payload)


def _observe_rollup(
    merged: list[MergedNode],
    alerts: list[Alert],
    at: datetime,
    maintenance_node_keys: set[str],
    maintenance_sites: set[str],
) -> None:
    """Ventile l'observation du cycle par site, pour le bilan journalier.

    Une entrée « tous sites confondus » (site None) est tenue en plus des
    entrées par site : sans elle, le total du parc ne serait pas la somme des
    sites, puisque les équipements sans localité connue en sont absents.
    """
    day = at.date()
    observe(
        day, None, merged, alerts, maintenance_node_keys, maintenance_sites
    )

    by_site: dict[str, list[MergedNode]] = {}
    # Index (outil, référence) -> site, construit une seule fois : rechercher
    # le site de chaque alerte en reparcourant le parc coûterait le produit
    # des deux, soit plusieurs millions de comparaisons sur un parc chargé.
    site_of_source: dict[str, str] = {}
    for node in merged:
        if not node.site:
            continue
        by_site.setdefault(node.site, []).append(node)
        for tool, ref in node.sources.items():
            site_of_source[f"{tool}:{ref}"] = node.site

    # Les alertes suivent l'équipement auquel la fusion les a rattachées.
    # Celles restées orphelines ne comptent que dans le total : leur
    # attribuer un site au hasard fausserait les statistiques par localité.
    alerts_by_site: dict[str, list[Alert]] = {}
    for alert in alerts:
        site = site_of_source.get(f"{alert.tool}:{alert.node_ref}")
        if site:
            alerts_by_site.setdefault(site, []).append(alert)

    for site, nodes in by_site.items():
        observe(
            day,
            site,
            nodes,
            alerts_by_site.get(site, []),
            maintenance_node_keys,
            maintenance_sites,
        )

    # Mêmes comptes par région et par province : sans eux, les tendances
    # d'un tableau de bord filtré sur une région resteraient celles du pays.
    for level in ("region", "province"):
        members: dict[str, list[MergedNode]] = {}
        place_of_source: dict[str, str] = {}
        for node in merged:
            name = getattr(node, level)
            if not name:
                continue
            members.setdefault(name, []).append(node)
            for tool, ref in node.sources.items():
                place_of_source[f"{tool}:{ref}"] = name
        alerts_by_place: dict[str, list[Alert]] = {}
        for alert in alerts:
            name = place_of_source.get(f"{alert.tool}:{alert.node_ref}")
            if name:
                alerts_by_place.setdefault(name, []).append(alert)
        for name, nodes in members.items():
            observe(
                day,
                rollup_key(level, name),
                nodes,
                alerts_by_place.get(name, []),
                maintenance_node_keys,
                maintenance_sites,
            )


async def _cached_records(store, name: str, collection: str) -> list[dict]:
    """Dernière collecte réussie de maintenances / ordres de travail."""
    payload = await store.read_source_data(name, collection)
    if isinstance(payload, dict) and isinstance(payload.get("records"), list):
        return [record for record in payload["records"] if isinstance(record, dict)]
    return []


async def _record_tool_health(healths: dict, source_status: dict, at: datetime) -> None:
    """Jamais bloquant : un échec ne coûte que cet historique."""
    if not config.HISTORY_ENABLED:
        return
    try:
        await asyncio.wait_for(
            tool_health.record(healths, source_status, at), timeout=config.HISTORY_TIMEOUT_S
        )
    except Exception:  # noqa: BLE001
        logger.exception("Santé des outils non historisée")


async def _frozen_since(name: str, client) -> datetime | None:
    """Date de la dernière donnée si la source est arrêtée, sinon None.

    Une date illisible ne fige rien : mieux vaut l'ancien comportement qu'une
    source vivante déclarée arrêtée.
    """
    read = getattr(client, "data_horizon", None)
    if config.SOURCE_FROZEN_HOURS <= 0 or read is None:
        return None
    try:
        horizon = await read()
    except Exception as exc:  # noqa: BLE001
        logger.warning("%s : date de la dernière donnée illisible — %s", name, exc)
        return None
    if horizon is None:
        return None
    limit = timedelta(hours=config.SOURCE_FROZEN_HOURS)
    if datetime.now(UTC) - horizon <= limit:
        return None
    logger.debug("%s : source arrêtée au %s", name, horizon.isoformat())
    return horizon


OPERATIONS_LABEL = {
    "maintenance": "maintenances non lues",
    "work_orders": "interventions non lues",
    "site_contacts": "contacts des sites non lus",
}


async def poll_tool(name: str, client) -> ToolSnapshot:
    """Interroge un outil. Ne lève jamais.

    L'inventaire et les alertes sont demandés EN PARALLÈLE : ce sont deux
    appels indépendants, les enchaîner doublerait la durée du cycle pour rien.
    """
    health = await client.check()
    if not health.reachable:
        logger.warning("%s injoignable : %s", name, health.error)
        return ToolSnapshot(
            health=health,
            nodes_complete=False,
            alerts_complete=False,
        )

    warnings = getattr(client, "collection_warnings", None)
    if warnings is not None:
        warnings.clear()
    nodes_task = asyncio.create_task(client.fetch_nodes())
    alerts_task = asyncio.create_task(client.fetch_alerts())
    # Dernières valeurs du parc (latence, débits, CPU…) : seulement pour les
    # outils qui savent les rendre en un appel groupé.
    latest_task = (
        asyncio.create_task(client.fetch_fleet_latest())
        if type(client).fetch_fleet_latest is not SourceClient.fetch_fleet_latest
        else None
    )
    operations_tasks = {
        label: asyncio.create_task(getattr(client, method)())
        for label, method in (
            ("maintenance", "fetch_maintenance"),
            ("work_orders", "fetch_work_orders"),
            ("site_contacts", "fetch_site_contacts"),
        )
        # getattr avec défaut : un connecteur qui n'hérite pas de SourceClient
        # (doublure de test, outil ancien) n'a pas forcément chaque méthode.
        if getattr(type(client), method, None) not in (None, getattr(SourceClient, method))
    }
    results = await asyncio.gather(nodes_task, alerts_task, return_exceptions=True)
    notes: list[str] = []
    latest_read = latest_task is not None
    operations: dict[str, tuple | None] = {
        "maintenance": None, "work_orders": None, "site_contacts": None,
    }
    for label, task in operations_tasks.items():
        try:
            operations[label] = tuple(await task)
        except Exception as exc:  # noqa: BLE001 — l'inventaire et les alertes
            # ne dépendent pas des maintenances : leur échec reste local.
            logger.warning("%s : %s indisponibles — %s", name, label, _safe_error(exc))
            notes.append(f"{OPERATIONS_LABEL[label]} : {_safe_error(exc)}")
    latest: dict = {}
    if latest_task is not None:
        try:
            latest = await latest_task
        except Exception as exc:  # noqa: BLE001 — mesures d'appoint : leur
            # échec ne doit marquer ni l'inventaire ni les alertes en défaut.
            logger.warning("%s : dernières valeurs indisponibles — %s", name, _safe_error(exc))
            notes.append(f"mesures non lues : {_safe_error(exc)}")
            latest_read = False

    nodes: list[Node] = []
    alerts: list[Alert] = []
    nodes_complete = True
    alerts_complete = True
    errors: list[str] = []

    for label, result in zip(("inventaire", "alertes"), results, strict=True):
        if isinstance(result, BaseException):
            message = _safe_error(result)
            logger.warning("%s : échec de la collecte des %s — %s", name, label, message)
            errors.append(f"{label} : {message}")
            if label == "inventaire":
                nodes_complete = False
            else:
                alerts_complete = False
        elif label == "inventaire":
            # Les références peuvent aussi décrire des objets désactivés ou
            # retirés; ils ne font pas partie du parc supervisé courant.
            nodes = [node for node in result if node.enabled]
        else:
            alerts = list(result)

    warnings = getattr(client, "collection_warnings", ())
    if warnings and nodes_complete and not nodes:
        # Réponse vide ET anormale (droits retirés, inventaire non servi) : ce
        # n'est pas un parc de zéro équipement. La dernière collecte est
        # conservée, marquée périmée : l'état devient inconnu, rien ne disparaît.
        nodes_complete = False
    errors.extend(f"collecte partielle : {warning}" for warning in warnings)
    if errors:
        # L'outil a répondu au contrôle de santé mais pas à la donnée : c'est
        # une panne PARTIELLE, et elle doit se lire comme telle sur l'écran
        # Interopérabilité. La marquer « joignable » sans plus serait faux.
        health = ToolHealth(
            tool=name,
            reachable=False,
            latency_ms=health.latency_ms,
            version=health.version,
            error="; ".join(errors),
            partial=nodes_complete or alerts_complete,
        )

    data_until = await _frozen_since(name, client)
    if data_until is not None:
        nodes = [replace(node, stale=True, frozen=True, observed_at=data_until) for node in nodes]
        alerts = [
            replace(alert, stale=True, frozen=True, last_observed_at=data_until) for alert in alerts
        ]
        # Des mesures d'une source arrêtée ne sont pas des mesures actuelles.
        latest = {}

    health = replace(
        health,
        notes=tuple(notes),
        nodes=len(nodes) if nodes_complete else None,
        alerts=len(alerts) if alerts_complete else None,
        metrics=sum(len(values) for values in latest.values()) if latest_read else None,
    )
    logger.info("%s : %d équipement(s), %d alerte(s) active(s)", name, len(nodes), len(alerts))
    return ToolSnapshot(
        health=health,
        nodes=tuple(nodes),
        alerts=tuple(alerts),
        nodes_complete=nodes_complete,
        alerts_complete=alerts_complete,
        latest=latest,
        maintenance=operations["maintenance"],
        work_orders=operations["work_orders"],
        site_contacts=operations["site_contacts"],
        data_until=data_until,
    )


# Dernière lecture des outils lents (config.SLOW_TOOLS), réussie ou non : un
# outil qui refuse l'accès n'est pas réessayé à chaque minute.
_slow_reads: dict[str, tuple[datetime, ToolSnapshot]] = {}


async def _poll(name: str, client, now: datetime) -> ToolSnapshot:
    """Interroge l'outil, sauf s'il est lent et lu récemment."""
    if name not in config.SLOW_TOOLS:
        return await poll_tool(name, client)
    previous = _slow_reads.get(name)
    # Cinq secondes de marge : les cycles ne tombent pas à la seconde près.
    if previous and (now - previous[0]).total_seconds() < config.SLOW_INTERVAL_S - 5:
        return previous[1]
    _slow_reads.pop(name, None)
    snapshot = await poll_tool(name, client)
    if config.SLOW_INTERVAL_S > config.COLLECT_INTERVAL_S:
        _slow_reads[name] = (now, snapshot)
    return snapshot


async def run_cycle(
    clients: dict,
    store: SnapshotStore,
    timeout_s: float,
) -> dict:
    """Exécute un cycle et publie seulement s'il existe une source valide."""
    started_at = datetime.now(UTC)
    started = time.perf_counter()

    tasks = {
        name: asyncio.create_task(_poll(name, client, started_at), name=f"collecte-{name}")
        for name, client in clients.items()
    }

    _done, pending = await asyncio.wait(tasks.values(), timeout=timeout_s)

    # Les tâches encore en cours sont annulées : le cycle suivant repartira
    # proprement. Les laisser vivre ferait s'empiler les requêtes vers un
    # outil déjà en difficulté — exactement ce qu'il ne faut pas faire.
    for task in pending:
        task.cancel()
    if pending:
        await asyncio.gather(*pending, return_exceptions=True)

    all_nodes: list[Node] = []
    all_alerts: list[Alert] = []
    tools_ok: list[str] = []
    tools_failed: list[str] = []
    source_data_status: dict[str, dict[str, dict[str, object]]] = {}
    # Dernières valeurs, clé « outil:ref » — la même que Node.key().
    latest_values: dict[str, dict[str, float]] = {}
    healths: dict[str, ToolHealth] = {}
    maintenance_records: list[dict] = []
    work_order_records: list[dict] = []
    site_contact_records: list[dict] = []

    async def collect_stream(
        name: str,
        collection: str,
        fresh: bool,
        records: tuple | list,
        destination: list,
    ) -> dict[str, object]:
        if fresh:
            values = list(records)
            # Outil lent repris : l'heure reste celle de sa vraie lecture.
            read_at = _slow_reads[name][0] if name in _slow_reads else started_at
            await store.write_source_data(name, collection, values, read_at)
            destination.extend(values)
            return {"stale": False, "collected_at": read_at.isoformat()}

        values, collected_at = await _fallback_source_data(store, name, collection)
        destination.extend(values)
        if collected_at:
            logger.warning(
                "%s : conservation des %d éléments %s du dernier succès (%s)",
                name,
                len(values),
                collection,
                collected_at,
            )
        return {
            "stale": bool(collected_at),
            "collected_at": collected_at,
            "available": bool(collected_at),
        }

    for name, task in tasks.items():
        if task in pending:
            health = ToolHealth(
                tool=name,
                reachable=False,
                error=f"délai de cycle dépassé ({timeout_s:.0f} s)",
            )
            healths[name] = health
            await store.write_tool_health(health)
            source_data_status[name] = {
                "nodes": await collect_stream(name, "nodes", False, (), all_nodes),
                "alerts": await collect_stream(name, "alerts", False, (), all_alerts),
            }
            tools_failed.append(name)
            logger.error("%s : délai de cycle dépassé, tâche annulée", name)
            continue

        try:
            snapshot: ToolSnapshot = task.result()
        except Exception:  # noqa: BLE001 — poll_tool ne devrait jamais lever,
            # mais un cycle de collecte ne peut pas dépendre de ce « devrait ».
            logger.exception("%s : exception inattendue pendant la collecte", name)
            health = ToolHealth(tool=name, reachable=False, error="exception interne")
            healths[name] = health
            await store.write_tool_health(health)
            source_data_status[name] = {
                "nodes": await collect_stream(name, "nodes", False, (), all_nodes),
                "alerts": await collect_stream(name, "alerts", False, (), all_alerts),
            }
            tools_failed.append(name)
            continue

        healths[name] = snapshot.health
        await store.write_tool_health(snapshot.health)
        source_data_status[name] = {
            "nodes": await collect_stream(
                name, "nodes", snapshot.nodes_complete, snapshot.nodes, all_nodes
            ),
            "alerts": await collect_stream(
                name, "alerts", snapshot.alerts_complete, snapshot.alerts, all_alerts
            ),
        }
        if snapshot.data_until is not None:
            for stream in source_data_status[name].values():
                stream["data_until"] = snapshot.data_until.isoformat()
        (tools_ok if snapshot.health.reachable else tools_failed).append(name)
        for ref, values in snapshot.latest.items():
            latest_values[f"{name}:{ref}"] = values
        for collection, records, destination in (
            ("maintenance", snapshot.maintenance, maintenance_records),
            ("work_orders", snapshot.work_orders, work_order_records),
            ("site_contacts", snapshot.site_contacts, site_contact_records),
        ):
            if records is not None:
                await store.write_source_data(name, collection, list(records), started_at)
                destination.extend(records)
            else:
                destination.extend(await _cached_records(store, name, collection))

    for name, health in healths.items():
        fields: dict = {}
        stream = source_data_status[name]["nodes"]
        if stream.get("collected_at") and not stream.get("stale"):
            fields["last_success_at"] = stream["collected_at"]
        problem = health.error or "; ".join(health.notes)
        if problem:
            fields["last_error"] = problem[:500]
            fields["last_error_at"] = health.checked_at
        if fields:
            try:
                await store.write_tool_log(name, **fields)
            except Exception:  # noqa: BLE001 — jamais bloquant
                logger.exception("%s : journal de l'outil non écrit", name)

    has_source_snapshot = any(
        stream.get("collected_at")
        for streams in source_data_status.values()
        for stream in streams.values()
    )
    if not has_source_snapshot:
        logger.error(
            "Aucune source ni collecte mémorisée disponible : instantané précédent conservé"
        )
        await _record_tool_health(healths, source_data_status, started_at)
        return {
            "snapshot_published": False,
            "tools_ok": tools_ok,
            "tools_failed": tools_failed,
            "source_data": source_data_status,
        }

    # Lieux iTop relevés avant fusion et nettoyage (contacts des sites).
    locations = source_locations(all_nodes)
    merged, report = merge_nodes(all_nodes)
    merged, cleanup = curate(merged)
    # Avant tout rattachement (alertes, maintenances, historique) : tous
    # doivent porter l'identifiant stable de l'équipement.
    identified = True
    if config.HISTORY_ENABLED:
        identified = await identity.apply(merged, report, source_data_status, started_at)
    # Un seul état « inconnu » pour l'exploitant : qu'un outil ne remonte plus
    # rien (muet) ou qu'aucun état ne soit mesuré, on ne sait pas si
    # l'équipement fonctionne — et il compte de la même façon (non disponible).
    for node in merged:
        if node.state == "silent":
            node.state = "unknown"
    merged, orphans = attach_alerts(merged, all_alerts)
    technical_alerts = [alert for alert in all_alerts if alert.kind == "technical"]
    # Alertes confirmées par une source vivante : les seules comptées. Celles
    # d'une source arrêtée restent listées comme non corrigées.
    active_alerts = [alert for alert in technical_alerts if not alert.frozen]
    itsm_tickets = [alert for alert in all_alerts if alert.kind == "itsm_ticket"]

    link_operations(merged, maintenance_records, work_order_records)
    link_site_contacts(merged, locations, site_contact_records)
    # Maintenance en cours : celle que déclarent iTop (changements) et Zabbix,
    # plus les équipements que leur outil dit en maintenance (Nagios
    # downtime, hôte Zabbix en maintenance) — `state` le porte déjà.
    maintenance = (
        active_maintenance_keys(maintenance_records, started_at)
        | {node.id for node in merged if node.state == "maintenance"},
        set(),
    )

    meta = build_meta(
        started_at=started_at,
        duration_s=time.perf_counter() - started,
        nodes=len(merged),
        alerts=len(active_alerts),
        tools_ok=tools_ok,
        tools_failed=tools_failed,
    )
    meta["itsm_tickets"] = len(itsm_tickets)
    meta["cleanup"] = cleanup
    meta["source_data"] = source_data_status
    meta["merge"] = {
        "raw": report.total_raw,
        "merged": report.total_merged,
        "matched_by_ip": report.matched_by_ip,
        "matched_by_name": report.matched_by_name,
        "matched_by_verified_identity": report.matched_by_verified_identity,
        "ambiguous_total": report.ambiguous_total,
        "ambiguities": report.ambiguities,
        "state_conflicts": report.state_conflicts,
        "single_source": report.single_source[:50],
    }
    meta["orphan_alerts"] = len(orphans)
    # Échantillon nommé : sans lui, l'écran Interopérabilité dirait combien
    # d'alertes ne trouvent pas leur équipement, sans dire lesquelles.
    meta["orphan_samples"] = [
        {
            "key": alert.key(),
            "tool": alert.tool,
            "kind": alert.kind,
            "severity": alert.severity,
            "message": alert.message,
            "node_ref": alert.node_ref,
            "node_name": alert.node_name,
        }
        for alert in sorted(orphans, key=lambda a: (a.tool, a.ref))[:50]
    ]

    # AVANT l'instantané : le backend recale ses caches sur la version de
    # l'instantané (clé meta) et relirait sinon les valeurs du cycle précédent.
    await store.write_latest(latest_values)
    await store.write_operations(maintenance_records, work_order_records, site_contact_records)
    await store.write_snapshot(merged, all_alerts, meta)
    try:
        await store.append_trend(
            trend_sample(
                merged, [a for a in all_alerts if not a.frozen], maintenance[0], started_at
            )
        )
    except Exception:  # noqa: BLE001 — les mini-courbes ne valent pas un cycle perdu
        logger.exception("Historique court non enregistré")

    # Journal historique (périodes d'état, vie des alertes) : après la
    # publication, borné dans le temps, et jamais bloquant — une base du NOC
    # lente ou indisponible retarde l'historique, pas le tableau de bord. Le
    # cycle suivant reprend là où celui-ci s'est arrêté.
    # Identifiants non vérifiés (base indisponible au démarrage) : rien n'est
    # écrit à ce cycle, plutôt que sous un identifiant qui ne serait pas le bon.
    if config.HISTORY_ENABLED and not identified:
        logger.warning("Identité des équipements non vérifiée : historique non écrit")
    elif config.HISTORY_ENABLED:
        try:
            await asyncio.wait_for(
                history.record(merged, all_alerts, maintenance[0], source_data_status, started_at),
                timeout=config.HISTORY_TIMEOUT_S,
            )
        except Exception:  # noqa: BLE001
            logger.exception("Journal historique non mis à jour pour ce cycle")
        # Pannes enregistrées par NetXMS (downtime_log), source maître de la
        # disponibilité des équipements NetXMS. Même garde : un échec ne
        # coûte que la fraîcheur de ce journal, le NOC revient alors à ses
        # propres observations (collector/downtime.py).
        if downtime.enabled_sources():
            try:
                await asyncio.wait_for(
                    downtime.sync(merged, started_at), timeout=config.HISTORY_TIMEOUT_S
                )
            except Exception:  # noqa: BLE001
                logger.exception("Pannes des outils non synchronisées")

    await _record_tool_health(healths, source_data_status, started_at)
    try:
        await asyncio.wait_for(retention.run(started_at), timeout=config.HISTORY_TIMEOUT_S)
    except Exception:  # noqa: BLE001
        logger.exception("Conservation : purge non faite")

    # Alimente les compteurs du bilan journalier (collector/rollup.py). Fait
    # ici, dans le cycle, et non par une requête séparée : l'agrégat doit
    # porter sur ce qui a RÉELLEMENT été observé, cycle par cycle, y compris
    # les cycles où un outil manquait à l'appel.
    if config.ROLLUP_ENABLED:
        _observe_rollup(
            [node for node in merged if node.observed], active_alerts, started_at, *maintenance
        )
        try:
            await store.save_rollup(export_accumulator())
        except Exception:  # noqa: BLE001 — sauvegarde manquée : reprise au cycle suivant
            logger.exception("Compteurs du bilan journalier non sauvegardés")

    # La diffusion se fait APRÈS l'écriture de l'instantané : un navigateur
    # réveillé par une nouvelle alerte va immédiatement relire le parc, et il
    # doit y trouver l'équipement concerné.
    new_alerts = await store.diff_new_alerts(technical_alerts)
    # Vues, mais jamais diffusées : rien ne dit qu'elles soient actuelles.
    new_alerts = [alert for alert in new_alerts if not alert.frozen]
    if new_alerts:
        logger.info("%d nouvelle(s) alerte(s) diffusée(s)", len(new_alerts))
        await store.publish_new_alerts(new_alerts)

    logger.info(
        "Cycle terminé en %.1f s — %d équipement(s) après fusion (%d bruts), "
        "%d alerte(s), outils en échec : %s",
        meta["duration_s"],
        report.total_merged,
        report.total_raw,
        len(technical_alerts),
        ", ".join(tools_failed) or "aucun",
    )
    return meta
