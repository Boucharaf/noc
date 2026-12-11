"""
Référentiel des KPI du NOC (feuille « KPI NOC référence »).

Chaque KPI a ICI sa fiche (définition, formule, unité, source, fréquence,
écran cible, seuils proposés) et son calcul. Un KPI qui ne peut pas être
calculé n'a jamais de valeur inventée : il est rendu « indisponible », avec
la donnée manquante, la source concernée et les prérequis.

Les seuils sont des PROPOSITIONS du référentiel, à valider par les
responsables techniques et métier.
"""
from __future__ import annotations

import asyncio
import logging
import math
from datetime import UTC, datetime, timedelta

from integrations import formulas
from sqlalchemy.orm import Session

from app.services import (
    availability_service,
    geo_service,
    incident_service,
    interop_service,
    kpi_service,
    live_service,
    metrics_service,
)

logger = logging.getLogger(__name__)

SUPERVISION = "Zabbix, Centreon, NetXMS, Nagios, Nokia NSP"
JOURNAL = "journal historique du NOC (périodes d'état, pannes des outils)"
TO_VALIDATE = "proposition du référentiel, à valider"


def _kpi(id, group, name, definition, formula, unit, thresholds, source, frequency, screen,
         prerequisites=None):
    return {
        "id": id, "group": group, "name": name, "definition": definition,
        "formula": formula, "unit": unit, "thresholds": thresholds,
        "thresholds_status": TO_VALIDATE, "source": source, "frequency": frequency,
        "screen": screen, "prerequisites": prerequisites,
    }


CATALOG = [
    _kpi("KPI-01", "Disponibilité et parc", "Disponibilité",
         "Part du temps où les équipements supervisés répondent.",
         "temps UP (normal ou perturbé) ÷ temps mesuré × 100, pondéré par équipement",
         "%", "vert ≥ 99,9 ; orange 99–99,9 ; rouge < 99 (cœur) — accès : 99 / 97",
         JOURNAL, "à la demande, sur la période choisie", "Accueil, Performance, SLA"),
    _kpi("KPI-02", "Disponibilité et parc", "Parc en service (instantané)",
         "Part des équipements supervisés actuellement NORMAL.",
         "NORMAL ÷ supervisés × 100", "%", "vert ≥ 98 ; orange 90–98 ; rouge < 90",
         "état courant des outils de supervision", "chaque cycle de collecte", "Accueil"),
    _kpi("KPI-03", "Disponibilité et parc", "Équipements hors service",
         "Équipements dont un outil confirme la panne sur une mesure récente.",
         "compte(état = hors service)", "nb", "rouge ≥ 1 (cœur) ; orange ≥ 3 (accès)",
         SUPERVISION, "chaque cycle de collecte", "Accueil, Équipements, Carte"),
    _kpi("KPI-04", "Détection et résolution", "MTTD",
         "Délai moyen entre la panne réelle et sa détection.",
         "moyenne(détection − début réel de la panne)", "min", "< 5 min",
         "alertes des outils", "jour", "SLA",
         "Une heure de DÉBUT RÉEL de panne indépendante de la détection : horodatage "
         "des journaux d'équipement (syslog, traps SNMP datés par l'équipement) ou "
         "sondes actives à intervalle court, collectés par le NOC."),
    _kpi("KPI-05", "Détection et résolution", "MTTA",
         "Délai moyen de prise en compte d'une alerte (acquittement).",
         "moyenne(acquittement − détection)", "min", "critique < 15 ; majeure < 60",
         "journal des alertes (outils) ; prise en charge des tickets : iTop",
         "jour", "SLA, Alertes"),
    _kpi("KPI-06", "Détection et résolution", "MTTR",
         "Délai moyen de résolution des incidents.",
         "moyenne(résolution − ouverture)", "h",
         "critique < 4 ; majeure < 8 ; mineure < 24 (selon le SLA)", "iTop", "jour", "SLA"),
    _kpi("KPI-07", "Détection et résolution", "MTBF",
         "Durée moyenne entre deux pannes.",
         "temps UP total ÷ nombre de pannes (épisodes)", "h",
         "suivre la tendance par type d'équipement", JOURNAL, "semaine", "Performance, SLA"),
    _kpi("KPI-08", "Détection et résolution", "Respect des SLA",
         "Part des incidents évalués tenus dans leur délai.",
         "incidents dans les délais ÷ incidents évalués × 100", "%", "cible ≥ 95",
         "iTop", "jour", "SLA, Accueil"),
    _kpi("KPI-09", "Incidents", "Incidents ouverts par priorité",
         "Stock d'incidents iTop ouverts, par gravité.",
         "compte(ticket ouvert) par priorité", "nb", "selon la capacité de l'équipe",
         "iTop", "chaque lecture d'iTop", "Incidents"),
    _kpi("KPI-10", "Incidents", "Ancienneté du backlog",
         "Tickets et alertes ouverts par tranche d'âge.",
         "tranches < 4 h, 4–24 h, 1–7 j, 7–30 j, > 30 j", "nb", "rouge si > 30 j ≥ 1",
         "iTop et outils de supervision", "temps réel", "Incidents, Alertes"),
    _kpi("KPI-11", "Alertes", "Taux d'acquittement",
         "Part des alertes critiques acquittées en moins de 15 minutes.",
         "alertes critiques acquittées ≤ 15 min ÷ alertes critiques ouvertes × 100",
         "%", "≥ 95", "journal des alertes (outils)", "jour", "Alertes"),
    _kpi("KPI-12", "Alertes", "Ratio alerte / incident",
         "Part des alertes qui deviennent un incident.",
         "incidents créés ÷ alertes ouvertes × 100", "%",
         "suivre : un ratio très bas indique du bruit", "journal des alertes et iTop",
         "semaine", "Alertes"),
    _kpi("KPI-13", "Alertes", "Bruit d'alerte",
         "Alertes par équipement et par jour, hors équipements instables.",
         "alertes ouvertes ÷ (équipements supervisés × jours)", "nb",
         "orange > 2 ; rouge > 5", "journal des alertes", "jour", "Alertes"),
    _kpi("KPI-14", "Alertes", "Flapping",
         "Équipements changeant d'état au moins 5 fois en une heure.",
         "compte(équipements ≥ 5 changements / 1 h)", "nb", "rouge ≥ 1", JOURNAL,
         "15 min", "Alertes"),
    _kpi("KPI-15", "Qualité de la supervision", "Couverture de supervision",
         "Équipements de la CMDB réellement supervisés.",
         "supervisés ÷ équipements CMDB × 100", "%", "≥ 95",
         "CMDB iTop et outils de supervision", "jour", "Accueil, Collecte ETL",
         "La CMDB iTop collectée : sans elle, le parc attendu est inconnu."),
    _kpi("KPI-16", "Qualité de la supervision", "Rattachement ticket → CI",
         "Tickets ouverts liés à un équipement identifié.",
         "tickets avec CI ÷ tickets ouverts × 100", "%", "≥ 95", "iTop", "jour", "Incidents"),
    _kpi("KPI-17", "Qualité de la supervision", "Fraîcheur de collecte",
         "Âge de la dernière collecte du NOC.",
         "maintenant − dernière collecte", "min",
         "orange > 2 intervalles ; rouge > 5 intervalles", "collecteur du NOC", "1 min",
         "Accueil, Équipements"),
    _kpi("KPI-18", "Qualité de la supervision", "Sources de collecte actives",
         "Sources opérationnelles parmi les sources configurées.",
         "sources opérationnelles ÷ sources configurées", "nb",
         "6/6 ; orange 5/6 ; rouge ≤ 4/6", "collecteur du NOC", "1 min", "Accueil, Collecte ETL"),
    _kpi("KPI-19", "Performance réseau", "Latence (p95)",
         "Temps aller-retour vers les équipements : 95 % des mesures en dessous.",
         "percentile 95 des dernières mesures ICMP du périmètre", "ms",
         "vert < 50 ; orange 50–150 ; rouge > 150 (radio/PTP à adapter)",
         "Zabbix, Centreon (dernières valeurs)", "chaque cycle de collecte", "Performance"),
    _kpi("KPI-20", "Performance réseau", "Perte de paquets",
         "Paquets perdus vers les équipements.",
         "moyenne des pertes mesurées (paquets perdus ÷ envoyés × 100)", "%",
         "vert < 0,5 ; orange 0,5–2 ; rouge > 2", "Zabbix, Centreon", "chaque cycle de collecte",
         "Performance"),
    _kpi("KPI-21", "Performance réseau", "Gigue",
         "Variation de la latence dans le temps.",
         "écart absolu entre deux mesures de latence successives (RFC 3550), "
         "moyenne par équipement puis sur l'échantillon", "ms",
         "< 30 (voix, visio)", "Zabbix, Centreon (historique de latence)",
         "à la demande, sur la période choisie", "Performance"),
    _kpi("KPI-22", "Performance réseau", "Utilisation de bande passante (p95)",
         "Charge des liens rapportée à leur capacité.",
         "p95(débit) ÷ capacité × 100", "%", "orange > 70 ; rouge > 85",
         "débits : Zabbix, Centreon ; capacité : NetXMS (interfaces)",
         "à la demande, sur la période choisie", "Performance",
         "Débit et capacité du MÊME équipement : un équipement mesuré en débit par "
         "Zabbix ou Centreon et dont NetXMS publie la vitesse des interfaces."),
    _kpi("KPI-23", "Performance réseau", "Erreurs d'interface",
         "Erreurs et rejets rapportés aux paquets transmis.",
         "erreurs ÷ paquets × 100", "%", "< 0,1", "SNMP (interfaces)", "5 min", "Performance",
         "Les compteurs de PAQUETS des interfaces (ifInUcastPkts / ifOutUcastPkts, ou "
         "items Zabbix net.if.in[*,packets]) collectés avec les erreurs : le NOC ne "
         "reçoit aujourd'hui que des nombres d'erreurs, sans dénominateur."),
    _kpi("KPI-24", "Performance réseau", "Ressources des équipements",
         "CPU, mémoire et disque des équipements mesurés.",
         "moyenne et p95 des dernières valeurs", "%", "orange > 80 ; rouge > 90",
         "Zabbix, Centreon (agent ou SNMP)", "chaque cycle de collecte", "Performance"),
    _kpi("KPI-25", "Environnement et synthèse", "Énergie et environnement des shelters",
         "Secteur, autonomie batterie et température des shelters.",
         "tension, autonomie batterie, température", "V / h / °C",
         "autonomie < 2 h orange ; température > 35 °C orange",
         "capteurs ou SNMP des équipements d'énergie", "5 min", "Territoire (fiche site)",
         "Une source branchée au NOC qui publie ces mesures (onduleurs, redresseurs, "
         "sondes de température en SNMP dans Zabbix, ou outil dédié) et le "
         "rattachement de chaque capteur à son site."),
    _kpi("KPI-26", "Environnement et synthèse", "Score Santé réseau",
         "Indice composite 0–100.",
         "0,4 disponibilité + 0,2 incidents + 0,2 alertes critiques + 0,2 couverture",
         "/100", "vert ≥ 90 ; orange 75–90 ; rouge < 75 (pondérations à valider)",
         "calcul du NOC", "5 min", "Accueil"),
    _kpi("KPI-27", "Environnement et synthèse", "Équipements non supervisés",
         "Équipements sans mesure récente, comptés à part et exclus des taux.",
         "compte(équipements sans mesure depuis plus de 2 intervalles)", "nb",
         "rouge si > 5 % du parc", "outils de supervision et CMDB", "1 min",
         "Accueil, Équipements"),
    _kpi("KPI-28", "Environnement et synthèse", "Incidents critiques sans agent",
         "Incidents critiques que personne ne traite.",
         "compte(incident critique, non affecté)", "nb", "rouge ≥ 1", "iTop", "temps réel",
         "Accueil (points d'attention)"),
    _kpi("KPI-29", "Environnement et synthèse", "Nombre de pannes (épisodes)",
         "Épisodes continus d'indisponibilité confirmée ; les coupures rapprochées "
         "comptent pour une panne.",
         "compte(épisodes) par période", "nb", "suivre la tendance", JOURNAL, "jour", "SLA"),
]
BY_ID = {item["id"]: item for item in CATALOG}


class Unavailable(Exception):
    def __init__(self, missing: str, source: str):
        super().__init__(missing)
        self.missing, self.source = missing, source


def _need(value, missing: str, source: str):
    if value is None:
        raise Unavailable(missing, source)
    return value


class _Context:
    """Lectures partagées entre KPI, faites une fois et seulement si utiles."""

    def __init__(self, db: Session, scope: dict, hours: int):
        self.db, self.scope, self.hours = db, scope, hours
        self.end = datetime.now(UTC)
        self.start = self.end - timedelta(hours=hours)
        self._memo: dict[str, asyncio.Future] = {}

    async def once(self, key: str, make):
        if key not in self._memo:
            self._memo[key] = asyncio.ensure_future(make())
        return await self._memo[key]

    async def nodes(self):
        return await self.once("nodes", lambda: geo_service.scoped(self.db, **self.scope))

    async def node_ids(self):
        nodes, _a, _i = await self.nodes()
        return {n["id"] for n in nodes} if geo_service.is_scoped(**self.scope) else None

    async def summary(self):
        # KPI-05 : le MTTA suit la période évaluée, comme les autres KPI.
        mtta_days = max(1, min(365, round(self.hours / 24)))
        return await self.once(
            "summary", lambda: kpi_service.live_summary(self.db, **self.scope, mtta_days=mtta_days)
        )

    async def network(self):
        async def read():
            nodes, alerts, incidents = await self.nodes()
            return await metrics_service.network_snapshot(self.db, nodes, alerts + incidents)
        return await self.once("network", read)

    async def ranking(self):
        async def read():
            return availability_service.ranking(
                self.db, "node", 1, 1, start=self.start, node_ids=await self.node_ids(),
                **{k: self.scope.get(k) for k in ("region", "province", "site")},
            )
        return await self.once("ranking", read)

    async def incidents(self):
        return await self.once("incidents", lambda: incident_service.list_incidents(
            self.db, limit=1, **self.scope))

    async def sla(self):
        return await self.once("sla", lambda: incident_service.sla_by_group(
            self.db, "region", start_at=self.start, end_at=self.end, **_place(self.scope)))

    async def ticket_kpis(self):
        return await self.once("tickets", lambda: incident_service.incident_kpis(
            self.db, start_at=self.start, end_at=self.end, **_place(self.scope)))

    async def latest_values(self, metric: str) -> list[float]:
        nodes, _a, _i = await self.nodes()
        latest = await live_service.get_latest()
        values = []
        for node in nodes:
            for tool, ref in (node.get("sources") or {}).items():
                value = (latest.get(f"{tool}:{ref}") or {}).get(metric)
                if value is not None and math.isfinite(value):
                    values.append(value)
                    break
        return values

    async def series(self, metric: str):
        async def read():
            nodes, _a, _i = await self.nodes()
            return await asyncio.wait_for(
                metrics_service.network_series(metric, _period(self.hours), 12, nodes=nodes),
                timeout=25,
            )
        return await self.once(f"series:{metric}", read)


def _place(scope: dict) -> dict:
    return {k: scope.get(k) for k in ("region", "province", "site", "organisation", "node_type")}


def _period(hours: int) -> str:
    for limit, name in ((1, "1h"), (6, "6h"), (24, "24h"), (72, "3d"), (168, "7d"),
                        (720, "30d"), (2160, "90d")):
        if hours <= limit:
            return name
    return "1y"


def _ok(value, basis: str | None = None, **extra) -> dict:
    return {"status": "ok", "value": value, "basis": basis, **extra}


async def _k01(c):
    r = await c.ranking()
    return _ok(_need(r["average_pct"], "aucun temps supervisé sur la période", JOURNAL),
               f"{r['subjects']} équip. supervisés, "
               f"{r['basis']['unsupervised']} non supervisés à part")


async def _k02(c):
    s = await c.summary()
    b = s["availability_basis"]
    return _ok(
        _need(s["fleet_availability_pct"], "aucun équipement supervisé", SUPERVISION),
        f"{b['up']} / {b['supervised']} supervisés en service",
    )


async def _k03(c):
    s = await c.summary()
    _need(s["nodes_supervised"] or None, "aucun équipement supervisé", SUPERVISION)
    return _ok(s["nodes_by_state"].get("down", 0), f"sur {s['nodes_supervised']} supervisés")


async def _k04(c):
    raise Unavailable("heure réelle de début de panne", "outils de supervision")


async def _k05(c):
    s = await c.summary()
    value = _need(
        s["alerts_mtta_minutes"], "aucune alerte acquittée datée", "outils de supervision"
    )
    tto = None
    try:
        tto = (await c.sla())["totals"]["mtto_minutes"]
    except Exception:  # noqa: BLE001 — complément iTop facultatif
        pass
    return _ok(value, f"{s['alerts_mtta_count']} alertes acquittées", tickets_tto_minutes=tto)


async def _k06(c):
    t = (await c.sla())["totals"]
    minutes = _need(t["mttr_minutes"], "aucun incident résolu sur la période", "iTop")
    return _ok(round(minutes / 60, 2), f"{t['ttr_count']} incidents résolus")


async def _k07(c):
    r = await c.ranking()
    return _ok(
        _need(r["mtbf_hours"], "aucune panne sur la période", JOURNAL),
        f"{r['failures']} pannes sur {r['subjects']} équipements",
    )


async def _k08(c):
    t = (await c.sla())["totals"]
    return _ok(
        _need(t["compliance_pct"], "aucun incident évalué", "iTop"),
        f"{t['evaluated'] - t['breached']} / {t['evaluated']} incidents évalués",
    )


async def _incidents_or_raise(c):
    data = await c.incidents()
    _need(data.get("itop_collected_at"), "tickets iTop jamais collectés", "iTop")
    return data


async def _k09(c):
    data = await _incidents_or_raise(c)
    return _ok(data["total"], "tickets ouverts", breakdown=data["by_severity"])


async def _k10(c):
    data = await _incidents_or_raise(c)
    buckets = {b["key"]: b["count"] for b in data["age_buckets"]}
    _nodes, alerts, _i = await c.nodes()
    alert_ages = await kpi_service.alert_ages(alerts)
    return _ok(
        buckets.get("gt30d", 0),
        "tickets ouverts depuis plus de 30 jours",
        breakdown=buckets,
        alerts=alert_ages,
    )


async def _journal_covers(c):
    """Un décompte du journal n'est un vrai zéro que si le journal a observé la
    période : journal vide ou arrêté = indisponible."""
    r = await c.ranking()
    _need(r["subjects"] or None, "journal historique sans observation sur la période", JOURNAL)


async def _k11(c):
    await _journal_covers(c)
    r = availability_service.ack_rate(c.db, c.start, c.end, await c.node_ids())
    return _ok(
        _need(
            r["rate_pct"], "aucune alerte critique ouverte sur la période", "outils de supervision"
        ),
        f"{r['acknowledged']} / {r['critical']} alertes critiques",
        undated=r["undated"],
    )


async def _k12(c):
    await _journal_covers(c)
    alerts = availability_service.alerts_opened(c.db, c.start, c.end, await c.node_ids())
    tickets = (await c.ticket_kpis())["total"]
    _need(alerts["count"] or None, "aucune alerte ouverte sur la période", "outils de supervision")
    return _ok(
        formulas.ratio_pct(tickets, alerts["count"], 1),
        f"{tickets} incidents pour {alerts['count']} alertes",
    )


async def _k13(c):
    await _journal_covers(c)
    flapping = {
        r["node_id"]
        for r in availability_service.flapping(
            c.db, 1, **{k: c.scope.get(k) for k in ("region", "province", "site")}
        )["rows"]
    }
    alerts = availability_service.alerts_opened(
        c.db, c.start, c.end, await c.node_ids(), exclude=flapping
    )
    s = await c.summary()
    supervised = _need(s["nodes_supervised"] or None, "aucun équipement supervisé", SUPERVISION)
    days = c.hours / 24
    return _ok(
        round(alerts["count"] / (supervised * days), 2),
        f"{alerts['count']} alertes, {supervised} équipements, {days:g} j "
        f"({len(flapping)} instables exclus)",
    )


async def _k14(c):
    await _journal_covers(c)
    rows = availability_service.flapping(
        c.db, 1, **{k: c.scope.get(k) for k in ("region", "province", "site")}
    )["rows"]
    return _ok(len(rows), "≥ 5 changements d'état sur la dernière heure")


async def _k15(c):
    s = await c.summary()
    return _ok(
        _need(s["cmdb_coverage_pct"], "aucun équipement de la CMDB collecté", "iTop"),
        f"{s['cmdb_supervised']} / {s['cmdb_nodes']} équipements iTop",
    )


async def _k16(c):
    data = await _incidents_or_raise(c)
    return _ok(
        _need(data.get("attachment_rate_pct"), "aucun ticket ouvert", "iTop"),
        f"{data['network_total'] - data['network_unlocated']} / {data['network_total']} tickets",
    )


async def _k17(c):
    age = _need(await live_service.snapshot_age_s(), "aucun instantané publié", "collecteur du NOC")
    from app.core.config import COLLECT_INTERVAL_S

    return _ok(
        round(age / 60, 1),
        f"intervalle de collecte {COLLECT_INTERVAL_S // 60} min",
        level=formulas.freshness(age, COLLECT_INTERVAL_S),
    )


async def _k18(c):
    data = await interop_service.status()
    _need(data["tools_total"] or None, "aucune source configurée", "configuration")
    return _ok(
        f"{data['tools_healthy']}/{data['tools_total']}",
        "sources opérationnelles",
        failing=data["tools_failing"],
    )


async def _latest(c, metric, missing="aucune mesure de latence"):
    values = await c.latest_values(metric)
    return _need(values or None, missing, "Zabbix, Centreon")


async def _k19(c):
    values = await _latest(c, "latency_ms")
    return _ok(
        round(metrics_service.percentile(values, 95), 1), f"{len(values)} équipements mesurés"
    )


async def _k20(c):
    values = await _latest(c, "packet_loss_pct", "aucune mesure de pertes")
    return _ok(round(sum(values) / len(values), 2), f"{len(values)} équipements mesurés")


async def _k21(c):
    # Même définition que la courbe « Gigue » de l'écran Performance.
    series = await c.series("jitter_ms")
    jitters = [r["avg_value"] for r in series["node_ranking"] if r.get("avg_value") is not None]
    _need(jitters or None, "aucun historique de latence sur la période", "Zabbix, Centreon")
    return _ok(
        round(sum(jitters) / len(jitters), 1),
        f"{len(jitters)} équipements échantillonnés sur {series['measurable_nodes']}",
    )


async def _k22(c):
    nodes, _a, _i = await c.nodes()
    capacity = {}
    for node in nodes:
        bps = sum(
            int(f.get("capacity_bps") or 0) for f in metrics_service._facts(node, "interfaces")
        )
        if bps:
            capacity[node["id"]] = bps
    _need(capacity or None, "capacité des interfaces non publiée", "NetXMS")
    peaks: dict[str, float] = {}
    for metric in ("bandwidth_in_mbps", "bandwidth_out_mbps"):
        for row in (await c.series(metric))["node_ranking"]:
            peaks[row["node_id"]] = max(peaks.get(row["node_id"], 0.0), row["p95_value"])
    usage = {nid: 100.0 * peaks[nid] * 1e6 / capacity[nid] for nid in peaks if nid in capacity}
    _need(
        usage or None,
        "aucun équipement mesuré à la fois en débit et en capacité",
        "Zabbix/Centreon et NetXMS",
    )
    worst = max(usage, key=usage.get)
    return _ok(
        round(usage[worst], 1),
        f"pire de {len(usage)} équipements échantillonnés",
        over_70=sum(1 for v in usage.values() if v > 70),
    )


async def _k23(c):
    raise Unavailable("nombre de paquets par interface", "SNMP / Zabbix")


async def _k24(c):
    result = {}
    for metric in ("cpu_pct", "ram_pct", "disk_pct"):
        values = await c.latest_values(metric)
        result[metric] = {
            "avg": round(sum(values) / len(values), 1) if values else None,
            "p95": round(metrics_service.percentile(values, 95), 1) if values else None,
            "nodes": len(values),
        }
    _need(
        any(v["nodes"] for v in result.values()) or None,
        "aucune mesure CPU, mémoire ou disque",
        "Zabbix, Centreon",
    )
    return _ok(result["cpu_pct"]["p95"], "p95 CPU ; détail CPU, mémoire, disque", breakdown=result)


async def _k25(c):
    raise Unavailable("mesures d'énergie et de température", "aucune source branchée")


async def _k26(c):
    health = (await c.summary())["health"]
    return _ok(
        _need(health["score"], "disponibilité non mesurable", JOURNAL),
        "composantes écartées : " + (", ".join(health["missing"]) or "aucune"),
    )


async def _k27(c):
    s = await c.summary()
    total = s["nodes_total"]
    return _ok(
        s["nodes_unsupervised"],
        f"sur {total} équipements",
        share_pct=formulas.ratio_pct(s["nodes_unsupervised"], total, 1),
    )


async def _k28(c):
    data = await _incidents_or_raise(c)
    return _ok(data["critical_unassigned"], "incidents critiques ouverts sans agent")


async def _k29(c):
    r = await c.ranking()
    _need(r["subjects"] or None, "aucun équipement supervisé sur la période", JOURNAL)
    return _ok(r["failures"], f"{r['subjects']} équipements supervisés")


EVALUATORS = {
    f"KPI-{i:02d}": fn
    for i, fn in enumerate(
        (
            _k01,
            _k02,
            _k03,
            _k04,
            _k05,
            _k06,
            _k07,
            _k08,
            _k09,
            _k10,
            _k11,
            _k12,
            _k13,
            _k14,
            _k15,
            _k16,
            _k17,
            _k18,
            _k19,
            _k20,
            _k21,
            _k22,
            _k23,
            _k24,
            _k25,
            _k26,
            _k27,
            _k28,
            _k29,
        ),
        start=1,
    )
}


async def _evaluate(context: _Context, kpi_id: str) -> dict:
    try:
        return await EVALUATORS[kpi_id](context)
    except Unavailable as exc:
        return {
            "status": "unavailable",
            "value": None,
            "missing": exc.missing,
            "missing_source": exc.source,
        }
    except (
        TimeoutError,
        availability_service.HistoryUnavailable,
        incident_service.IncidentsUnavailable,
        live_service.SnapshotUnavailable,
    ) as exc:
        reason = {
            availability_service.HistoryUnavailable: (
                "journal historique illisible",
                "base du NOC",
            ),
            incident_service.IncidentsUnavailable: ("historique des tickets non lu", "iTop"),
            live_service.SnapshotUnavailable: ("aucun instantané de collecte", "collecteur du NOC"),
        }.get(type(exc), ("source trop lente (plus de 25 s)", "outil de supervision"))
        return {
            "status": "unavailable",
            "value": None,
            "missing": reason[0],
            "missing_source": reason[1],
        }
    except Exception:  # noqa: BLE001 — un KPI en échec n'empêche pas les autres
        logger.exception("%s : calcul en échec", kpi_id)
        return {
            "status": "unavailable",
            "value": None,
            "missing": "erreur de calcul",
            "missing_source": "NOC (voir les journaux du backend)",
        }


async def evaluate(db: Session, scope: dict, hours: int, ids: list[str] | None = None) -> dict:
    context = _Context(db, scope, hours)
    wanted = [item for item in CATALOG if not ids or item["id"] in ids]
    results = await asyncio.gather(*(_evaluate(context, item["id"]) for item in wanted))
    return {
        "computed_at": datetime.now(UTC).isoformat(),
        "period": {
            "hours": hours,
            "start": context.start.isoformat(),
            "end": context.end.isoformat(),
        },
        "scope": scope,
        "kpis": [{**item, **result} for item, result in zip(wanted, results, strict=True)],
    }
