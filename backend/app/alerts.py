"""Owner alerts that come from silence, not from vibration: a sensor that stopped sending, and power cuts.

Both use the normal owner message path (app, Telegram, SMS/WhatsApp, email), so they are never sent twice:
each alert leaves an audit row (the marker) in the same transaction as its message.
"""
import asyncio
import logging
import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.analytics.runlog import summarize
from app.approval.messages import fmt_when, notify_owner
from app.audit import audit
from app.config import Settings, get_settings
from app.models import AuditLog, Machine, Owner, RunLogRecord, Telemetry

log = logging.getLogger(__name__)
POWER_CUT_MIN = 5                    # shorter cuts are not worth a message
POWER_CUT_MAX_AGE = timedelta(hours=24)  # a phone back after days must not flood the owner with old cuts


def _iso(t: datetime) -> str:
    return t.astimezone(UTC).isoformat()


def _last(db: Session, machine_id: uuid.UUID, action: str) -> AuditLog | None:
    return db.scalar(select(AuditLog).where(AuditLog.entity == "machine", AuditLog.entity_id == machine_id,
                                            AuditLog.action == action).order_by(AuditLog.id.desc()).limit(1))


def last_heard(db: Session, machine_id: uuid.UUID) -> datetime | None:
    """Latest time the server received anything from this machine's sensor (server clock, so a wrong sensor
    clock cannot hide a silence): a reading or a run-log record."""
    times = (db.scalar(select(func.max(Telemetry.received_at)).where(Telemetry.machine_id == machine_id)),
             db.scalar(select(func.max(RunLogRecord.received_at)).where(RunLogRecord.machine_id == machine_id)))
    return max((t for t in times if t), default=None)


def check_silent(db: Session, machine: Machine, owner: Owner, now: datetime, minutes: int) -> bool:
    """One 'sensor_silent' message per silence; one 'sensor_back' when data returns. Adds to the session."""
    heard = last_heard(db, machine.id)
    if heard is None:  # never sent anything: not a silence, just not set up yet
        return False
    alerted = _last(db, machine.id, "sensor_silent_alerted")
    if now - heard >= timedelta(minutes=minutes):
        last_minute = db.scalar(select(RunLogRecord.running).where(RunLogRecord.machine_id == machine.id)
                                .order_by(RunLogRecord.received_at.desc(), RunLogRecord.seq.desc()).limit(1))
        if last_minute is False:  # motor was stopped when it went quiet: mill closed for the night, not a fault
            return False
        if alerted and alerted.details["last_heard"] == _iso(heard):
            return False  # already told for this silence
        silent_min = int((now - heard).total_seconds() // 60)
        notify_owner(db, owner, "sensor_silent", machine=machine.name, minutes=silent_min)
        audit(db, actor="system", action="sensor_silent_alerted", entity="machine", entity_id=machine.id,
              details={"last_heard": _iso(heard), "minutes": silent_min})
        return True
    if alerted and alerted.details["last_heard"] != _iso(heard):  # data is back since that alert
        back = _last(db, machine.id, "sensor_back_sent")
        if back is None or back.details["silent_since"] != alerted.details["last_heard"]:
            notify_owner(db, owner, "sensor_back", machine=machine.name)
            audit(db, actor="system", action="sensor_back_sent", entity="machine", entity_id=machine.id,
                  details={"silent_since": alerted.details["last_heard"]})
            return True
    return False


def run_alerts(db: Session, now: datetime | None = None, settings: Settings | None = None) -> int:
    """One tick: silent-sensor check for every machine in monitoring. Commits per machine. Returns messages made."""
    s, now = settings or get_settings(), now or datetime.now(UTC)
    made = 0
    for mid in db.scalars(select(Machine.id).where(Machine.state == "monitoring", Machine.removed_at.is_(None))).all():
        try:
            # locked, so two workers never alert for the same machine
            machine = db.scalar(select(Machine).where(Machine.id == mid, Machine.state == "monitoring")
                                .with_for_update(skip_locked=True))
            if machine is not None:
                made += check_silent(db, machine, db.get(Owner, machine.owner_id), now, s.silent_alert_minutes)
            db.commit()
        except Exception:
            log.exception("alert check failed for machine %s", mid)
            db.rollback()
    return made


def alert_power_cuts(db: Session, machine: Machine, now: datetime | None = None) -> int:
    """After a run-log upload: one 'power_cut' message for each new cut of POWER_CUT_MIN minutes or more that ended
    in the last day. Adds to the session; the caller commits. Returns messages made."""
    now = now or datetime.now(UTC)
    owner = db.get(Owner, machine.owner_id)
    since = now - timedelta(days=4)  # the record before a cut is the day before at most
    records = db.scalars(select(RunLogRecord).where(RunLogRecord.machine_id == machine.id,
                                                    RunLogRecord.ts >= since)).all()
    seen = {a.details["from"] for a in db.scalars(select(AuditLog).where(
        AuditLog.entity == "machine", AuditLog.entity_id == machine.id, AuditLog.action == "power_cut_alerted",
        AuditLog.ts >= since))}
    made = 0
    for day in summarize(records, 4, now)["days"]:
        for cut in day["power_cuts"]:
            start, end = cut["from"], cut["to"]
            if (cut["minutes"] is None or cut["minutes"] < POWER_CUT_MIN or start in seen
                    or now - datetime.fromisoformat(end) > POWER_CUT_MAX_AGE):
                continue
            notify_owner(db, owner, "power_cut", machine=machine.name, minutes=cut["minutes"],
                         **{"from": fmt_when(start, owner.language), "to": fmt_when(end, owner.language)})
            audit(db, actor="system", action="power_cut_alerted", entity="machine", entity_id=machine.id,
                  details={"from": start, "to": end, "minutes": cut["minutes"]})
            seen.add(start)
            made += 1
    return made


async def alert_loop(interval_s: float) -> None:
    """Background loop started by the app (see app.main lifespan)."""
    from app.db import SessionLocal

    while True:
        try:
            def _run() -> int:
                with SessionLocal() as db:
                    return run_alerts(db)
            n = await asyncio.to_thread(_run)
            if n:
                log.info("made %s sensor alert message(s)", n)
        except Exception:
            log.exception("alert loop failed")
        await asyncio.sleep(interval_s)
