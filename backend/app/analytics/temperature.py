"""Motor temperature (DS18B20 on the sensor box): how much hotter than normal the motor runs now.

A hint for the diagnosis and the agent, never a fault on its own: vibration names the fault. Normal = the median
of the readings taken while the machine's current baseline was learned; now = the median of the last few readings.
Same rule as the phone's "running hot" warning (frontend/src/lib/detector.ts HotRule): 15 °C over normal or 80 °C.
"""
from datetime import UTC, datetime, timedelta
from statistics import median

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Machine, Telemetry

HOT_RISE_C = 15.0
HOT_ABS_C = 80.0
RECENT = timedelta(minutes=30)
RECENT_READINGS = 5


def temperature_context(db: Session, machine: Machine, now: datetime | None = None) -> dict | None:
    """{"normal_c", "now_c", "rise_c", "hot"} or None when the box has no temperature probe (no readings)."""
    now = now or datetime.now(UTC)
    recent = list(db.scalars(
        select(Telemetry.temperature_c).where(Telemetry.machine_id == machine.id, Telemetry.temperature_c.is_not(None),
                                              Telemetry.ts >= now - RECENT)
        .order_by(Telemetry.ts.desc()).limit(RECENT_READINGS)))
    if not recent:
        return None
    normal = None
    if machine.baseline_started_at and machine.baseline_done_at:
        learned = list(db.scalars(
            select(Telemetry.temperature_c).where(
                Telemetry.machine_id == machine.id, Telemetry.temperature_c.is_not(None),
                Telemetry.ts >= machine.baseline_started_at, Telemetry.ts <= machine.baseline_done_at)))
        normal = round(median(learned), 1) if learned else None
    now_c = round(median(recent), 1)
    rise = round(now_c - normal, 1) if normal is not None else None
    hot = now_c >= HOT_ABS_C or (rise is not None and rise >= HOT_RISE_C)
    return {"normal_c": normal, "now_c": now_c, "rise_c": rise, "hot": hot}


def temperature_note(ctx: dict | None, top_fault: str) -> str | None:
    """One line for the diagnosis evidence when the motor runs hot; None otherwise."""
    if not ctx or not ctx["hot"]:
        return None
    how = f"{ctx['rise_c']:.0f} °C hotter than normal ({ctx['now_c']:.0f} °C)" if ctx["rise_c"] is not None \
        else f"at {ctx['now_c']:.0f} °C"
    if top_fault.startswith("bearing"):
        return f"Motor {how}: fits a bearing running dry or failing."
    return f"Motor {how}: also check the load (overload, jammed feed) and the cooling (vents blocked by flour dust)."
