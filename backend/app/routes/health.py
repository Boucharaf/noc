"""
Sonde de santé.

Vérifie les TROIS dépendances réelles du backend, et dans cet ordre
d'importance :

  redis      — l'instantané. Sans lui, aucun écran « maintenant » ne
               fonctionne. C'est la dépendance critique.
  collecteur — Redis peut répondre alors que le collecteur est mort : les
               clés expirent au bout de trois cycles et le tableau de bord
               s'éteint. Un backend « vivant » devant un instantané périmé
               est inutile, et la sonde doit le dire.
  base       — les comptes, les objectifs SLA, le journal d'audit. Sa perte
               empêche de se connecter, mais l'affichage temps réel
               continue de fonctionner : c'est une dégradation, pas une
               panne totale.

Deux informations de plus, pour la supervision du NOC par Zabbix
(monitoring/zabbix/) — jamais bloquantes :

  sources        — outils sources en échec au dernier cycle ;
  notifications  — envois en attente de nouvelle tentative, et envois
                   abandonnés sur 24 h (personne n'a été prévenu).

La distinction `degraded` / `error` suit cette hiérarchie, et c'est elle qui
décide si le conteneur est retiré du répartiteur de charge.
"""
from __future__ import annotations

import logging

from fastapi import APIRouter, Depends, HTTPException, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.config import COLLECT_INTERVAL_S, NOTIFICATIONS_ENABLED
from app.db.redis_client import redis_sync
from app.db.session import get_db
from app.services import live_service

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api", tags=["santé"])
_optional_bearer = HTTPBearer(auto_error=False)


def _authenticated(credentials: HTTPAuthorizationCredentials | None) -> bool:
    """Jeton d'accès valide ? Le DÉTAIL des contrôles (outils en panne, état
    du schéma, file des notifications) ne se montre qu'à un utilisateur
    connecté, ou à la sonde qui présente INTERNAL_API_KEY : publié à tous, il
    décrivait l'intérieur du système à n'importe quel visiteur. Le verdict
    global et le code HTTP, eux, restent publics : ce sont eux que lisent les sondes."""
    if credentials is None:
        return False
    import hmac

    from app.core.config import INTERNAL_API_KEY
    from app.services.auth_service import decode_access_token

    # Sonde de supervision (Zabbix de l'agence) : la clé de service.
    if INTERNAL_API_KEY and hmac.compare_digest(
        credentials.credentials.encode(), INTERNAL_API_KEY.encode()
    ):
        return True

    try:
        decode_access_token(credentials.credentials)
    except HTTPException:
        return False
    return True


# Cette route est PUBLIQUE (sondes, répartiteur) pour son verdict ; le détail
# n'est rendu qu'avec un jeton valide (_authenticated). Le texte d'une exception —
# nom d'hôte et utilisateur de la base, adresse interne de Redis — part donc
# dans les journaux, jamais dans la réponse.


@router.get("/health")
async def health(
    response: Response,
    db: Session = Depends(get_db),
    credentials: HTTPAuthorizationCredentials | None = Depends(_optional_bearer),
):
    checks: dict = {}

    # -- Redis ------------------------------------------------------------
    try:
        redis_sync.ping()
        checks["redis"] = {"status": "ok"}
    except Exception as exc:  # noqa: BLE001
        logger.warning("Santé : Redis injoignable (%s)", exc)
        checks["redis"] = {"status": "error", "detail": "Redis injoignable."}

    # -- Collecteur -------------------------------------------------------
    try:
        age = await live_service.snapshot_age_s()
        if age is None:
            checks["collector"] = {
                "status": "error",
                "detail": (
                    "Aucun instantané. Le collecteur ne publie plus depuis au "
                    f"moins {COLLECT_INTERVAL_S * 3} s, ou n'a jamais démarré."
                ),
            }
        elif age > COLLECT_INTERVAL_S * 2:
            checks["collector"] = {
                "status": "degraded",
                "age_s": round(age),
                "detail": f"Instantané vieux de {round(age)} s.",
            }
        else:
            checks["collector"] = {"status": "ok", "age_s": round(age)}
    except Exception as exc:  # noqa: BLE001
        logger.warning("Santé : instantané illisible (%s)", exc)
        checks["collector"] = {"status": "error", "detail": "Instantané illisible."}

    # -- Base -------------------------------------------------------------
    try:
        db.execute(text("SELECT 1"))
        # La présence des tables confirme que backend/sql/schema.sql a été
        # appliqué. Sans elles, la connexion elle-même échouerait à la
        # première requête, avec un message PostgreSQL peu lisible.
        tables = db.execute(
            text(
                """
                SELECT count(*) FROM information_schema.tables
                WHERE table_name IN ('noc_user', 'ops_audit_log', 'kpi_daily')
                """
            )
        ).scalar()
        checks["database"] = (
            {"status": "ok"}
            if tables == 3
            else {
                "status": "degraded",
                "detail": (
                    "Schéma incomplet — appliquer backend/sql/schema.sql sur la base du NOC."
                ),
            }
        )
    except Exception as exc:  # noqa: BLE001
        logger.warning("Santé : base du NOC injoignable (%s)", exc)
        checks["database"] = {"status": "error", "detail": "Base du NOC injoignable."}

    # -- Outils sources --------------------------------------------------
    # Une source en panne ne rend pas le NOC inutilisable (ses dernières
    # données restent affichées, marquées périmées) : « degraded », jamais
    # « error ». Noms des outils seulement — leurs messages d'erreur, qui
    # peuvent citer une adresse interne, restent sur l'écran Collecte ETL.
    try:
        meta = await live_service.get_meta()
        # Une source arrêtée répond mais ne livre plus rien : même verdict que
        # l'en-tête et l'écran Collecte ETL.
        stopped = {
            tool
            for tool, streams in (meta.get("source_data") or {}).items()
            if ((streams or {}).get("nodes") or {}).get("data_until")
        }
        failed = sorted(set(meta.get("tools_failed") or []) | stopped)
        checks["sources"] = {
            "status": "degraded" if failed else "ok",
            "ok": len(meta.get("tools_ok") or []),
            "failed": len(failed),
            "failed_tools": failed,
        }
    except live_service.SnapshotUnavailable:
        checks["sources"] = {"status": "unknown", "detail": "Aucun instantané."}
    except Exception as exc:  # noqa: BLE001
        logger.warning("Santé : état des sources illisible (%s)", exc)
        checks["sources"] = {"status": "unknown", "detail": "État des sources illisible."}

    # -- Notifications ----------------------------------------------------
    # Un envoi abandonné (après toutes ses tentatives) est une alerte grave
    # dont personne n'a été prévenu : la supervision du NOC doit le voir.
    if NOTIFICATIONS_ENABLED:
        try:
            from app.services.notification_service import retry_status

            status = retry_status()
            checks["notifications"] = {
                "status": "degraded" if status["abandoned_24h"] else "ok",
                **status,
            }
        except Exception as exc:  # noqa: BLE001
            logger.warning("Santé : file des notifications illisible (%s)", exc)
            checks["notifications"] = {
                "status": "unknown",
                "detail": "File des notifications illisible.",
            }
    else:
        checks["notifications"] = {"status": "disabled"}

    if any(c.get("status") == "error" for c in checks.values()):
        overall = "error"
        # 503 et non 200 : c'est ce code qui fait retirer le conteneur du
        # répartiteur. Répondre 200 sur un backend incapable de servir la
        # moindre donnée le laisserait recevoir du trafic.
        response.status_code = 503
    elif any(c.get("status") == "degraded" for c in checks.values()):
        overall = "degraded"
    else:
        overall = "ok"

    if not _authenticated(credentials):
        return {"status": overall}
    return {"status": overall, "checks": checks}


@router.get("/health/live")
def liveness():
    """Vivacité seule — le processus répond-il ?

    Séparée de `/health` pour la sonde de redémarrage de l'orchestrateur :
    redémarrer le backend parce que Redis est tombé n'arrangerait rien et
    ferait perdre les sessions en cours.
    """
    return {"status": "ok"}
