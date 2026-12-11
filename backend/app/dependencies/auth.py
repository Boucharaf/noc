"""Dépendances FastAPI d'authentification et d'autorisation.

C'est ici que vit le vrai contrôle d'accès. Le RBAC du frontend
(frontend/src/api/permissions.js) n'est que du confort d'interface :
sans ces dépendances appliquées à chaque route sensible, un rôle à
faibles privilèges pourrait appeler ces routes directement en HTTP.
"""
import hmac

from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.orm import Session

from app.core import session_store
from app.core.config import INTERNAL_API_KEY
from app.db.session import get_db
from app.models import User
from app.services import audit_service
from app.services.auth_service import decode_access_token

bearer_scheme = HTTPBearer(auto_error=True)
internal_bearer_scheme = HTTPBearer(auto_error=False)


# Seules routes ouvertes avec un mot de passe provisoire : se lire et le changer.
_PROVISIONAL_PATHS = {"/api/auth/me", "/api/auth/me/password", "/api/auth/me/first-login"}


def get_current_user(
    request: Request,
    credentials: HTTPAuthorizationCredentials = Depends(bearer_scheme),
    db: Session = Depends(get_db),
) -> User:
    payload = decode_access_token(credentials.credentials)

    user = (
        db.query(User)
        .filter(User.id == int(payload["sub"]), User.is_active.is_(True))
        .first()
    )
    if not user:
        raise HTTPException(status_code=401, detail="Compte introuvable ou désactivé.")

    # Le rôle vient toujours de la ligne en base, jamais du seul JWT : si
    # un compte est rétrogradé en cours de session, son jeton d'accès
    # encore valide ne doit pas continuer à porter l'ancien rôle.
    if payload.get("role") != user.role:
        raise HTTPException(status_code=401, detail="Rôle modifié, reconnexion nécessaire.")

    # Mot de passe réinitialisé, sessions coupées : les jetons émis avant ne
    # doivent plus rien ouvrir, même s'ils n'ont pas encore expiré.
    if session_store.is_access_token_revoked(user.id, payload.get("iat")):
        raise HTTPException(status_code=401, detail="Session révoquée, reconnexion nécessaire.")

    # Identifiants provisoires : seules la lecture de son compte et la route
    # de changement restent ouvertes. Un compte dont l'IDENTIFIANT doit aussi
    # changer (Chef NOC à sa création) ne passe que par /me/first-login, qui
    # change les deux d'un coup : changer le seul mot de passe le laisserait
    # avec un identifiant connu d'un tiers.
    if user.must_change_username:
        allowed = request.url.path == "/api/auth/me/first-login" or (
            request.url.path == "/api/auth/me" and request.method == "GET"
        )
        if not allowed:
            raise HTTPException(
                status_code=403,
                detail={
                    "error": "credentials_change_required",
                    "message": (
                        "Première connexion : changez votre identifiant et votre mot de passe."
                    ),
                },
            )
    elif user.must_change_password and not (
        request.url.path in _PROVISIONAL_PATHS
        and (request.method == "GET" or request.url.path.endswith("/password"))
    ):
        raise HTTPException(
            status_code=403,
            detail={
                "error": "password_change_required",
                "message": "Mot de passe provisoire : changez-le avant de continuer.",
            },
        )

    return user


def require_role(*allowed_roles: str):
    """Usage : Depends(require_role("directeur", "chef_noc"))"""

    def _check(
        request: Request,
        current_user: User = Depends(get_current_user),
        db: Session = Depends(get_db),
    ) -> User:
        if current_user.role not in allowed_roles:
            role = current_user.role
            audit_service.record(
                db,
                "access.denied",
                actor=current_user,
                target=f"{request.method} {request.url.path}"[:200],
                request=request,
            )
            raise HTTPException(
                status_code=403,
                detail=f"Le rôle « {role} » n'a pas accès à cette action.",
            )
        return current_user

    return _check


def require_internal_key(
    credentials: HTTPAuthorizationCredentials | None = Depends(internal_bearer_scheme),
) -> None:
    """Garde des routes /api/internal/*, appelées par l'ETL.

    Ces routes ne sont jamais appelées par un utilisateur connecté : la
    référence est la clé statique INTERNAL_API_KEY, pas un JWT. Sans clé
    configurée, la route répond 503 plutôt que de s'ouvrir.
    """
    if not INTERNAL_API_KEY:
        raise HTTPException(
            status_code=503,
            detail="Intégration interne non configurée (INTERNAL_API_KEY absente).",
        )
    # Comparaison à temps constant : `!=` s'arrête au premier caractère
    # différent, et la durée de la réponse renseignerait sur la clé.
    if credentials is None or not hmac.compare_digest(
        credentials.credentials.encode(), INTERNAL_API_KEY.encode()
    ):
        raise HTTPException(status_code=401, detail="Clé interne invalide.")
