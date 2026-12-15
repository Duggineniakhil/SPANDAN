"""Anomaly events: opened by the phone or by the server rule, then diagnosed and handed to the agent."""
import logging
import uuid
from datetime import datetime, timedelta, timezone

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.analytics.worker import diagnose_event
from app.audit import audit
from app.config import get_settings
from app.approval.messages import fault_text, notify_owner
from app.models import AnomalyEvent, AuditLog, Diagnosis, Machine, Owner, Plan, Telemetry

log = logging.getLogger(__name__)
PLAN_RUNS_MAX = 5  # agent runs per alert per hour (automatic, "find a plan again", "ask for a different plan")
PLAN_RUNS_WINDOW = timedelta(hours=1)

OPEN_STATUSES = ("open", "diagnosed", "planned")


def open_event(db: Session, machine: Machine, started_at: datetime, peak_score: float | None, source: str) -> tuple[AnomalyEvent, bool]:
    """Return the machine's open event (updating its peak) or create and diagnose a new one."""
    # One lock per machine: with no event yet there is no row to lock, and two calls would both insert.
    db.execute(select(Machine.id).where(Machine.id == machine.id).with_for_update(key_share=True))
    existing = db.scalars(
        select(AnomalyEvent).where(AnomalyEvent.machine_id == machine.id, AnomalyEvent.status.in_(OPEN_STATUSES))
        .order_by(AnomalyEvent.started_at.desc()).with_for_update(key_share=True)  # NO KEY UPDATE: the planner's quote inserts hold KEY SHARE
    ).first()
    if existing:
        if peak_score is not None and (existing.peak_score is None or peak_score > existing.peak_score):
            existing.peak_score = peak_score
        return existing, False

    event = AnomalyEvent(id=uuid.uuid4(), machine_id=machine.id, started_at=started_at, peak_score=peak_score, source=source)
    db.add(event)
    machine.state = "alert"
    db.flush()
    audit(db, actor="device" if source == "phone" else "system", action="anomaly_event_opened",
          entity="anomaly_event", entity_id=event.id, details={"source": source, "peak_score": peak_score})

    diagnosis = diagnose_event(db, machine, event)
    event.status = "diagnosed"
    audit(db, actor="system", action="event_diagnosed", entity="anomaly_event", entity_id=event.id,
          details={"faults": diagnosis.faults, "rul_status": diagnosis.rul_status})
    # Tell the owner now (app, Telegram, SMS, email); the repair plan follows in its own message.
    owner = db.get(Owner, machine.owner_id)
    top = (diagnosis.faults or [{}])[0].get("fault", "unknown")
    notify_owner(db, owner, "alert", event_id=event.id, once=True, machine=machine.name,
                 fault=fault_text(top, owner.language))
    return event, True


def rediagnose_if_unclear(db: Session, machine: Machine) -> AnomalyEvent | None:
    """An early alert often comes before the fault has a clear signature (the detector reacts to any
    change; the rules need the fault's own frequencies). While the open alert is still "unknown" and
    unplanned, fresh alert windows are diagnosed again. Returns the event if the fault is now clear."""
    event = db.scalars(select(AnomalyEvent).where(AnomalyEvent.machine_id == machine.id,
                                                  AnomalyEvent.status == "diagnosed")
                       .order_by(AnomalyEvent.started_at.desc()).with_for_update(key_share=True)).first()
    if event is None:
        return None
    last = db.scalars(select(Diagnosis).where(Diagnosis.event_id == event.id)
                      .order_by(Diagnosis.created_at.desc())).first()
    planned = db.scalar(select(Plan.id).where(Plan.event_id == event.id,
                                              Plan.state.in_(("draft", "pending", "approved", "executed"))))
    if planned or (last and last.faults and last.faults[0]["fault"] != "unknown"):
        return None
    diagnosis = diagnose_event(db, machine, event)
    top = diagnosis.faults[0]
    audit(db, actor="system", action="event_rediagnosed", entity="anomaly_event", entity_id=event.id,
          details={"faults": diagnosis.faults, "rul_status": diagnosis.rul_status})
    return event if top["fault"] != "unknown" else None


def check_server_rule(db: Session, machine: Machine) -> tuple[AnomalyEvent, bool] | None:
    """Backup alert: the last N scored readings are all above the machine's threshold."""
    if machine.state != "monitoring" or machine.anomaly_threshold is None:
        return None
    n = get_settings().server_alert_consecutive
    rows = db.execute(
        select(Telemetry.ts, Telemetry.anomaly_score).where(Telemetry.machine_id == machine.id)
        .order_by(Telemetry.ts.desc()).limit(n)
    ).all()
    if len(rows) < n or any(r.anomaly_score is None or r.anomaly_score <= machine.anomaly_threshold for r in rows):
        return None
    return open_event(db, machine, rows[-1].ts, max(r.anomaly_score for r in rows), source="server")


def plan_in_background(event_id: uuid.UUID, owner_request: str | None = None) -> None:
    """Run the coordinator agent for an event in its own DB session (FastAPI background task),
    then pre-generate the new plan's voice note."""
    from app.agent.planner import run_planner
    from app.db import SessionLocal

    with SessionLocal() as db:
        try:
            result = run_planner(db, event_id, owner_request=owner_request)
        except Exception:  # never let a background failure go unnoticed
            log.exception("planner crashed for event %s", event_id)
            db.rollback()
            audit(db, actor="system", action="agent_crashed", entity="anomaly_event", entity_id=event_id)
            db.commit()
            return
    if result.plan_id is not None:
        # TTS as soon as the rules accept the plan, so the note is ready when the owner opens it
        from app.voice.notes import prepare_note_in_background

        prepare_note_in_background(result.plan_id)


def too_many_agent_runs(db: Session, event_id: uuid.UUID) -> bool:
    """The owner can ask again from the app: cap the agent's runs so taps can't burn LLM credits."""
    since = datetime.now(timezone.utc) - PLAN_RUNS_WINDOW
    runs = db.scalar(select(func.count()).select_from(AuditLog).where(
        AuditLog.entity_id == event_id, AuditLog.action.in_(("agent_started", "agent_unavailable", "agent_skipped")),
        AuditLog.ts >= since)) or 0
    return runs >= PLAN_RUNS_MAX
