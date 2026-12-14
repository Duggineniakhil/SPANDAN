"""Repair feedback endpoints (M2-32, M2-33)."""
import uuid

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.approval.decision import same_number
from app.db import get_db
from app.feedback import (FeedbackError, job_view, log_maintenance, mark_false_alarm, owner_fixed, rate_job,
                          submit_job_card)
from app.models import Machine, MaintenanceRecord, Mechanic
from app.schemas import (
    AnomalyEventOut,
    FalseAlarmIn,
    FalseAlarmOut,
    JobCardIn,
    JobCardOut,
    JobOut,
    MaintenanceIn,
    MaintenanceOut,
    OwnerFixedIn,
    OwnerFixedOut,
    RatingIn,
    RatingOut,
)
from app.security import Principal, authorize

router = APIRouter(tags=["feedback"])


@router.post("/jobs/{job_id}/job-card", response_model=JobCardOut)
def job_card(job_id: uuid.UUID, body: JobCardIn, db: Session = Depends(get_db),
             who: Principal = Depends(authorize)) -> JobCardOut:
    """After the repair: what was actually wrong and what was replaced. Accepted from the booked mechanic's
    or the owner's number (403), once (409). Resolves the alert, stores the label, and puts the machine
    into a new baseline: the phone must learn normal vibration again before it monitors.
    With a mechanic login (only its own job, app/security.py), from_phone must be that mechanic's number."""
    if who.mechanic_id is not None:
        m = db.get(Mechanic, who.mechanic_id)
        if m is None or not same_number(body.from_phone, m.phone):
            raise HTTPException(status.HTTP_403_FORBIDDEN, "A mechanic files the job card from their own number")
    try:
        r = submit_job_card(db, job_id, actual_fault=body.actual_fault, parts_replaced=body.parts_replaced,
                            notes=body.notes, from_phone=body.from_phone)
    except FeedbackError as e:
        raise HTTPException(e.status, e.message)
    return JobCardOut(job=JobOut(**job_view(db, r.job)), event_status=r.event.status, machine_state=r.machine.state,
                      diagnosis_correct=r.diagnosis_correct)


@router.post("/jobs/{job_id}/rating", response_model=RatingOut, status_code=status.HTTP_201_CREATED)
def rating(job_id: uuid.UUID, body: RatingIn, db: Session = Depends(get_db),
           who: Principal = Depends(authorize)) -> RatingOut:
    """The owner rates the mechanic (1-5 stars, tags from a fixed list, a short note): the owner's main phone or
    support, only after the job card is filed (409), once per job (409)."""
    try:
        r = rate_job(db, job_id, stars=body.stars, tags=list(body.tags), note=body.note,
                     actor="operator" if who.admin else "owner")
    except FeedbackError as e:
        raise HTTPException(e.status, e.message)
    return RatingOut(job_id=r.job_id, mechanic_id=r.mechanic_id, stars=r.stars, tags=r.tags, note=r.note,
                     created_at=r.created_at)


@router.post("/alerts/{event_id}/false-alarm", response_model=FalseAlarmOut)
def false_alarm(event_id: uuid.UUID, body: FalseAlarmIn, db: Session = Depends(get_db)) -> FalseAlarmOut:
    """Owner says the alert was wrong. Only from the owner's number (403), only while the alert is open
    and nobody is booked yet (409). Withdraws a pending plan, and raises this machine's threshold by
    5 % per false alarm since its last baseline (max +30 %)."""
    try:
        r = mark_false_alarm(db, event_id, from_phone=body.from_phone, note=body.note)
    except FeedbackError as e:
        raise HTTPException(e.status, e.message)
    m = r.machine
    return FalseAlarmOut(event=AnomalyEventOut.model_validate(r.event), machine_state=m.state,
                         anomaly_threshold=m.anomaly_threshold, threshold_base=m.threshold_base,
                         threshold_raise_pct=round(r.raise_pct * 100, 1), cancelled_plan_id=r.cancelled_plan_id)


@router.post("/alerts/{event_id}/owner-fixed", response_model=OwnerFixedOut)
def owner_fixed_route(event_id: uuid.UUID, body: OwnerFixedIn, db: Session = Depends(get_db)) -> OwnerFixedOut:
    """Owner repaired the machine without a mechanic. Only from the owner's number (403), only while the
    alert is open (409) and nobody is booked (409). Withdraws an unapproved plan, stores what was done and
    the cost, and puts the machine into a new baseline."""
    try:
        event, machine, record, cancelled = owner_fixed(
            db, event_id, from_phone=body.from_phone, problem=body.problem, description=body.description,
            parts=body.parts, cost_inr=body.cost_inr)
    except FeedbackError as e:
        raise HTTPException(e.status, e.message)
    return OwnerFixedOut(event=AnomalyEventOut.model_validate(event), machine_state=machine.state,
                         record=MaintenanceOut.model_validate(record), cancelled_plan_id=cancelled)


@router.post("/machines/{machine_id}/maintenance", response_model=MaintenanceOut, status_code=201)
def add_maintenance(machine_id: uuid.UUID, body: MaintenanceIn, db: Session = Depends(get_db)) -> MaintenanceOut:
    """A repair the owner did with no alert. Owner's number only (403); refused while an alert is open (409)."""
    try:
        _, record = log_maintenance(db, machine_id, from_phone=body.from_phone, problem=body.problem,
                                    description=body.description, parts=body.parts, cost_inr=body.cost_inr,
                                    done_at=body.done_at, relearn=body.relearn)
    except FeedbackError as e:
        raise HTTPException(e.status, e.message)
    return MaintenanceOut.model_validate(record)


@router.get("/machines/{machine_id}/maintenance", response_model=list[MaintenanceOut])
def list_maintenance(machine_id: uuid.UUID, limit: int = Query(20, ge=1, le=200),
                     db: Session = Depends(get_db)) -> list[MaintenanceRecord]:
    """Repairs and service on this machine, newest first."""
    if db.get(Machine, machine_id) is None:
        raise HTTPException(404, "Machine not found")
    return list(db.scalars(select(MaintenanceRecord).where(MaintenanceRecord.machine_id == machine_id)
                           .order_by(MaintenanceRecord.done_at.desc(), MaintenanceRecord.created_at.desc())
                           .limit(limit)))
