"""Connexion : verrouillage progressif, pas de blocage par un tiers, routes
toutes protégées côté serveur."""
import pytest
from fastapi.routing import APIRoute

from app.core import session_store
from app.routes import auth as auth_routes
from app.services import auth_service
from tests.test_rate_limit import FakeSyncRedis


@pytest.fixture(autouse=True)
def secret(monkeypatch):
    monkeypatch.setattr(auth_service, "JWT_SECRET", "x" * 48)


@pytest.fixture
def redis(monkeypatch):
    fake = FakeSyncRedis()
    monkeypatch.setattr(session_store, "redis_client", fake)
    return fake


def test_lock_doubles_on_each_relapse_and_is_capped(redis, monkeypatch):
    monkeypatch.setattr(session_store, "LOCK_MAX_SECONDS", 3600)
    durations = []
    for _ in range(4):
        for _attempt in range(5):
            lock = session_store.register_failure("t", "awa", 5, 900)
        durations.append(lock)
        redis.delete(next(k for k in redis.values if k.startswith("auth_locked:")))  # expiré
    assert durations == [900, 1800, 3600, 3600]
    session_store.clear_failures("t", "awa")   # un succès efface la récidive
    for _attempt in range(5):
        lock = session_store.register_failure("t", "awa", 5, 900)
    assert lock == 900


def test_a_third_party_cannot_lock_the_holder_on_a_known_device(redis):
    device = auth_service.device_id(auth_service.create_device_token(), 180)
    attacker = auth_routes._login_scopes("198.51.100.7", "chef")
    for _ in range(200):
        auth_routes._record_failure(attacker)
    holder = auth_routes._login_scopes("10.0.0.5", "chef", device)
    assert auth_routes._lock_remaining(attacker) > 0
    assert auth_routes._lock_remaining(holder) == 0
    # Depuis un nouveau poste, la protection du compte reste active.
    assert auth_routes._lock_remaining(auth_routes._login_scopes("10.0.0.6", "chef")) > 0


def test_a_forged_device_cookie_gives_no_bypass(redis):
    token = auth_service.create_device_token()
    assert auth_service.device_id(token, 180)
    assert auth_service.device_id(token[:-1] + ("0" if token[-1] != "0" else "1"), 180) is None
    assert (
        auth_service.device_id("a.b.c", 180) is None and auth_service.device_id(None, 180) is None
    )


def api_routes(app):
    """Routes de l'application, à plat, avec leur chemin complet.

    FastAPI 0.165 range chaque `include_router` dans un `_IncludedRouter` :
    `app.routes` ne contient alors plus les APIRoute elles-mêmes, et un
    parcours naïf ne verrait aucune route — un contrôle qui passerait à vide.
    Renvoie des couples (chemin, route, dépendances ajoutées à l'inclusion).
    """

    def walk(routes, prefix="", extra=()):
        for route in routes:
            if isinstance(route, APIRoute):
                yield prefix + route.path, route, extra
                continue
            original = getattr(route, "original_router", None)
            if original is not None:
                context = getattr(route, "include_context", None)
                yield from walk(
                    original.routes,
                    prefix + (getattr(context, "prefix", "") or ""),
                    extra + tuple(getattr(context, "dependencies", None) or ()),
                )

    return list(walk(app.routes))


def test_every_api_route_is_protected_server_side():
    """Une route sans dépendance d'authentification doit être PUBLIQUE par
    choix, et figurer dans cette liste."""
    from app.main import app

    public = {
        "/api/health",
        "/api/health/live",
        "/api/auth/support",
        "/api/auth/lock-status",
        "/api/auth/login",
        "/api/auth/pin-login",
        "/api/auth/refresh",
        "/api/auth/logout",
        "/api/auth/password-reset/request",
        "/api/auth/password-reset/confirm",
        "/api/auth/pin-reset/request",
        "/api/auth/pin-reset/confirm",
    }
    guards = {"get_current_user", "_check", "require_internal_key"}

    def names(dependant):
        yield getattr(dependant.call, "__name__", "")
        for sub in dependant.dependencies:
            yield from names(sub)

    routes = [
        (path, route, extra) for path, route, extra in api_routes(app) if path.startswith("/api/")
    ]
    # Garde-fou : un parcours qui ne trouve rien ne prouve rien.
    assert len(routes) > 50, f"seulement {len(routes)} routes /api/ trouvées"
    unprotected = sorted(
        path
        for path, route, extra in routes
        if path not in public
        and not guards
        & (set(names(route.dependant)) | {getattr(dep.dependency, "__name__", "") for dep in extra})
    )
    assert unprotected == []
