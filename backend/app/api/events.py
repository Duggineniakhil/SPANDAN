import uuid
from datetime import UTC, datetime

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Response, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.agent.tools import FAULT_SKILL, _km
from app.config import get_settings
from app.api.machines import ensure_active
from app.db import get_db
from app.approval.decision import DecisionError
from app.approval.visit import book_visit
from app.events import OPEN_STATUSES, open_event, plan_in_background, too_many_agent_runs
from app.feedback import event_jobs
from app.matching import rank_for_event
from app.models import AnomalyEvent, Diagnosis, Machine, Mechanic, Owner, Plan
from app.schemas import (AnomalyEventDetail, AnomalyEventIn, AnomalyEventOut, BookVisitIn, DecisionOut,
                         DiagnosisOut, JobOut, MechanicContactOut, MechanicMatchOut, PlannerResultOut, PlanOut)

router = APIRouter(prefix="/events", tags=["events"])


@router.post("/anomaly", response_model=AnomalyEventOut)
def report_anomaly(body: AnomalyEventIn, response: Response, background: BackgroundTasks,
                   db: Session = Depends(get_db)) -> AnomalyEvent:
    """Phone reports a confirmed anomaly. Returns the open event if one already exists (200),
    otherwise creates, diagnoses and (if enabled) plans it (201)."""
    machine = db.get(Machine, body.machine_id)
    if machine is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Machine not found")
    ensure_active(machine)
    event, created = open_event(db, machine, body.started_at, body.peak_score, source="phone")
    db.commit()
    if created:
        response.status_code = status.HTTP_201_CREATED
        if get_settings().agent_auto_plan:
            background.add_task(plan_in_background, event.id)
    return event


@router.get("", response_model=list[AnomalyEventOut])
def list_events(machine_id: uuid.UUID, open_only: bool = False, db: Session = Depends(get_db)) -> list[AnomalyEvent]:
    stmt = select(AnomalyEvent).where(AnomalyEvent.machine_id == machine_id)
    if open_only:
        stmt = stmt.where(AnomalyEvent.status.in_(OPEN_STATUSES))
    return list(db.scalars(stmt.order_by(AnomalyEvent.started_at.desc()).limit(50)))


@router.get("/{event_id}", response_model=AnomalyEventDetail)
def get_event(event_id: uuid.UUID, db: Session = Depends(get_db)) -> AnomalyEventDetail:
    event = db.get(AnomalyEvent, event_id)
    if event is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Event not found")
    diagnosis = db.scalars(select(Diagnosis).where(Diagnosis.event_id == event_id)
                           .order_by(Diagnosis.created_at.desc())).first()
    plans = db.scalars(select(Plan).where(Plan.event_id == event_id).order_by(Plan.created_at.desc())).all()
    detail = AnomalyEventDetail.model_validate(event)
    detail.diagnosis = DiagnosisOut.model_validate(diagnosis) if diagnosis else None
    detail.plans = [PlanOut.model_validate(p) for p in plans]
    detail.jobs = [JobOut(**j) for j in event_jobs(db, event_id)]
    return detail


@router.post("/{event_id}/plan", response_model=PlannerResultOut)
def plan_event(event_id: uuid.UUID, db: Session = Depends(get_db)) -> PlannerResultOut:
    """Run the coordinator agent now (synchronous; can take up to the agent timeout)."""
    from app.agent.planner import run_planner

    event = db.get(AnomalyEvent, event_id)
    if event is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Event not found")
    if db.get(Machine, event.machine_id).removed_at is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "This machine was removed")
    if too_many_agent_runs(db, event_id):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS,
                            "Already tried several times in the last hour. Choose a mechanic from the list, "
                            "or try later.")
    return PlannerResultOut(**run_planner(db, event_id).__dict__)


@router.get("/{event_id}/mechanics", response_model=list[MechanicContactOut])
def mechanics_to_call(event_id: uuid.UUID, limit: int = Query(3, ge=1, le=10),
                      db: Session = Depends(get_db)) -> list[MechanicContactOut]:
    """Nearby mechanics with the skill this alert needs (any mechanic for an unclear cause), nearest first.
    For the owner to call directly when the agent could not make a plan. Nothing is booked."""
    event = db.get(AnomalyEvent, event_id)
    if event is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Event not found")
    machine = db.get(Machine, event.machine_id)
    owner = db.get(Owner, machine.owner_id)
    diag = db.scalars(select(Diagnosis).where(Diagnosis.event_id == event.id)
                      .order_by(Diagnosis.created_at.desc())).first()
    fault = diag.faults[0]["fault"] if diag and diag.faults else None
    skill = FAULT_SKILL.get(fault)  # None (unclear cause): anyone can inspect
    from app.matching import declined_for

    declined = declined_for(db, event.id)  # who said no (or never answered) is not suggested again
    rows = []
    for m in db.scalars(select(Mechanic).where(Mechanic.status == "active", Mechanic.available.is_(True))):
        if (skill and skill not in m.skills) or m.id in declined:
            continue
        rows.append(MechanicContactOut(id=m.id, name=m.name, phone=m.phone, skills=m.skills, rate_inr=m.rate_inr,
                                       distance_km=_km(owner.lat, owner.lng, m.lat, m.lng)))
    rows.sort(key=lambda r: (r.distance_km is None, r.distance_km or 0, r.rate_inr))
    return rows[:limit]


@router.get("/{event_id}/mechanic-matches", response_model=list[MechanicMatchOut])
def mechanic_matches(event_id: uuid.UUID, limit: int = Query(5, ge=1, le=20),
                     db: Session = Depends(get_db)) -> list[dict]:
    """Mechanics ranked for this alert (rules, app/matching.py): skill, area, free slot before the deadline,
    within the owner's spending limit; scored by rating, distance, earliest slot, price and reliability.
    Each comes with short reasons. Nothing is booked."""
    event = db.get(AnomalyEvent, event_id)
    if event is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Event not found")
    return rank_for_event(db, event, datetime.now(UTC))[:limit]


@router.post("/{event_id}/book-mechanic", response_model=DecisionOut)
def book_mechanic(event_id: uuid.UUID, body: BookVisitIn, db: Session = Depends(get_db)) -> DecisionOut:
    """No plan from the agent: the owner picked a mechanic. Books their earliest free slot for an inspection
    visit (no part). Only from the owner's registered number; 409 if the alert already has a plan."""
    try:
        plan, ex = book_visit(db, event_id, body.mechanic_id, from_phone=body.from_phone)
    except DecisionError as e:
        raise HTTPException(e.status, e.message)
    return DecisionOut(plan=PlanOut.model_validate(plan), executed=ex.executed, reason=ex.reason, job_id=ex.job_id)
