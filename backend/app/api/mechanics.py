"""Sandbox mechanic screen: the booked mechanic's jobs and Accept. Admin token only, until mechanics get their own
login: a device token belongs to an owner, and an owner must never accept a job on the mechanic's behalf."""
import uuid

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app.db import get_db
from app.feedback import FeedbackError
from app.mechanics import accept_job, inspect_job, mechanic_jobs, mechanic_list
from app.schemas import InspectionIn, MechanicJobOut, MechanicOut
from app.security import Principal, authorize

router = APIRouter(tags=["mechanics"])


def _admin(who: Principal = Depends(authorize)) -> None:
    if not who.admin:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Admin token required")


@router.get("/mechanics", response_model=list[MechanicOut], dependencies=[Depends(_admin)])
def list_mechanics(db: Session = Depends(get_db)) -> list[dict]:
    return mechanic_list(db)


@router.get("/mechanics/{mechanic_id}/jobs", response_model=list[MechanicJobOut], dependencies=[Depends(_admin)])
def jobs(mechanic_id: uuid.UUID, db: Session = Depends(get_db)) -> list[dict]:
    """The mechanic's jobs: open ones first (soonest first), with the machine, fault, part to collect and pay."""
    try:
        return mechanic_jobs(db, mechanic_id)
    except FeedbackError as e:
        raise HTTPException(e.status, e.message)


@router.post("/mechanics/{mechanic_id}/jobs/{job_id}/accept", response_model=MechanicJobOut,
             dependencies=[Depends(_admin)])
def accept(mechanic_id: uuid.UUID, job_id: uuid.UUID, db: Session = Depends(get_db)) -> dict:
    """The mechanic confirms a booked job (404 if not theirs, 409 once it is done). Changes nothing the owner
    approved; accepting again keeps the first time."""
    try:
        return accept_job(db, mechanic_id, job_id)
    except FeedbackError as e:
        raise HTTPException(e.status, e.message)


@router.post("/mechanics/{mechanic_id}/jobs/{job_id}/inspection", response_model=MechanicJobOut,
             dependencies=[Depends(_admin)])
def inspection(mechanic_id: uuid.UUID, job_id: uuid.UUID, body: InspectionIn, db: Session = Depends(get_db)) -> dict:
    """After checking the machine: 'Fault confirmed' orders the held part; 'Different problem' cancels it."""
    try:
        return inspect_job(db, mechanic_id, job_id, confirmed=body.confirmed, actual_fault=body.actual_fault)
    except FeedbackError as e:
        raise HTTPException(e.status, e.message)
