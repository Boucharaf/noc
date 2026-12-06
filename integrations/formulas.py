"""
Formules des indicateurs — SEULE définition, pour le collecteur et le backend.

  parc en service  = NORMAL ÷ supervisés × 100            (KPI-02, instantané)
  disponibilité    = temps où il répond ÷ temps mesuré × 100   (KPI-01, durée)
  supervisés       = normal + perturbé + hors service      (AM-29)

Non supervisés (inconnu) et maintenance ne sont dans aucun dénominateur. Sans
dénominateur, le résultat est None (« non évaluable »), jamais 0.
"""
from __future__ import annotations

import os
from datetime import datetime, timezone

SUPERVISED_STATES = ("up", "degraded", "down")

# KPI-17 : orange au-delà de deux intervalles, rouge au-delà de cinq.
# KPI-27 : au-delà de deux, l'état n'est plus démontré.
LATE_INTERVALS = 2
EXPIRED_INTERVALS = 5


def ratio_pct(part: float, whole: float, digits: int = 2) -> float | None:
    return round(100.0 * part / whole, digits) if whole else None


def supervised_count(by_state: dict) -> int:
    return sum(by_state.get(state) or 0 for state in SUPERVISED_STATES)


def unsupervised_count(by_state: dict) -> int:
    return (by_state.get("unknown") or 0) + (by_state.get("silent") or 0)


def in_service_pct(by_state: dict) -> float | None:
    """Parc en service à l'instant."""
    return ratio_pct(by_state.get("up") or 0, supervised_count(by_state))


def responding(up: float, degraded: float) -> float:
    """Un équipement perturbé répond : son temps est du temps UP."""
    return up + degraded


def availability_pct(responding_s: float, measured_s: float, digits: int = 3) -> float | None:
    return ratio_pct(responding_s, measured_s, digits)


def zone_state(down: int, critical: int | None, supervised: int) -> str:
    """INC-18 : couleur d'une zone = son pire état."""
    if down or critical:
        return "critical"
    return "rated" if supervised else "unsupervised"


# -- fraîcheur ---------------------------------------------------------------
def _seconds(name: str, default: int) -> int:
    try:
        return max(0, int(os.getenv(name, "").strip() or default))
    except ValueError:
        return default


def measure_interval_s(check_interval_s: float | None = None) -> float:
    """Intervalle RÉEL entre deux mesures visibles par le NOC.

    La période de contrôle de l'équipement quand l'outil la publie, sinon
    DEFAULT_CHECK_INTERVAL_S ; jamais moins que la cadence de collecte.
    """
    declared = check_interval_s or _seconds("DEFAULT_CHECK_INTERVAL_S", 300)
    return max(declared, _seconds("COLLECT_INTERVAL_S", 300))


def freshness(age_s: float | None, interval_s: float) -> str:
    """« fresh », « late » (orange), « expired » (rouge), « never »."""
    if age_s is None:
        return "never"
    if age_s <= LATE_INTERVALS * interval_s:
        return "fresh"
    return "late" if age_s <= EXPIRED_INTERVALS * interval_s else "expired"


def age_s(stamp: datetime | str | None) -> float | None:
    if not stamp:
        return None
    if isinstance(stamp, str):
        try:
            stamp = datetime.fromisoformat(stamp.replace("Z", "+00:00"))
        except ValueError:
            return None
    if stamp.tzinfo is None:
        stamp = stamp.replace(tzinfo=timezone.utc)
    return max(0.0, (datetime.now(timezone.utc) - stamp).total_seconds())


def confirmed_state(state: str, measured_at: datetime | None,
                    check_interval_s: float | None = None) -> str:
    """« silent » si l'état repose sur une mesure de plus de deux intervalles.

    Sans date de mesure (l'outil n'en publie pas), l'état de l'outil est
    conservé ; la maintenance est déclarée, pas mesurée.
    """
    if measured_at is None or state not in SUPERVISED_STATES:
        return state
    level = freshness(age_s(measured_at), measure_interval_s(check_interval_s))
    return state if level == "fresh" else "silent"
