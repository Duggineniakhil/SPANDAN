import logging
import uuid
from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func, literal_column, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.alerts import alert_power_cuts
from app.analytics.runlog import IST, summarize
from app.audit import audit
from app.config import get_settings
from app.api.machines import ensure_active
from app.db import get_db
from app.models import Machine, RunLogRecord
from app.schemas import RunLogBatch, RunLogResult

log = logging.getLogger(__name__)
router = APIRouter(prefix="/machines", tags=["run-log"])


@router.post("/{machine_id}/run-log", response_model=RunLogResult)
def upload_run_log(machine_id: uuid.UUID, batch: RunLogBatch, db: Session = Depends(get_db)) -> RunLogResult:
    """Idempotent upload of the sensor's own minute log. A resend may fill a ts that was null (nothing else changes)."""
    machine = db.get(Machine, machine_id)
    if machine is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Machine not found")
    ensure_active(machine)
    latest_ok = datetime.now(UTC) + timedelta(minutes=get_settings().max_future_skew_minutes)
    if any(r.ts and r.ts > latest_ok for r in batch.records):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "timestamp_in_future")

    unique: dict[int, dict] = {}  # same seq twice in one call: keep the one with a ts
    for r in batch.records:
        if r.seq not in unique or (unique[r.seq]["ts"] is None and r.ts is not None):
            unique[r.seq] = {**r.model_dump(), "machine_id": machine_id, "sensor_id": batch.sensor_id}
    stmt = insert(RunLogRecord).values(list(unique.values()))
    stmt = stmt.on_conflict_do_update(
        constraint="uq_run_log_seq", set_={"ts": stmt.excluded.ts},
        where=RunLogRecord.ts.is_(None) & stmt.excluded.ts.is_not(None),
    ).returning(literal_column("xmax = 0"))
    accepted = sum(1 for (inserted,) in db.execute(stmt).all() if inserted)
    duplicates = len(batch.records) - accepted
    audit(db, actor="device", action="run_log_upload", entity="machine", entity_id=machine_id,
          details={"sensor_id": batch.sensor_id, "accepted": accepted, "duplicates": duplicates})
    if accepted or any(r.ts for r in batch.records):  # a resend may fill a ts that makes a cut known
        try:
            with db.begin_nested():  # an alert problem must never lose the upload
                alert_power_cuts(db, machine)
        except Exception:
            log.exception("power cut alert failed for machine %s", machine_id)
    db.commit()
    return RunLogResult(accepted=accepted, duplicates=duplicates)


@router.get("/{machine_id}/run-hours")
def run_hours(machine_id: uuid.UUID, days: int = Query(7, ge=1, le=31), db: Session = Depends(get_db)) -> dict:
    if db.get(Machine, machine_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Machine not found")
    now = datetime.now(UTC)
    first_day = now.astimezone(IST).date() - timedelta(days=days - 1)
    since = datetime.combine(first_day, datetime.min.time(), tzinfo=IST) - timedelta(days=1)  # +1 day: previous record of a cut
    records = db.scalars(
        select(RunLogRecord).where(RunLogRecord.machine_id == machine_id,
                                   or_(RunLogRecord.ts.is_(None), RunLogRecord.ts >= since))
    ).all()
    last = db.scalar(select(func.max(RunLogRecord.ts)).where(RunLogRecord.machine_id == machine_id))
    return summarize(records, days, now, last)
