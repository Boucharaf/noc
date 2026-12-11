"""
Modèles ORM du NOC.

UN SEUL FICHIER, désormais. L'ancienne séparation entre `warehouse.py`
(tables peuplées par l'ETL, lues ici) et `operations.py` n'a plus lieu
d'être : les tables de l'entrepôt ont disparu avec lui.

L'état courant des équipements et des alertes vit dans l'instantané Redis
(collector/state.py), l'historique chez les outils sources
(backend/app/services/history_service.py). Ne reste ici que ce que le NOC
produit lui-même — voir backend/sql/schema.sql.
"""
from app.models.operations import (
    AlertNotified,
    AuditLog,
    HistAlert,
    HistAlertEvent,
    HistDowntime,
    HistSourceObject,
    HistSourceSync,
    HistState,
    HistToolHealth,
    KpiDaily,
    NocAsset,
    NocAssetEvent,
    NocAssetSource,
    NotificationLog,
    NotificationRetry,
    PushSubscription,
    ReportSnapshot,
    SlaTarget,
    TicketLink,
    User,
)

__all__ = [
    "AlertNotified",
    "AuditLog",
    "HistAlert",
    "HistAlertEvent",
    "HistDowntime",
    "HistSourceObject",
    "HistSourceSync",
    "HistState",
    "HistToolHealth",
    "KpiDaily",
    "NocAsset",
    "NocAssetEvent",
    "NocAssetSource",
    "NotificationLog",
    "NotificationRetry",
    "PushSubscription",
    "ReportSnapshot",
    "TicketLink",
    "SlaTarget",
    "User",
]
