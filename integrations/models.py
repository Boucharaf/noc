"""
Vocabulaire commun à tous les outils sources.

Ces structures sont le SEUL langage que connaissent le collecteur, le cache
Redis et le backend. Un connecteur traduit le dialecte de son outil vers
elles, et rien au-delà de `integrations/` ne doit jamais voir une sévérité
Zabbix numérique ou un état Centreon codé sur trois valeurs.

Pourquoi des dataclasses figées (`frozen`) : un objet normalisé traverse le
collecteur, la fusion multi-outils et la sérialisation Redis. Le rendre
immuable garantit qu'une étape ne peut pas en corriger discrètement une autre
— une correction doit produire un nouvel objet, donc être visible dans le code.
"""
from __future__ import annotations

from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime
from typing import Any

# ---------------------------------------------------------------------------
# Vocabulaires normalisés
# ---------------------------------------------------------------------------
# Ordonnés du plus grave au moins grave : l'ordre est utilisé pour trier et
# pour choisir la sévérité retenue quand deux outils décrivent le même
# équipement (voir collector/merge.py).
SEVERITIES: tuple[str, ...] = ("critical", "high", "medium", "low", "info", "unknown")

# État d'un équipement tel qu'il est AFFICHÉ. « silent » n'est pas une valeur
# que remonte un outil : c'est nous qui la déduisons quand l'outil ne dit plus
# rien d'un équipement qu'il est censé superviser. Une supervision muette est
# une information, pas un « tout va bien ».
NODE_STATES: tuple[str, ...] = (
    "down",
    "degraded",
    "silent",
    "maintenance",
    "up",
    "unknown",
)

# Types de métriques que le NOC sait afficher. Un connecteur qui remonte autre
# chose voit sa mesure ignorée : mieux vaut une courbe absente qu'une courbe
# dont personne ne sait quelle unité elle porte.
METRIC_TYPES: tuple[str, ...] = (
    "latency_ms",
    "packet_loss_pct",
    "bandwidth_in_mbps",
    "bandwidth_out_mbps",
    "cpu_pct",
    "ram_pct",
    "availability_pct",
    "disk_pct",
    "temp_cpu",
    "cpu_load",
    "proc_count",
    "uptime",
    "if_errors",
    "dci_custom",
    "rssi",
)


def _now() -> datetime:
    return datetime.now(UTC)


@dataclass(frozen=True, slots=True)
class Node:
    """Un équipement supervisé, vu par UN outil.

    `ref` est l'identifiant dans l'outil d'origine (hostid Zabbix, id
    Centreon, id iTop). Il n'a de sens que couplé à `tool` : c'est
    le couple (tool, ref) qui identifie sans ambiguïté, jamais `ref` seul.
    """

    tool: str
    ref: str
    name: str
    # Nom TECHNIQUE, distinct du nom d'affichage — et c'est lui qui porte
    # l'identité.
    #
    # Zabbix sépare les deux : `host` est le nom technique (celui que l'agent
    # présente, celui qui figure dans les configurations), `name` est un
    # libellé que l'exploitant peut rendre lisible. Centreon fait de même avec
    # `name` et `alias`. Rapprocher les outils sur le libellé ne marche donc
    # pas : « noc-backend » côté CMDB et « noc-backend — Application NOC »
    # côté Zabbix désignent la même machine mais ne se ressemblent pas assez.
    #
    # Vaut `name` quand l'outil ne distingue pas les deux.
    hostname: str = ""
    ip: str | None = None
    state: str = "unknown"
    enabled: bool = True
    groups: tuple[str, ...] = ()
    # Site/localité déduits des groupes de l'outil quand la convention de
    # nommage le permet ; None sinon — on ne devine pas.
    site: str | None = None
    # Découpage administratif au-dessus du site : province puis région
    # (nouveau découpage, 17 régions). Même règle que pour le site : lu chez
    # l'outil (référentiel NetXMS de l'agence, groupes « Province/… » et
    # « Region/… » ailleurs), jamais deviné.
    province: str | None = None
    region: str | None = None
    latitude: float | None = None
    longitude: float | None = None
    # Renseigné par les outils d'ITSM (iTop) uniquement.
    organisation: str | None = None
    node_type: str | None = None
    # Faits propres à la source, affichés sur la fiche d'équipement et
    # jamais utilisés pour décider de l'état ni de la fusion. Clés connues :
    #   inventory     {vendor, model, serial, os, type, location}
    #   boot_time     dernier démarrage (datetime)
    #   down_since    hors service depuis (datetime)
    #   availability  calcul de l'agence dans NetXMS : {pct, mttr_h, mtbf_h,
    #                 failures, downtime_s, computed_at}
    #   interfaces    {total, enabled, enabled_up, enabled_down, watched,
    #                 watched_down, capacity_bps}
    details: dict = field(default_factory=dict)
    observed_at: datetime = field(default_factory=_now)
    # Date de la dernière mesure RÉELLE quand l'outil la publie (dernier
    # contrôle, dernier item) ; `observed_at` n'est que l'heure de la collecte.
    measured_at: datetime | None = None
    # Période de contrôle déclarée dans l'outil : la fraîcheur se juge en
    # intervalles (integrations/formulas.py).
    check_interval_s: float | None = None
    stale: bool = False
    # La source répond mais ses données sont arrêtées (dump, export) : l'état
    # est le dernier connu, à `observed_at`, et non une observation actuelle.
    frozen: bool = False

    def key(self) -> str:
        return f"{self.tool}:{self.ref}"


@dataclass(frozen=True, slots=True)
class Alert:
    """An active source record, explicitly classified as technical or ITSM."""

    tool: str
    ref: str
    severity: str
    message: str
    since: datetime
    node_ref: str | None = None
    node_name: str | None = None
    acknowledged: bool = False
    acknowledged_at: datetime | None = None
    # Ticket ITSM rattaché, quand l'outil le connaît (iTop).
    ticket_ref: str | None = None
    kind: str = "technical"
    # Champs propres à la source, sans équivalent dans les autres outils :
    # pour un ticket iTop, agent, équipe, demandeur, dates de prise en
    # charge et de résolution, CI concernés. Affichés sur la fiche
    # d'incident, jamais utilisés pour les décomptes.
    details: dict = field(default_factory=dict)
    # Gravité d'origine, dans le vocabulaire de l'outil (normalize.source_severity).
    source_severity: str | None = None
    last_observed_at: datetime = field(default_factory=_now)
    stale: bool = False
    # Non corrigée à la dernière donnée d'une source arrêtée : personne ne
    # peut dire si elle l'est encore (voir Node.frozen).
    frozen: bool = False

    def key(self) -> str:
        return f"{self.tool}:{self.ref}"


@dataclass(frozen=True, slots=True)
class NetworkInterface:
    """Network interface status returned by a supervision source."""

    ip: str | None = None
    available: int | None = None
    main: bool = False

    @classmethod
    def from_record(cls, record: dict[str, Any]) -> NetworkInterface:
        raw_available = record.get("available")
        try:
            available = int(raw_available) if raw_available is not None else None
        except (TypeError, ValueError):
            available = None
        return cls(
            ip=record.get("ip") or None,
            available=available,
            main=str(record.get("main")) == "1",
        )


@dataclass(frozen=True, slots=True)
class MetricPoint:
    """Un point de mesure. Jamais stocké chez nous : produit à la demande par
    une requête d'historique vers l'outil source, mis en cache Redis, expiré."""

    at: datetime
    value: float


@dataclass(frozen=True, slots=True)
class ToolHealth:
    """Résultat du contrôle de joignabilité d'un outil.

    `error` porte le message brut de l'outil ou de la couche réseau. Il est
    affiché tel quel à l'exploitant : une intégration qui échoue doit dire
    POURQUOI, sinon le diagnostic se fait à l'aveugle.
    """

    tool: str
    reachable: bool
    latency_ms: float | None = None
    version: str | None = None
    error: str | None = None
    # L'outil répond mais une partie seulement a été lue : ce n'est pas la
    # même panne qu'un outil injoignable, et l'écran doit les distinguer.
    partial: bool = False
    # Lectures d'appoint en échec (mesures, maintenances) : elles vident des
    # indicateurs sans toucher à l'inventaire.
    notes: tuple = ()
    # Ce que le dernier cycle a réellement lu ; None = non lu (jamais 0).
    nodes: int | None = None
    alerts: int | None = None
    metrics: int | None = None
    checked_at: datetime = field(default_factory=_now)


@dataclass(frozen=True, slots=True)
class ToolSnapshot:
    """Ce qu'un connecteur rapporte d'un cycle de collecte."""

    health: ToolHealth
    nodes: tuple[Node, ...] = ()
    alerts: tuple[Alert, ...] = ()
    nodes_complete: bool = True
    alerts_complete: bool = True
    # Dernières valeurs par équipement : {ref: {type de métrique: valeur}}.
    latest: dict = field(default_factory=dict)
    # Maintenances planifiées et ordres de travail (voir SourceClient). None :
    # l'outil n'en fournit pas ou n'a pas répondu — le collecteur reprend
    # alors la dernière collecte réussie.
    maintenance: tuple | None = None
    work_orders: tuple | None = None
    # Contacts d'intervention des lieux (fiche site) ; même règle que ci-dessus.
    site_contacts: tuple | None = None
    # Dernière donnée d'une source arrêtée ; None pour une source vivante.
    data_until: datetime | None = None


def to_jsonable(value: Any) -> Any:
    """Sérialisation des dataclasses ci-dessus vers du JSON.

    Les `datetime` deviennent des chaînes ISO 8601 avec fuseau explicite. Sans
    le fuseau, une date relue serait interprétée en heure locale du lecteur —
    et un incident détecté à 23 h 40 UTC basculerait de jour selon le
    conteneur qui le relit.
    """
    if isinstance(value, datetime):
        if value.tzinfo is None:
            value = value.replace(tzinfo=UTC)
        return value.astimezone(UTC).isoformat()
    if isinstance(value, (list, tuple)):
        return [to_jsonable(item) for item in value]
    if isinstance(value, dict):
        return {key: to_jsonable(item) for key, item in value.items()}
    if hasattr(value, "__dataclass_fields__"):
        return {key: to_jsonable(item) for key, item in asdict(value).items()}
    return value
