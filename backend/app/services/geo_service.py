"""
Lecture territoriale du parc : région -> province -> site -> nœud.

UN SEUL PÉRIMÈTRE POUR TOUS LES ÉCRANS. Chaque tableau de bord accepte les
mêmes filtres — recherche libre, région, province, site — et ce module est le
seul à les appliquer. Le même équipement ne peut donc pas être compté dans
une région sur la vue d'ensemble et dans une autre sur l'écran SLA.

D'OÙ VIENT LE DÉCOUPAGE. Le collecteur rattache chaque équipement à son site,
sa province et sa région à partir des outils sources (référentiel de l'agence
dans NetXMS, groupes « Province/… » et « Region/… » ailleurs ; voir
collector/merge.py). Ce module ne devine rien : un équipement sans région est
compté sous « Région non renseignée », visible et cliquable, jamais réparti
au hasard.

ALERTES ET INCIDENTS. Les ALERTES viennent des outils de supervision
(Zabbix, Centreon, NetXMS, Nagios, NSP). Les INCIDENTS viennent d'iTop, et
d'iTop seulement. Les deux sont rattachés à l'équipement par la même règle :
la référence source, puis le nom technique quand aucune référence commune
n'existe. Pour un ticket, `locate_ticket` est la SEULE règle (file en cours,
fiche, historique, SLA) : rattachement saisi dans le NOC, puis chacun de ses
CI iTop, puis l'équipement cité dans son titre.
"""
from __future__ import annotations

import logging
import time
from collections import defaultdict
from datetime import UTC, datetime

from integrations import formulas
from integrations.normalize import locality_key
from sqlalchemy.orm import Session

from app.services import live_service, node_service

logger = logging.getLogger(__name__)

LEVELS = ("region", "province", "site", "node")

# Rattachements saisis dans le NOC (ops_ticket_link), relus au plus toutes les
# 15 s : un lien posé sur un autre processus est visible partout sous peu.
_LINKS_TTL_S = 15.0
_links_cache: tuple[float, dict[str, dict]] | None = None


def ticket_links(db: Session) -> dict[str, dict]:
    """Rattachements manuels, par clé de ticket (« itop:<id> »)."""
    global _links_cache
    if db is None:
        return {}
    now = time.monotonic()
    if _links_cache is not None and now - _links_cache[0] < _LINKS_TTL_S:
        return _links_cache[1]
    from app.models import TicketLink

    try:
        rows = db.query(TicketLink).all()
    except Exception as exc:  # noqa: BLE001 — base absente : aucun lien, mais visible
        logger.warning("Rattachements manuels illisibles : %s", exc)
        return _links_cache[1] if _links_cache else {}
    links = {
        row.ticket_key: {
            "node_id": row.node_id,
            "node_name": row.node_name,
            "note": row.note,
            "created_by": row.created_by,
            "created_at": row.created_at.isoformat() if row.created_at else None,
        }
        for row in rows
    }
    _links_cache = (now, links)
    return links


def invalidate_ticket_links() -> None:
    global _links_cache, _snapshot_cache
    _links_cache = None
    _snapshot_cache = None


def locate_ticket(index: NodeIndex, key: str, cis: list[dict] | None,
                  links: dict[str, dict] | None = None,
                  node_ref: str | None = None, node_name: str | None = None
                  ) -> tuple[dict | None, str | None]:
    """Équipement d'un ticket iTop, et d'où vient le rattachement.

    Ordre : CI lié dans iTop (TOUS les CI du ticket, pas le seul premier :
    le premier est souvent une application ou un contrat), puis lien saisi
    dans le NOC, puis équipement cité dans le titre. Source : « ci »,
    « manual », « title » ou None (non localisé).
    """
    cis = list(cis or [])
    if not cis and (node_ref or node_name):
        cis = [{"ref": node_ref, "name": node_name}]
    for ci in cis:
        if ci.get("from_title"):
            continue
        node = index.find("itop", ci.get("ref"), ci.get("name"))
        if node is not None:
            return node, "ci"
    link = (links or {}).get(key)
    if link:
        node = index.by_id.get(link["node_id"]) or index.find(None, None, link.get("node_name"))
        if node is not None:
            return node, "manual"
    for ci in cis:
        if not ci.get("from_title"):
            continue
        node = index.find("itop", ci.get("ref"), ci.get("name"))
        if node is not None:
            return node, "title"
    return None, None

UNKNOWN = {
    "region": "Région non renseignée",
    "province": "Province non renseignée",
    "site": "Localité non renseignée",
}

# Les sources d'ALERTES. iTop n'en fait pas partie : il produit des incidents.
INCIDENT_TOOL = "itop"


def locality_of(node: dict, level: str) -> str:
    return node.get(level) or UNKNOWN[level]


def _same_place(value: str | None, wanted: str, level: str) -> bool:
    if wanted == UNKNOWN[level]:
        return not value
    return locality_key(value) == locality_key(wanted)


def _coordinates(node: dict) -> tuple[float, float] | None:
    try:
        lat, lon = float(node["latitude"]), float(node["longitude"])
    except (KeyError, TypeError, ValueError):
        return None
    return lat, lon


def position(node: dict | None, nodes: list[dict]) -> dict | None:
    """Où placer un équipement sur une carte.

    Ses propres coordonnées s'il en a ; sinon le barycentre des
    équipements situés de son site, puis de sa province, puis de sa région.
    `precision` dit lequel : une carte ne doit pas présenter une position
    approchée comme l'emplacement exact de l'équipement.
    """
    if node is None:
        return None
    own = _coordinates(node)
    if own:
        return {"latitude": own[0], "longitude": own[1], "precision": "node",
                "label": node.get("name")}
    for level in ("site", "province", "region"):
        name = node.get(level)
        if not name:
            continue
        points = [
            point for other in nodes
            if _same_place(other.get(level), name, level) and (point := _coordinates(other))
        ]
        if points:
            return {
                "latitude": round(sum(p[0] for p in points) / len(points), 6),
                "longitude": round(sum(p[1] for p in points) / len(points), 6),
                "precision": level,
                "label": name,
            }
    return None


def scope_nodes(
    nodes: list[dict],
    region: str | None = None,
    province: str | None = None,
    site: str | None = None,
    search: str | None = None,
    organisation: str | None = None,
    node_type: str | None = None,
) -> list[dict]:
    """Équipements du périmètre demandé.

    Le périmètre est celui de la barre de filtres UNIQUE (AM-30) : localité
    (région › province › site), organisation et type d'équipement. Tous les
    écrans le lisent ici, pour qu'un même filtre donne les mêmes équipements
    partout.

    La recherche porte sur ce qu'un exploitant tape spontanément : nom,
    nom technique, adresse IP, site, province, région, organisation.
    """
    needle = (search or "").strip().casefold()
    kept = []
    for node in nodes:
        if organisation and node.get("organisation") != organisation:
            continue
        if node_type and (node.get("node_type") or node.get("type")) != node_type:
            continue
        if region and not _same_place(node.get("region"), region, "region"):
            continue
        if province and not _same_place(node.get("province"), province, "province"):
            continue
        if site and not _same_place(node.get("site"), site, "site"):
            continue
        if needle:
            haystack = " ".join(
                str(node.get(field) or "")
                for field in (
                    "name", "hostname", "ip", "site", "province", "region", "organisation",
                )
            ).casefold()
            if needle not in haystack:
                continue
        kept.append(node)
    return kept


class NodeIndex:
    """Retrouve l'équipement fusionné d'une alerte ou d'un ticket."""

    def __init__(self, nodes: list[dict]):
        self.by_id = {node["id"]: node for node in nodes}
        self.by_source: dict[str, dict] = {}
        names: dict[str, list[dict]] = defaultdict(list)
        for node in nodes:
            for tool, ref in (node.get("sources") or {}).items():
                self.by_source[f"{tool}:{ref}"] = node
            for candidate in {node.get("hostname"), node.get("name")}:
                key = (candidate or "").strip().rstrip(".").casefold()
                if key:
                    names[key].append(node)
        self.names = names
        # Un nom porté par deux équipements différents ne rattache rien :
        # mieux vaut un incident sans équipement qu'un incident sur le mauvais.
        self.by_name = {
            key: members[0]
            for key, members in names.items()
            if len({member["id"] for member in members}) == 1
        }

    def find(self, tool: str | None, node_ref: str | None, node_name: str | None) -> dict | None:
        if node_ref:
            node = self.by_source.get(f"{tool}:{node_ref}")
            if node is not None:
                return node
        key = (node_name or "").strip().rstrip(".").casefold()
        return self.by_name.get(key) if key else None

    def namesakes(self, node: dict) -> list[dict]:
        """Équipements des autres outils qui portent le même nom.

        Un CI iTop non fusionné (pas d'IP commune) désigne souvent la même
        machine qu'un hôte supervisé : c'est par le nom que l'on retrouve les
        alertes techniques qui expliquent l'incident.
        """
        # Ici l'homonymie n'est PAS une ambiguïté : c'est précisément la même
        # machine vue par plusieurs outils sans IP commune pour les fusionner.
        found: dict[str, dict] = {}
        for candidate in {node.get("hostname"), node.get("name")}:
            key = (candidate or "").strip().rstrip(".").casefold()
            for other in self.names.get(key, []) if key else []:
                if other["id"] != node["id"]:
                    found[other["id"]] = other
        return list(found.values())


# Dernier résultat de `snapshot`, réutilisé tant que l'instantané Redis (mêmes
# objets désérialisés, voir live_service._read_cached) et les maintenances en
# cours n'ont pas changé. Un tableau de bord lance une dizaine de requêtes à la
# fois ; recalculer à chacune l'index du parc et le rattachement des alertes
# occupait la boucle du worker au point de faire expirer les lectures Redis.
_snapshot_cache: tuple | None = None


async def snapshot(db: Session) -> tuple[list[dict], list[dict], list[dict], NodeIndex]:
    """Parc (maintenances appliquées), alertes techniques et incidents iTop,
    chacun rattaché à son équipement et à sa localité.

    Les objets rendus sont partagés entre requêtes : ne pas les modifier.
    """
    global _snapshot_cache
    raw_nodes = await live_service.get_nodes()
    raw_records = await live_service.get_alerts()
    windows = await node_service.active_windows()
    links = ticket_links(db)
    signature = (
        tuple((window["key"], window.get("end")) for window in windows),
        tuple(sorted((key, link["node_id"]) for key, link in links.items())),
    )
    cached = _snapshot_cache
    if (
        cached is not None
        and cached[0] is raw_nodes
        and cached[1] is raw_records
        and cached[2] == signature
    ):
        return cached[3]

    nodes = node_service.apply_maintenance_windows(raw_nodes, windows)
    index = NodeIndex(nodes)
    alerts: list[dict] = []
    incidents: list[dict] = []
    for record in raw_records:
        key = f"{record['tool']}:{record['ref']}"
        is_ticket = record.get("kind") == "itsm_ticket" or record.get("tool") == INCIDENT_TOOL
        link_source = None
        if is_ticket:
            node, link_source = locate_ticket(
                index, key, (record.get("details") or {}).get("cis"), links,
                record.get("node_ref"), record.get("node_name"),
            )
        else:
            node = index.find(record.get("tool"), record.get("node_ref"), record.get("node_name"))
        enriched = {
            **record,
            "key": key,
            "link_source": link_source,
            "node_key": node["id"] if node else None,
            "site": node.get("site") if node else None,
            "province": node.get("province") if node else None,
            "region": node.get("region") if node else None,
        }
        if is_ticket:
            incidents.append(enriched)
        else:
            alerts.append(enriched)
    result = (nodes, alerts, incidents, index)
    # Les objets bruts sont gardés en référence : comparés par identité, ils
    # ne doivent pas être libérés (un identifiant réutilisé tromperait le cache).
    _snapshot_cache = (raw_nodes, raw_records, signature, result)
    return result


def is_scoped(region=None, province=None, site=None, organisation=None, node_type=None,
              search=None) -> bool:
    """Un filtre de périmètre est-il actif ?"""
    return bool(region or province or site or organisation or node_type or (search or "").strip())


def scope_ids(
    nodes: list[dict],
    region: str | None = None,
    province: str | None = None,
    site: str | None = None,
    organisation: str | None = None,
    node_type: str | None = None,
) -> set[str] | None:
    """Identifiants des équipements du périmètre, ou None si aucun filtre :
    « tout le réseau » inclut aussi ce qui n'est rattaché à aucun équipement."""
    if not is_scoped(region, province, site, organisation, node_type):
        return None
    return {
        node["id"]
        for node in scope_nodes(
            nodes, region, province, site, organisation=organisation, node_type=node_type
        )
    }


async def scoped(
    db: Session,
    region: str | None = None,
    province: str | None = None,
    site: str | None = None,
    search: str | None = None,
    organisation: str | None = None,
    node_type: str | None = None,
) -> tuple[list[dict], list[dict], list[dict]]:
    """Équipements, alertes des outils et incidents iTop DU PÉRIMÈTRE.

    Point d'entrée commun de toutes les routes « maintenant » : un écran
    filtré sur une province ne doit montrer, dans AUCUN de ses panneaux,
    d'élément situé ailleurs. Une alerte ou un incident sans équipement
    connu sort du périmètre dès qu'une localité est demandée.
    """
    nodes, alerts, incidents, _index = await snapshot(db)
    if not is_scoped(region, province, site, organisation, node_type, search):
        return nodes, alerts, incidents
    kept = scope_nodes(nodes, region, province, site, search, organisation, node_type)
    ids = {node["id"] for node in kept}
    return kept, _records_in(alerts, ids), _records_in(incidents, ids)


def _records_in(records: list[dict], node_ids: set[str]) -> list[dict]:
    return [record for record in records if record.get("node_key") in node_ids]


def kpis(nodes: list[dict], alerts: list[dict], incidents: list[dict]) -> dict:
    """Indicateurs d'un ensemble d'équipements.

    Disponibilité : équipements « up » sur équipements SUPERVISÉS (en
    service, dégradés, en panne). La maintenance planifiée et les états non
    observés (inconnu, muet) sortent du dénominateur et sont comptés à part :
    un équipement non supervisé n'est pas en panne (AM-29 ; même règle que
    live_service.sites_summary et collector/rollup.py).
    """
    states: dict[str, int] = defaultdict(int)
    for node in nodes:
        states[node.get("state") or "unknown"] += 1
    measured = formulas.supervised_count(states)
    critical = sum(1 for a in alerts if a.get("severity") == "critical")
    coordinates = [
        (float(node["latitude"]), float(node["longitude"]))
        for node in nodes
        if node.get("latitude") is not None and node.get("longitude") is not None
    ]
    return {
        "nodes": len(nodes),
        "up": states["up"],
        "down": states["down"],
        "degraded": states["degraded"],
        "silent": states["silent"],
        "maintenance": states["maintenance"],
        "unknown": states["unknown"],
        "supervised": measured,
        "unsupervised": formulas.unsupervised_count(states),
        "zone_state": formulas.zone_state(states["down"], critical, measured),
        "computed_at": datetime.now(UTC).isoformat(),
        "availability_pct": formulas.in_service_pct(states),
        "alerts": len(alerts),
        "alerts_critical": critical,
        "alerts_unacknowledged": sum(1 for a in alerts if not a.get("acknowledged")),
        "incidents": len(incidents),
        "incidents_critical": sum(1 for i in incidents if i.get("severity") == "critical"),
        "incidents_unassigned": sum(
            1 for i in incidents if not (i.get("details") or {}).get("agent")
        ),
        # Barycentre des équipements situés : position d'une région ou d'une
        # province sur la carte. Absent si aucun équipement n'est situé.
        "latitude": (
            round(sum(c[0] for c in coordinates) / len(coordinates), 6) if coordinates else None
        ),
        "longitude": (
            round(sum(c[1] for c in coordinates) / len(coordinates), 6) if coordinates else None
        ),
        "located_nodes": len(coordinates),
    }


async def mask_unread(rows: list[dict]) -> None:
    """Décomptes d'une source jamais lue : None (« — »), jamais 0."""
    hidden = []
    if await live_service.never_read("alerts", ("itop",)):
        hidden += ["incidents", "incidents_critical", "incidents_unassigned"]
    if await live_service.never_read("alerts", live_service.ALERT_TOOLS):
        hidden += ["alerts", "alerts_critical", "alerts_unacknowledged"]
    for row in rows:
        for field in hidden:
            if field in row:
                row[field] = None


def _child_level(region: str | None, province: str | None, site: str | None) -> str:
    if site:
        return "node"
    if province:
        return "site"
    if region:
        return "province"
    return "region"


async def breakdown(
    db: Session,
    region: str | None = None,
    province: str | None = None,
    site: str | None = None,
    search: str | None = None,
    organisation: str | None = None,
    node_type: str | None = None,
) -> dict:
    """Le périmètre courant et ses subdivisions immédiates.

    National -> régions ; région -> provinces ; province -> sites ;
    site -> équipements. C'est la désagrégation de l'écran Territoire : un
    clic sur une ligne descend d'un niveau.
    """
    nodes, alerts, incidents, _index = await snapshot(db)
    scoped = scope_nodes(nodes, region, province, site, search, organisation, node_type)
    ids = {node["id"] for node in scoped}
    scoped_alerts = _records_in(alerts, ids)
    scoped_incidents = _records_in(incidents, ids)

    level = _child_level(region, province, site)
    rows: list[dict] = []
    if level == "node":
        alerts_by_node: dict[str, list[dict]] = defaultdict(list)
        for alert in scoped_alerts:
            alerts_by_node[alert["node_key"]].append(alert)
        incidents_by_node: dict[str, list[dict]] = defaultdict(list)
        for incident in scoped_incidents:
            incidents_by_node[incident["node_key"]].append(incident)
        for node in scoped:
            node_alerts = alerts_by_node.get(node["id"], [])
            node_incidents = incidents_by_node.get(node["id"], [])
            rows.append(
                {
                    "level": "node",
                    "key": node["id"],
                    "name": node.get("name"),
                    "hostname": node.get("hostname"),
                    "ip": node.get("ip"),
                    "state": node.get("state"),
                    "node_type": node.get("node_type"),
                    "role": node.get("role"),
                    "model": node.get("model"),
                    "tools": sorted((node.get("sources") or {}).keys()),
                    "latitude": node.get("latitude"),
                    "longitude": node.get("longitude"),
                    "alerts": len(node_alerts),
                    "alerts_critical": sum(
                        1 for a in node_alerts if a.get("severity") == "critical"
                    ),
                    "incidents": len(node_incidents),
                    "worst_severity": node.get("worst_severity"),
                }
            )
        state_rank = {
            "down": 0, "degraded": 1, "silent": 2, "unknown": 3, "maintenance": 4, "up": 5,
        }
        rows.sort(
            key=lambda r: (state_rank.get(r["state"], 9), -r["alerts"], (r["name"] or "").lower())
        )
    else:
        groups: dict[str, list[dict]] = defaultdict(list)
        for node in scoped:
            groups[locality_of(node, level)].append(node)
        for name, members in groups.items():
            member_ids = {node["id"] for node in members}
            row = {
                "level": level,
                "key": name,
                "name": name,
                # « unlocated » et non « unknown » : `kpis` publie déjà un
                # champ `unknown` (équipements à l'état inconnu).
                "unlocated": name == UNKNOWN[level],
                **kpis(
                    members,
                    _records_in(scoped_alerts, member_ids),
                    _records_in(scoped_incidents, member_ids),
                ),
            }
            if level in ("region", "province"):
                row["sites"] = len({locality_of(node, "site") for node in members})
            if level == "region":
                row["provinces"] = len({locality_of(node, "province") for node in members})
            rows.append(row)
        # Le plus en souffrance d'abord ; les « non renseignés » en dernier.
        rows.sort(
            key=lambda r: (
                r["unlocated"],
                -(r["down"] + r["incidents_critical"]),
                r["availability_pct"] if r["availability_pct"] is not None else 101,
                r["name"].lower(),
            )
        )

    totals = kpis(scoped, scoped_alerts, scoped_incidents)
    for row in rows:
        if "nodes" in row:
            row["nodes_share_pct"] = formulas.ratio_pct(row["nodes"], totals["nodes"], 1)
    await mask_unread([totals, *rows])
    return {
        "scope": {"region": region, "province": province, "site": site, "search": search},
        "level": level,
        "totals": totals,
        "rows": rows,
        "snapshot_age_s": await live_service.snapshot_age_s(),
        "stale": await live_service.is_stale(),
    }


async def options(db: Session) -> dict:
    """Arbre des localités pour les sélecteurs en cascade.

    Construit sur le parc RÉEL : une région sans aucun équipement n'est pas
    proposée, parce qu'elle mènerait à un écran vide.
    """
    nodes, _alerts, _incidents, _index = await snapshot(db)
    tree: dict[str, dict[str, dict[str, int]]] = defaultdict(
        lambda: defaultdict(lambda: defaultdict(int))
    )
    for node in nodes:
        tree[locality_of(node, "region")][locality_of(node, "province")][
            locality_of(node, "site")
        ] += 1

    def ordered(names):
        return sorted(names, key=lambda name: (name in UNKNOWN.values(), name.lower()))

    return {
        "regions": [
            {
                "name": region,
                "nodes": sum(sum(sites.values()) for sites in provinces.values()),
                "provinces": [
                    {
                        "name": province,
                        "nodes": sum(sites.values()),
                        "sites": [
                            {"name": site, "nodes": sites[site]} for site in ordered(sites)
                        ],
                    }
                    for province, sites in ((p, provinces[p]) for p in ordered(provinces))
                ],
            }
            for region, provinces in ((r, tree[r]) for r in ordered(tree))
        ],
        # Filtres d'attribut de la barre unique (AM-30), avec leur effectif.
        "organisations": _counted(node.get("organisation") for node in nodes),
        "node_types": _counted(node.get("node_type") or node.get("type") for node in nodes),
        # INC-35 / AM-31 : un même site écrit de plusieurs façons dans les
        # outils (« Zôrgho » / « Zorgho »). Signalé pour être corrigé à la
        # source — le NOC ne réécrit pas le référentiel de l'agence.
        # Le collecteur les a déjà réunies à l'affichage (collector/curate.py).
        "site_spelling_variants": (
            (await live_service.cleanup_report()).get("site_spellings")
            or spelling_variants(node.get("site") for node in nodes)
        ),
        "test_sites": (await live_service.cleanup_report()).get("test_sites"),
    }


def spelling_variants(names) -> list[dict]:
    """Groupes de noms identiques sans accents ni casse, mais écrits
    différemment : [{"key", "names": [...], "nodes"}], du plus gros au plus
    petit."""
    groups: dict[str, dict[str, int]] = defaultdict(lambda: defaultdict(int))
    for name in names:
        if name and str(name).strip():
            groups[locality_key(str(name))][str(name).strip()] += 1
    return sorted(
        (
            {"key": key, "names": sorted(variants), "nodes": sum(variants.values())}
            for key, variants in groups.items()
            if len(variants) > 1
        ),
        key=lambda item: (-item["nodes"], item["key"]),
    )


def _counted(values) -> list[dict]:
    counts: dict[str, int] = defaultdict(int)
    for value in values:
        if value:
            counts[value] += 1
    return [{"name": name, "nodes": counts[name]} for name in sorted(counts, key=str.lower)]


# Fiche site (AM-14, AM-15, KPI-25) : ce que l'agence attend d'une fiche, et
# pourquoi chaque rubrique est vide tant qu'aucune source ne la publie. Une
# valeur manquante n'est JAMAIS remplacée par une estimation.
SITE_FACILITIES = (
    ("power", "Énergie secteur / batterie",
     "aucune source branchée (capteurs ou SNMP des équipements d'énergie)"),
    ("temperature", "Température du shelter",
     "aucune source branchée (sonde du shelter)"),
    ("ptp", "Liaison PTP",
     "non publiée par les outils (lien radio non déclaré dans l'inventaire)"),
)
CONTACTS_LABEL = "Contacts d'intervention"
# Plafond affiché : au-delà, la fiche renvoie à iTop plutôt qu'à une liste.
SITE_CONTACTS_MAX = 10


def site_contacts(contacts: list[dict], node_ids: set[str]) -> dict:
    """Rubrique « Contacts d'intervention » : les personnes qu'iTop rattache
    au lieu des équipements du site (collector/operations.py)."""
    found = [c for c in contacts if node_ids.intersection(c.get("node_keys") or ())]
    if not found:
        missing = (
            "aucune personne rattachée à ce lieu dans iTop"
            if contacts
            else "non publiés par iTop (aucune personne rattachée à un lieu, ou iTop non lu)"
        )
        return {"key": "contacts", "label": CONTACTS_LABEL, "value": None,
                "available": False, "missing": missing}
    fields = ("name", "function", "organisation", "email", "phone", "mobile", "location")
    return {
        "key": "contacts", "label": CONTACTS_LABEL, "available": True, "missing": None,
        "value": [{k: c.get(k) for k in fields} for c in found[:SITE_CONTACTS_MAX]],
        "total": len(found),
    }


def site_facilities(contacts: dict | None = None) -> list[dict]:
    rows = [
        {"key": key, "label": label, "value": None, "available": False, "missing": why}
        for key, label, why in SITE_FACILITIES
    ]
    if contacts is not None:
        rows.append(contacts)
    return rows


async def site_detail(db: Session, site: str) -> dict | None:
    """Fiche d'un site : indicateurs, position, équipements, alertes, incidents."""
    nodes, alerts, incidents, _index = await snapshot(db)
    members = scope_nodes(nodes, site=site)
    if not members:
        return None
    ids = {node["id"] for node in members}
    site_alerts = _records_in(alerts, ids)
    site_incidents = _records_in(incidents, ids)
    site_kpis = kpis(members, site_alerts, site_incidents)
    await mask_unread([site_kpis])
    first = members[0]
    return {
        "site": site,
        "province": first.get("province"),
        "region": first.get("region"),
        "organisations": sorted({n["organisation"] for n in members if n.get("organisation")}),
        "kpis": site_kpis,
        "nodes": (await breakdown(db, site=site))["rows"],
        "alerts": sorted(site_alerts, key=lambda a: a.get("since") or "", reverse=True)[:50],
        "incidents": sorted(site_incidents, key=lambda i: i.get("since") or "", reverse=True)[:50],
        "facilities": site_facilities(
            site_contacts(await live_service.get_site_contacts(), ids)
        ),
    }
