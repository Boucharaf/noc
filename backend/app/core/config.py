"""
Configuration du backend NOC.

TROIS SOURCES DE DONNÉES, ET UNE SEULE VARIABLE PAR SOURCE :

  REDIS_URL          — l'instantané publié par le collecteur, et le cache
                       d'historique. C'est de LOIN le chemin le plus
                       fréquenté : tous les écrans « maintenant » n'en
                       sortent pas.
  NOC_DATABASE_URL   — la petite base PostgreSQL des données propres au
                       NOC (comptes, acquittements, maintenances, agrégats
                       journaliers). Voir backend/sql/schema.sql.
  <OUTIL>_API_URL    — les outils sources, interrogés à la demande pour
                       l'historique (integrations/config.py).

L'ancienne variable NOC_WAREHOUSE_DSN reste acceptée en repli pour ne pas
casser un déploiement existant, mais elle ne désigne plus un entrepôt : la
base ne contient plus ni métriques ni faits. Voir ARCHITECTURE.md.
"""
import os

# Réexporté : routes et services l'importent depuis la configuration.
from integrations.models import METRIC_TYPES  # noqa: F401


def _bool(name: str, default: bool = False) -> bool:
    return os.getenv(name, str(default)).strip().lower() in ("1", "true", "yes", "on")


def _csv(name: str, default: str = "") -> list[str]:
    return [item.strip() for item in os.getenv(name, default).split(",") if item.strip()]


LOG_LEVEL = os.getenv("LOG_LEVEL", "INFO")


# ---------------------------------------------------------------------------
# Base de données du NOC
# ---------------------------------------------------------------------------
def _database_url() -> str:
    for name in ("NOC_DATABASE_URL", "NOC_WAREHOUSE_DSN"):
        value = os.getenv(name)
        if value:
            return value
    from urllib.parse import quote_plus

    user = quote_plus(os.getenv("POSTGRES_USER", "noc"))
    password = quote_plus(os.getenv("POSTGRES_PASSWORD", "noc"))
    host = os.getenv("POSTGRES_HOST", "postgres")
    port = os.getenv("POSTGRES_PORT", "5432")
    name = os.getenv("POSTGRES_DB", "noc")
    return f"postgresql://{user}:{password}@{host}:{port}/{name}"


DATABASE_URL = _database_url()

# Un pool modeste : la base ne sert plus le chemin chaud du tableau de bord,
# seulement les écritures d'exploitation et les agrégats. Dimensionner à
# trente connexions comme l'ancien entrepôt reviendrait à réserver de la
# mémoire côté PostgreSQL pour des connexions qui resteraient inactives.
DB_POOL_SIZE = int(os.getenv("DB_POOL_SIZE", "5"))
DB_MAX_OVERFLOW = int(os.getenv("DB_MAX_OVERFLOW", "10"))


# ---------------------------------------------------------------------------
# Redis — instantané et cache
# ---------------------------------------------------------------------------
REDIS_URL = os.getenv("REDIS_URL", "redis://localhost:6379/0")

# DOIT valoir la même chose que pour le collecteur : c'est cette valeur qui
# fixe la durée de vie des clés d'instantané (trois cycles). Si le backend
# la croit plus courte que le collecteur, il déclarera la collecte
# interrompue alors qu'elle tourne.
COLLECT_INTERVAL_S = int(os.getenv("COLLECT_INTERVAL_S", "300"))
# Mêmes règles que collector/config.py : outils lus moins souvent, et délai
# sans observation au-delà duquel le temps est « non observé ».
COLLECT_SLOW_TOOLS = frozenset(_csv("COLLECT_SLOW_TOOLS", "itop"))
COLLECT_SLOW_INTERVAL_S = max(
    COLLECT_INTERVAL_S, int(os.getenv("COLLECT_SLOW_INTERVAL_S", "300"))
)
OBSERVATION_GAP_S = max(3 * COLLECT_INTERVAL_S, 300)
# Coupures séparées par moins de ce délai = une seule panne (INC-39). Fixe, et
# non « trois cycles » : accélérer la collecte ne doit pas changer le MTBF.
FAILURE_MERGE_S = max(0, int(os.getenv("FAILURE_MERGE_S", "900")))


def _threshold(name: str, default: str) -> tuple[float, float]:
    """« vert,orange » : en dessous de l'orange, c'est rouge."""
    for raw in (os.getenv(name, ""), default):
        try:
            green, orange = (float(item) for item in raw.split(","))
        except ValueError:
            continue
        if 100 >= green >= orange >= 0:
            return green, orange
    raise ValueError(name)


# Seuils de la feuille « KPI NOC référence » (KPI-01, KPI-02), PROPOSÉS par
# l'agence et à valider par la direction. Cœur = équipements d'un de ces
# groupes d'outil (casse ignorée) ; tous les autres sont d'accès.
CORE_GROUPS = frozenset(item.lower() for item in _csv("NOC_CORE_GROUPS", "core"))
AVAILABILITY_THRESHOLDS = {
    "core": _threshold("AVAILABILITY_THRESHOLDS_CORE", "99.9,99"),
    "access": _threshold("AVAILABILITY_THRESHOLDS_ACCESS", "99,97"),
    "fleet": _threshold("FLEET_THRESHOLDS", "98,90"),
}
# Seuils de PERFORMANCE (KPI-19 à KPI-24), « plus haut = pire » : deux bornes
# « orange,rouge » — vert sous l'orange, rouge au-delà du rouge. PROPOSÉS par
# l'agence et à valider par les responsables techniques.
#
# Ils dépendent de la CLASSE DE LIAISON (rôle de l'équipement, normalisé par le
# collecteur) : une latence de 600 ms est normale sur un VSAT géostationnaire
# et alarmante sur de la fibre. Classes : default (fibre, cuivre, LAN), radio
# (faisceau hertzien, PTP), vsat. Les valeurs radio et vsat ci-dessous sont des
# points de départ, à confirmer sur les mesures réelles.
#
# Surcharge : THRESHOLD_<MESURE>[_<CLASSE>]="orange,rouge", par exemple
# THRESHOLD_LATENCY_MS="50,150" ou THRESHOLD_LATENCY_MS_VSAT="700,1000".
LINK_CLASSES = ("default", "radio", "vsat")
_METRIC_BAND_DEFAULTS = {
    "latency_ms": {"default": "50,150", "radio": "80,200", "vsat": "700,1000"},
    "packet_loss_pct": {"default": "0.5,2", "radio": "1,3", "vsat": "1,3"},
    # Gigue : objectif unique < 30 ms (voix, visio) — orange = rouge.
    "jitter_ms": {"default": "30,30", "radio": "30,30", "vsat": "50,50"},
    "bandwidth_util_pct": {"default": "70,85"},
    "cpu_pct": {"default": "80,90"},
    "ram_pct": {"default": "80,90"},
    "disk_pct": {"default": "80,90"},
}


def _band(name: str, default: str) -> tuple[float, float]:
    for raw in (os.getenv(name, ""), default):
        try:
            orange, red = (float(item) for item in raw.split(","))
        except ValueError:
            continue
        if 0 <= orange <= red:
            return orange, red
    raise ValueError(name)


METRIC_BANDS: dict[str, dict[str, tuple[float, float]]] = {}
for _metric, _classes in _METRIC_BAND_DEFAULTS.items():
    _prefix = f"THRESHOLD_{_metric.upper()}"
    _base = _band(_prefix, _classes["default"])
    METRIC_BANDS[_metric] = {
        # Une classe sans valeur propre reprend la valeur par défaut CONFIGURÉE.
        _cls: _base if _cls == "default" else _band(
            f"{_prefix}_{_cls.upper()}", _classes.get(_cls) or f"{_base[0]},{_base[1]}"
        )
        for _cls in LINK_CLASSES
    }

# Rôles d'équipement (collector/curate.py) qui fixent la classe de liaison.
LINK_CLASS_OF_ROLE = {"Faisceau hertzien": "radio", "Terminal VSAT": "vsat"}

# Mesures CALCULÉES par le NOC à partir des mesures des outils (KPI-21, KPI-22).
DERIVED_METRICS = ("jitter_ms", "bandwidth_util_pct")


def link_class(node: dict | None) -> str:
    """Classe de liaison d'un équipement, d'après son rôle normalisé."""
    return LINK_CLASS_OF_ROLE.get((node or {}).get("role") or "", "default")


# Fenêtre de la disponibilité du score Santé réseau (KPI-26), en jours.
HEALTH_AVAILABILITY_DAYS = max(1, int(os.getenv("HEALTH_AVAILABILITY_DAYS", "1")))

# Outils du périmètre, énumérés ici plutôt que déduits des clés Redis
# présentes : un outil configuré dont le collecteur n'a jamais joint l'API
# doit apparaître comme « jamais collecté », pas disparaître de la page
# Interopérabilité.
SUPERVISION_TOOLS = tuple(
    _csv("SUPERVISION_TOOLS", "zabbix,centreon,itop,netxms,nagios,nsp")
)


# ---------------------------------------------------------------------------
# Sécurité
# ---------------------------------------------------------------------------
JWT_SECRET = os.getenv("SECRET_KEY", "")
JWT_ALGORITHM = "HS256"
JWT_EXPIRATION_MINUTES = int(os.getenv("ACCESS_TOKEN_EXPIRE_MINUTES", "30"))
REFRESH_TOKEN_EXPIRATION_DAYS = int(os.getenv("REFRESH_TOKEN_EXPIRATION_DAYS", "7"))

INTERNAL_API_KEY = os.getenv("INTERNAL_API_KEY", "")

# `secure=True` par défaut : c'est le comportement correct derrière le
# reverse proxy TLS. Ne passer à false que pour un développement local servi
# en http:// — sinon le navigateur refuse le cookie et la session tombe au
# bout de trente minutes sans explication.
REFRESH_COOKIE_SECURE = _bool("REFRESH_COOKIE_SECURE", True)
# PIN lié à un POSTE RECONNU (INC-43) : la connexion par PIN n'est acceptée
# que sur un navigateur où un mot de passe a déjà été saisi avec succès
# (cookie signé « noc_device »). Désactivable, durée de validité réglable.
PIN_REQUIRE_KNOWN_DEVICE = _bool("PIN_REQUIRE_KNOWN_DEVICE", True)
PIN_DEVICE_DAYS = int(os.getenv("PIN_DEVICE_DAYS", "180"))

CORS_ORIGINS = _csv("CORS_ORIGINS", "http://localhost,http://localhost:5173")
# Adresse publique de l'interface, pour les liens envoyés par courriel
# (réinitialisation du mot de passe). JAMAIS déduite de l'en-tête Host de la
# requête : un attaquant pourrait y glisser son propre domaine et recevoir
# le jeton. Par défaut, la première origine autorisée.
# CORS_ORIGINS peut être vide (docker-compose le transmet vide par défaut).
NOC_PUBLIC_URL = (
    os.getenv("NOC_PUBLIC_URL", "").strip()
    or next(iter(CORS_ORIGINS), "")
    or "http://localhost"
).rstrip("/")
TRUSTED_PROXY_IPS = frozenset(
    _csv("TRUSTED_PROXY_IPS", "172.31.250.4")
)

RATE_LIMIT_ENABLED = _bool("RATE_LIMIT_ENABLED", True)
RATE_LIMIT_READ_PER_MIN = int(os.getenv("RATE_LIMIT_READ_PER_MIN", "100"))
RATE_LIMIT_WRITE_PER_MIN = int(os.getenv("RATE_LIMIT_WRITE_PER_MIN", "30"))
RATE_LIMIT_USER_READ_PER_MIN = int(os.getenv("RATE_LIMIT_USER_READ_PER_MIN", "300"))
RATE_LIMIT_USER_WRITE_PER_MIN = int(os.getenv("RATE_LIMIT_USER_WRITE_PER_MIN", "90"))

# Verrouillage de la connexion par mot de passe après échecs répétés, sur une
# fenêtre glissante. Voir routes/auth.py::_login_scopes pour les trois
# compteurs et ce que chacun arrête.
LOGIN_MAX_FAILURES_PER_USER = int(os.getenv("LOGIN_MAX_FAILURES_PER_USER", "5"))
LOGIN_MAX_FAILURES_PER_IP = int(os.getenv("LOGIN_MAX_FAILURES_PER_IP", "30"))
LOGIN_LOCK_WINDOW_SECONDS = int(os.getenv("LOGIN_LOCK_WINDOW_SECONDS", "900"))

# Politique des secrets saisis par les utilisateurs. 12 caractères : en deçà,
# un mot de passe humain tombe en ligne malgré le verrouillage dès qu'une
# empreinte fuit. Le PIN à 6 chiffres donne un million de combinaisons, contre
# dix mille à 4 — et il ouvre une session sans identifiant.
PASSWORD_MIN_LENGTH = 12
PASSWORD_MAX_LENGTH = 128
PIN_LENGTH = 6

# /docs, /redoc et /openapi.json. Fermés par défaut : la carte complète de
# l'API n'a pas à être servie à qui atteint le backend.
API_DOCS_ENABLED = _bool("API_DOCS_ENABLED", False)


# ---------------------------------------------------------------------------
# Diffusion temps réel
# ---------------------------------------------------------------------------
# Le backend s'abonne au canal Redis que le collecteur alimente, et
# retransmet vers les navigateurs par WebSocket. Il n'interroge plus aucune
# table : l'ancien « veilleur » qui relisait fact_incident toutes les 30 s
# n'a plus de raison d'être, le collecteur sait déjà ce qui est nouveau.
REALTIME_ENABLED = _bool("REALTIME_ENABLED", True)

# Sévérités normalisées qui déclenchent une notification sortante.
# « info » et « unknown » n'en font jamais partie : réveiller l'astreinte
# pour une alerte dont on n'a pas su lire la gravité est le meilleur moyen
# de faire couper les notifications.
NOTIFY_SEVERITIES = tuple(_csv("NOTIFY_SEVERITIES", "critical,high"))


# ---------------------------------------------------------------------------
# Notifications
# ---------------------------------------------------------------------------
NOTIFICATIONS_ENABLED = _bool("NOTIFICATIONS_ENABLED", False)

# Nouvelles tentatives d'un envoi échoué (serveur SMTP ou passerelle SMS
# indisponible) : espacées de 1, 5, 15, 30 puis 60 minutes, dans la limite
# du nombre de tentatives et de l'âge de l'alerte. Au-delà, l'envoi est
# abandonné et signalé (journal, /api/health) : prévenir trois heures après
# une coupure déjà réparée ferait plus de bruit que de bien.
NOTIFY_RETRY_MAX_ATTEMPTS = max(1, int(os.getenv("NOTIFY_RETRY_MAX_ATTEMPTS", "6")))
NOTIFY_RETRY_MAX_AGE_MIN = max(1, int(os.getenv("NOTIFY_RETRY_MAX_AGE_MIN", "360")))

# Rafale : au-delà de ce nombre de nouvelles alertes graves dans un même
# cycle (retour après une coupure du collecteur, panne d'un cœur de réseau),
# un seul message récapitulatif part au lieu d'un message par alerte.
NOTIFY_BURST_MAX = max(1, int(os.getenv("NOTIFY_BURST_MAX", "10")))

TWILIO_ACCOUNT_SID = os.getenv("TWILIO_ACCOUNT_SID", "")
TWILIO_AUTH_TOKEN = os.getenv("TWILIO_AUTH_TOKEN", "")
TWILIO_API_KEY_SID = os.getenv("TWILIO_API_KEY_SID", "")
TWILIO_API_KEY_SECRET = os.getenv("TWILIO_API_KEY_SECRET", "")
TWILIO_FROM_NUMBER = os.getenv("TWILIO_FROM_NUMBER", "")
TWILIO_CONTENT_SID = os.getenv("TWILIO_CONTENT_SID", "")
NOC_SMS_RECIPIENTS = _csv("NOC_SMS_RECIPIENTS")

SMTP_HOST = os.getenv("SMTP_HOST", "")
SMTP_PORT = int(os.getenv("SMTP_PORT", "587"))
SMTP_USER = os.getenv("SMTP_USER", "")
SMTP_PASSWORD = os.getenv("SMTP_PASSWORD", "")
SMTP_FROM = os.getenv("SMTP_FROM", "noc@anptic.bf")
# STARTTLS : connexion d'abord en clair, chiffrement négocié ensuite (587).
SMTP_USE_TLS = _bool("SMTP_USE_TLS", True)
# TLS implicite (SMTPS, 465) : chiffré dès la connexion. Déduit du port
# quand la variable est vide — un serveur sur 465 ne parle QUE ce mode, et
# y tenter STARTTLS se solde par un délai d'attente sans message clair.
SMTP_USE_SSL = (
    _bool("SMTP_USE_SSL") if os.getenv("SMTP_USE_SSL", "").strip() else SMTP_PORT == 465
)
# À false uniquement pour un relais interne à certificat auto-signé.
SMTP_VERIFY_SSL = _bool("SMTP_VERIFY_SSL", True)
# Listes de diffusion FIXES (astreinte, direction technique). S'y ajoutent
# les comptes abonnés depuis l'interface — voir notification_service.
NOC_EMAIL_RECIPIENTS = _csv("NOC_EMAIL_RECIPIENTS")

DASHBOARD_URL = os.getenv("DASHBOARD_URL", "").rstrip("/")

VAPID_PUBLIC_KEY = os.getenv("VAPID_PUBLIC_KEY", "")
VAPID_PRIVATE_KEY = os.getenv("VAPID_PRIVATE_KEY", "")
VAPID_CLAIMS_EMAIL = os.getenv("VAPID_CLAIMS_EMAIL", "noc@anptic.bf")

# Services de push des navigateurs auxquels le backend accepte d'envoyer. Un
# abonnement est une URL fournie par le client, que le backend appellera :
# sans liste fermée, n'importe quel compte ferait émettre au serveur des
# requêtes vers le réseau interne (Redis, PostgreSQL, outils sources).
# Correspondance sur le domaine et ses sous-domaines.
PUSH_ALLOWED_HOSTS = tuple(
    host.lower()
    for host in _csv(
        "PUSH_ALLOWED_HOSTS",
        "fcm.googleapis.com,updates.push.services.mozilla.com,"
        "notify.windows.com,push.apple.com",
    )
)


# ---------------------------------------------------------------------------
# Rapports
# ---------------------------------------------------------------------------
REPORT_OUTPUT_DIR = os.getenv("REPORT_OUTPUT_DIR", "/reports")
REPORT_ORGANISATION = os.getenv("REPORT_ORGANISATION", "ANPTIC — RESINA")


# ---------------------------------------------------------------------------
# Métier
# ---------------------------------------------------------------------------
VALID_ROLES = ("directeur", "chef_noc", "technicien", "agent_terrain")

# Vocabulaire normalisé, miroir exact de integrations/models.py. Toute
# divergence entre les deux ferait disparaître des alertes des décomptes.
SEVERITIES = ("critical", "high", "medium", "low", "info", "unknown")

# Convention de nommage des équipements (INC-23) : SITE-RÔLE-NN par défaut,
# par exemple « PA-RTR-01 ». Expression régulière, sans tenir compte de la casse.
# Vide (docker-compose la transmet vide par défaut) = la règle par défaut.
# Fin de nom notée \Z plutôt que « $ », que docker-compose interpréterait.
NODE_NAME_PATTERN = (
    os.getenv("NODE_NAME_PATTERN", "").strip() or r"^[A-Z0-9]+-[A-Z0-9]+-\d{2}\Z"
)

# Une alerte active depuis plus longtemps sans être acquittée est « à
# revoir » (INC-13, AM-09) : équipement retiré, jamais remis en service, ou
# alerte oubliée. Elle reste affichée, mais signalée et comptée à part.
ALERT_OBSOLETE_DAYS = int(os.getenv("ALERT_OBSOLETE_DAYS", "30"))
NODE_STATES = ("down", "degraded", "silent", "maintenance", "up", "unknown")

# Heures ouvrées du NOC : sert au KPI « alertes détectées hors heures ».
NOC_BUSINESS_HOURS = (
    int(os.getenv("NOC_HOUR_START", "6")),
    int(os.getenv("NOC_HOUR_END", "21")),
)
TIMEZONE = os.getenv("TZ", "Africa/Ouagadougou")
