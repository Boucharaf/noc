"""
Routes de l'état courant — équipements, alertes, synthèses.

TOUTES CES ROUTES LISENT REDIS, jamais la base ni les outils sources. C'est
ce qui permet au tableau de bord de se rafraîchir toutes les dix secondes
chez quarante opérateurs sans que les outils de production s'en aperçoivent.

TRAITEMENT DE L'INSTANTANÉ ABSENT. Quand le collecteur ne publie plus, ces
routes répondent 503 avec un message explicite, et NON 200 avec une liste
vide. La distinction est vitale : un mur d'alertes vide se lit « tout va
bien », alors que la réalité est « on ne voit plus rien ». Le pire état d'un
NOC est celui où il ne sait pas qu'il est aveugle.
"""
from __future__ import annotations

import logging
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Path, Query
from sqlalchemy.orm import Session

from app.core.config import DERIVED_METRICS, METRIC_TYPES, NODE_STATES, SEVERITIES
from app.db.session import get_db
from app.dependencies.auth import get_current_user, require_role
from app.models import User
from app.services import (
    alerts_service,
    geo_service,
    history_service,
    interop_service,
    kpi_service,
    live_service,
    metrics_service,
    node_service,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api", tags=["état courant"])


def _one_of(values) -> str:
    """Motif d'énumération ANCRÉ : sans ^…$, pydantic accepte toute chaîne
    qui CONTIENT une valeur permise."""
    return "^(" + "|".join(values) + ")$"


_PERIOD_PATTERN = r"^(1h|6h|24h|3d|7d|30d|90d|1y)$"

# Clé d'alerte ou d'équipement en chemin (`zabbix:1042`).
ResourceKey = Annotated[str, Path(min_length=1, max_length=300)]


def scope_params(
    region: str | None = Query(None, max_length=200),
    province: str | None = Query(None, max_length=200),
    site: str | None = Query(None, max_length=200),
    search: str | None = Query(None, max_length=200),
    organisation: str | None = Query(None, max_length=200),
    node_type: str | None = Query(None, max_length=100),
) -> dict:
    """Périmètre commun à tous les écrans : la barre de filtres unique
    (région › province › site, organisation, type — AM-30)."""
    return {
        "region": region, "province": province, "site": site, "search": search,
        "organisation": organisation, "node_type": node_type,
    }


Scope = Annotated[dict, Depends(scope_params)]


def _unavailable(exc: live_service.SnapshotUnavailable) -> HTTPException:
    """503 et non 500 : ce n'est pas un défaut du backend mais une chaîne de
    collecte interrompue. Le détail technique va au journal, pas à l'écran :
    il décrit l'infrastructure interne."""
    logger.warning("Instantané indisponible : %s", exc.detail)
    return HTTPException(
        status_code=503,
        detail={
            "error": "snapshot_unavailable",
            "message": "Données momentanément indisponibles. Réessayer dans quelques minutes.",
        },
    )


# ---------------------------------------------------------------------------
# Synthèses
# ---------------------------------------------------------------------------
@router.get("/overview")
async def overview(
    region: str | None = Query(None, max_length=200),
    province: str | None = Query(None, max_length=200),
    site: str | None = Query(None, max_length=200),
    search: str | None = Query(None, max_length=200),
    organisation: str | None = Query(None, max_length=200),
    node_type: str | None = Query(None, max_length=100),
    # Fenêtre du MTTA des alertes (journal) : la période de la barre.
    mtta_days: int = Query(30, ge=1, le=365),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Tuiles du haut de page : le parc, les alertes, la fraîcheur — sur le
    périmètre demandé (tout le parc par défaut)."""
    try:
        return await kpi_service.live_summary(
            db, region, province, site, search, organisation, node_type, mtta_days=mtta_days
        )
    except live_service.SnapshotUnavailable as exc:
        raise _unavailable(exc) from exc


@router.get("/sites")
async def sites(
    scope: Scope,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Synthèse par site du périmètre, du plus dégradé au plus sain."""
    try:
        nodes, alerts, _incidents = await geo_service.scoped(db, **scope)
        return await live_service.sites_summary(nodes, alerts)
    except live_service.SnapshotUnavailable as exc:
        raise _unavailable(exc) from exc


@router.get("/organisations")
async def organisations(
    scope: Scope,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Disponibilité par organisation (ministère, structure) du périmètre."""
    try:
        nodes, _alerts, _incidents = await geo_service.scoped(db, **scope)
        return await live_service.summarise_organisations(nodes)
    except live_service.SnapshotUnavailable as exc:
        raise _unavailable(exc) from exc


@router.get("/alerts/by-severity")
async def alerts_by_severity(
    scope: Scope,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    try:
        return await kpi_service.alerts_by_severity((await geo_service.scoped(db, **scope))[1])
    except live_service.SnapshotUnavailable as exc:
        raise _unavailable(exc) from exc


@router.get("/alerts/by-tool")
async def alerts_by_tool(
    scope: Scope,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    try:
        return await kpi_service.alerts_by_tool((await geo_service.scoped(db, **scope))[1])
    except live_service.SnapshotUnavailable as exc:
        raise _unavailable(exc) from exc


@router.get("/alerts/ages")
async def alert_ages(
    scope: Scope,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    try:
        return await kpi_service.alert_ages((await geo_service.scoped(db, **scope))[1])
    except live_service.SnapshotUnavailable as exc:
        raise _unavailable(exc) from exc


@router.get("/alerts/hour-distribution")
async def hour_distribution(
    scope: Scope,
    hours: int | None = Query(None, ge=1, le=8760),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Heure d'apparition des alertes actives apparues dans les `hours`
    dernières heures (toutes si absent)."""
    try:
        return await kpi_service.hour_distribution(
            (await geo_service.scoped(db, **scope))[1], hours
        )
    except live_service.SnapshotUnavailable as exc:
        raise _unavailable(exc) from exc


# ---------------------------------------------------------------------------
# Alertes
# ---------------------------------------------------------------------------
@router.get("/alerts")
async def list_alerts(
    severity: str | None = Query(None, pattern=_one_of(SEVERITIES)),
    kind: str | None = Query(
        None, pattern="^(technical|itsm_ticket)$"
    ),
    tool: str | None = Query(None, max_length=100),
    region: str | None = Query(None, max_length=200),
    province: str | None = Query(None, max_length=200),
    site: str | None = Query(None, max_length=150),
    search: str | None = Query(None, max_length=200),
    organisation: str | None = Query(None, max_length=200),
    node_type: str | None = Query(None, max_length=100),
    acknowledged: bool | None = None,
    confirmed: bool | None = None,
    include_maintenance: bool = True,
    limit: int = Query(500, ge=1, le=5000),
    current_user: User = Depends(get_current_user),
):
    try:
        return await alerts_service.list_alerts(
            severity=severity,
            tool=tool,
            kind=kind,
            region=region,
            province=province,
            site=site,
            search=search,
            organisation=organisation,
            node_type=node_type,
            acknowledged=acknowledged,
            confirmed=confirmed,
            include_maintenance=include_maintenance,
            limit=limit,
        )
    except live_service.SnapshotUnavailable as exc:
        raise _unavailable(exc) from exc


@router.get("/alerts/{alert_key:path}")
async def get_alert(
    alert_key: ResourceKey,
    current_user: User = Depends(get_current_user),
):
    """Fiche d'une alerte active.

    `:path` sur le paramètre parce qu'une clé d'alerte contient un
    deux-points (`zabbix:1042`) — sans lui, FastAPI n'accepterait que la
    partie avant le séparateur et la route serait introuvable.
    """
    try:
        alert = await alerts_service.get_alert(alert_key)
    except live_service.SnapshotUnavailable as exc:
        raise _unavailable(exc) from exc
    if alert is None:
        raise HTTPException(404, "Alerte inconnue ou close à la source.")
    return alert


# ---------------------------------------------------------------------------
# Équipements
# ---------------------------------------------------------------------------
@router.get("/nodes")
async def list_nodes(
    state: str | None = Query(None, pattern=_one_of(NODE_STATES)),
    region: str | None = Query(None, max_length=200),
    province: str | None = Query(None, max_length=200),
    site: str | None = Query(None, max_length=150),
    tool: str | None = Query(None, max_length=100),
    search: str | None = Query(None, max_length=200),
    organisation: str | None = Query(None, max_length=200),
    node_type: str | None = Query(None, max_length=100),
    sort: str = Query("state", pattern=r"^(state|name|site|alerts|tools)$"),
    limit: int = Query(200, ge=1, le=2000),
    offset: int = Query(0, ge=0),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    try:
        return await node_service.list_nodes(
            db, state=state, region=region, province=province, site=site,
            tool=tool, search=search,
            organisation=organisation, node_type=node_type,
            sort=sort, limit=limit, offset=offset,
        )
    except live_service.SnapshotUnavailable as exc:
        raise _unavailable(exc) from exc


@router.get("/nodes/states")
async def node_states(
    scope: Scope,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    try:
        return await node_service.state_counts(db, (await geo_service.scoped(db, **scope))[0])
    except live_service.SnapshotUnavailable as exc:
        raise _unavailable(exc) from exc


@router.get("/nodes/supervision")
async def node_supervision(
    scope: Scope,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Couverture de supervision du périmètre, au total et par site."""
    try:
        return await node_service.supervision_coverage(
            (await geo_service.scoped(db, **scope))[0]
        )
    except live_service.SnapshotUnavailable as exc:
        raise _unavailable(exc) from exc


@router.get("/nodes/coverage")
async def node_coverage(
    scope: Scope,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Couverture par outil, et nombre d'équipements vus par un seul.

    Ce dernier chiffre est le plus utile : un équipement vu par un seul
    outil est un point de rupture — si cet outil tombe, on le perd de vue
    sans que rien ne le signale.
    """
    try:
        return await node_service.coverage_by_tool((await geo_service.scoped(db, **scope))[0])
    except live_service.SnapshotUnavailable as exc:
        raise _unavailable(exc) from exc


@router.get("/nodes/{node_id:path}/metrics")
async def node_metrics(
    node_id: ResourceKey,
    metric: str | None = Query(None, pattern=_one_of(METRIC_TYPES)),
    period: str = Query("24h", pattern=_PERIOD_PATTERN),
    current_user: User = Depends(get_current_user),
):
    """Courbes d'un équipement — INTERROGE L'OUTIL SOURCE.

    C'est la seule famille de routes qui sorte du cache : elle demande la
    série à Zabbix ou Centreon, puis la met en cache Redis pour que les
    consultations suivantes ne repartent pas vers la production. Ne jamais
    la placer sur un écran qui se rafraîchit tout seul.
    """
    try:
        if metric:
            return await metrics_service.node_series(node_id, metric, period)
        return await metrics_service.node_all_series(node_id, period)
    except live_service.SnapshotUnavailable as exc:
        raise _unavailable(exc) from exc
    except history_service.HistoryUnavailable as exc:
        logger.warning("Historique %s indisponible : %s", exc.tool, exc.detail)
        raise HTTPException(
            status_code=502,
            detail={
                "error": "source_unavailable",
                "tool": exc.tool,
                # Le message brut de l'outil (adresse, erreur réseau) reste au
                # journal : il décrit l'infrastructure.
                "message": f"L'outil {exc.tool} n'a pas répondu. Réessayer plus tard.",
            },
        ) from exc


@router.get("/nodes/{node_id:path}/metrics-latest")
async def node_latest_metrics(
    node_id: ResourceKey,
    current_user: User = Depends(get_current_user),
):
    """Dernières valeurs de toutes les métriques via une lecture groupée."""
    try:
        return await metrics_service.node_latest(node_id)
    except live_service.SnapshotUnavailable as exc:
        raise _unavailable(exc) from exc


@router.get("/nodes/{node_id:path}")
async def get_node(
    node_id: ResourceKey,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    try:
        node = await node_service.get_node(db, node_id)
    except live_service.SnapshotUnavailable as exc:
        raise _unavailable(exc) from exc
    if node is None:
        raise HTTPException(404, "Équipement inconnu de l'instantané courant.")
    return node


# ---------------------------------------------------------------------------
# Réseau
# ---------------------------------------------------------------------------
@router.get("/trend/live")
async def live_trend(
    scope: Scope,
    current_user: User = Depends(get_current_user),
):
    """Mini-courbes des tuiles : l'état du périmètre à chaque cycle de
    collecte des dernières 24 h. Tenu pour le réseau, les régions et les
    provinces ; un site se lit sur sa province (`level` le dit)."""
    region, province = scope.get("region"), scope.get("province")
    level, place = (
        ("province", province) if province
        else ("region", region) if region
        else ("network", None)
    )
    points = []
    for point in await live_service.get_trend():
        bucket = (
            point.get("g")
            if level == "network"
            else (point.get("p" if level == "province" else "r") or {}).get(place)
        )
        if not bucket:
            continue
        points.append(
            {
                "at": point["at"],
                "availability_pct": bucket.get("av"),
                "nodes": bucket.get("n"),
                "nodes_down": bucket.get("down"),
                "nodes_up": bucket.get("up"),
                "nodes_degraded": bucket.get("deg"),
                # Anciens points : « sil » (muet) avant la fusion dans « inconnu ».
                "nodes_unknown": bucket.get("unk", bucket.get("sil")),
                "nodes_maintenance": bucket.get("mnt"),
                "alerts": bucket.get("al"),
                "alerts_critical": bucket.get("cr"),
                "incidents": bucket.get("inc"),
            }
        )
    return {
        "level": level,
        "place": place,
        "approximate": bool(scope.get("site") or scope.get("search")),
        "points": points,
    }


@router.get("/network/snapshot")
async def network_snapshot(
    scope: Scope,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    try:
        nodes, alerts, _incidents = await geo_service.scoped(db, **scope)
        return await metrics_service.network_snapshot(db, nodes, alerts)
    except live_service.SnapshotUnavailable as exc:
        raise _unavailable(exc) from exc


@router.get("/network/down")
async def network_down(
    scope: Scope,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    try:
        return await metrics_service.nodes_down(db, (await geo_service.scoped(db, **scope))[0])
    except live_service.SnapshotUnavailable as exc:
        raise _unavailable(exc) from exc


@router.get("/network/top")
async def network_top(
    scope: Scope,
    limit: int = Query(10, ge=1, le=100),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    try:
        return await metrics_service.top_nodes(
            limit, db, (await geo_service.scoped(db, **scope))[0]
        )
    except live_service.SnapshotUnavailable as exc:
        raise _unavailable(exc) from exc


@router.get("/network/series")
async def network_series(
    # Mesures des outils, et mesures calculées par le NOC (gigue, utilisation).
    metric: str = Query("latency_ms", pattern=_one_of((*METRIC_TYPES, *DERIVED_METRICS))),
    period: str = Query("24h", pattern=_PERIOD_PATTERN),
    sample: int = Query(12, ge=1, le=50),
    previous: bool = Query(False, description="Période précédente de même durée"),
    region: str | None = Query(None, max_length=200),
    province: str | None = Query(None, max_length=200),
    site: str | None = Query(None, max_length=150),
    search: str | None = Query(None, max_length=200),
    organisation: str | None = Query(None, max_length=200),
    node_type: str | None = Query(None, max_length=100),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Courbe agrégée du réseau, sur un ÉCHANTILLON d'équipements.

    Le paramètre `sample` est plafonné volontairement : interroger tout le
    parc produirait autant d'appels vers les outils sources qu'il y a
    d'équipements, ce que cette architecture existe précisément pour éviter.
    La réponse indique sur combien d'équipements la courbe porte.
    """
    try:
        nodes, _alerts, _incidents = await geo_service.scoped(
            db,
            region=region,
            province=province,
            site=site,
            search=search,
            organisation=organisation,
            node_type=node_type,
        )
        return await metrics_service.network_series(
            metric,
            period,
            sample,
            None,
            organisation,
            node_type,
            nodes=nodes,
            previous=previous,
        )
    except live_service.SnapshotUnavailable as exc:
        raise _unavailable(exc) from exc


@router.get("/network/links")
async def network_links(
    scope: Scope,
    limit: int = Query(20, ge=1, le=200),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """Top des liens dégradés à l'instant (AM-36) : liens surveillés hors
    service, puis équipements dont les liens sont les plus chargés."""
    try:
        nodes, _alerts, _incidents = await geo_service.scoped(db, **scope)
        return metrics_service.degraded_links(nodes, await live_service.get_latest(), limit)
    except live_service.SnapshotUnavailable as exc:
        raise _unavailable(exc) from exc


# ---------------------------------------------------------------------------
# Interopérabilité
# ---------------------------------------------------------------------------
@router.get("/kpi/catalog")
async def kpi_catalog(
    scope: Scope,
    hours: int = Query(24, ge=1, le=8760),
    ids: str | None = Query(None, max_length=400, pattern=r"^KPI-\d{2}(,KPI-\d{2})*$"),
    db: Session = Depends(get_db),
    current_user: User = Depends(require_role("directeur", "chef_noc", "technicien")),
):
    """Les 29 KPI du référentiel : fiche, valeur ou raison de l'indisponibilité."""
    from app.services import kpi_catalog as catalog

    return await catalog.evaluate(db, scope, hours, ids.split(",") if ids else None)


@router.get("/interop/status")
async def interop_status(
    current_user: User = Depends(get_current_user),
):
    """État de la chaîne de collecte. Reste servi même quand tout le reste
    ne l'est plus — c'est précisément à ce moment qu'on en a besoin."""
    # Tous les profils voient quelle source manque ; le message brut, non.
    return await interop_service.status(current_user.role)


@router.get("/interop/merge")
async def interop_merge(
    current_user: User = Depends(require_role("directeur", "chef_noc", "technicien")),
):
    return await interop_service.merge_report()
