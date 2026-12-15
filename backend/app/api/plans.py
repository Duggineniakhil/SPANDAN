import uuid

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app import mechanics as mech
from app.approval.decision import DecisionError, decide, withdraw_for_change
from app.approval.sweep import sweep
from app.config import get_settings
from app.db import get_db
from app.events import plan_in_background, too_many_agent_runs
from app.feedback import FeedbackError, job_view
from app.models import PLAN_STATES, Message, Owner, Plan
from app.schemas import DecisionIn, DecisionOut, JobOut, MessageOut, PlanOut, ReplanIn, SweepOut

router = APIRouter(tags=["approval"])


@router.get("/plans/{plan_id}", response_model=PlanOut)
def get_plan(plan_id: uuid.UUID, db: Session = Depends(get_db)) -> Plan:
    plan = db.get(Plan, plan_id)
    if plan is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Plan not found")
    return plan


@router.post("/plans/{plan_id}/decision", response_model=DecisionOut)
def plan_decision(plan_id: uuid.UUID, body: DecisionIn, background: BackgroundTasks,
                  db: Session = Depends(get_db)) -> DecisionOut:
    """Owner approves or rejects. Accepted only from the owner's registered number (403 otherwise),
    only while the plan is pending and not expired (409). Approval runs the sandbox executor."""
    try:
        outcome = decide(db, plan_id, decision=body.decision, channel=body.channel,
                         from_phone=body.from_phone, transcript=body.transcript)
    except DecisionError as e:
        raise HTTPException(e.status, e.message)
    ex = outcome.execution
    if ex and ex.replan and get_settings().agent_auto_plan:
        background.add_task(plan_in_background, outcome.plan.event_id)
    return DecisionOut(plan=PlanOut.model_validate(outcome.plan), executed=ex.executed if ex else None,
                       reason=ex.reason if ex else None, job_id=ex.job_id if ex else None,
                       replanning=bool(ex and ex.replan))


@router.post("/plans/{plan_id}/replan", response_model=PlanOut)
def replan(plan_id: uuid.UUID, body: ReplanIn, background: BackgroundTasks, db: Session = Depends(get_db)) -> Plan:
    """'Ask for a different plan': the owner withdraws this pending plan (its slot is freed) and the agent plans
    again. Only from the owner's number; 409 if not pending; 429 after 5 agent runs on the alert in an hour."""
    plan = db.get(Plan, plan_id)
    if plan is not None and too_many_agent_runs(db, plan.event_id):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS,
                            "Already tried several times in the last hour. Say yes or no to this plan, or try later.")
    try:
        plan = withdraw_for_change(db, plan_id, channel="tap", from_phone=body.from_phone, request=None,
                                   transcript="")
    except DecisionError as e:
        raise HTTPException(e.status, e.message)
    background.add_task(plan_in_background, plan.event_id)
    return plan


def _end_visit(db: Session, background: BackgroundTasks, job_id: uuid.UUID, *, no_show: bool) -> JobOut:
    try:
        job, event_id = mech.owner_end_visit(db, job_id, no_show=no_show)
    except FeedbackError as e:
        raise HTTPException(e.status, e.message)
    if get_settings().agent_auto_plan:
        background.add_task(plan_in_background, event_id)
    return JobOut(**job_view(db, job))


@router.post("/jobs/{job_id}/no-show", response_model=JobOut)
def job_no_show(job_id: uuid.UUID, background: BackgroundTasks, db: Session = Depends(get_db)) -> JobOut:
    """Main phone or admin: 'the mechanic did not come'. Only once the visit time has passed (else 409). The job
    becomes no_show, the part hold is released, the alert gets a new plan, and this mechanic is not offered it again."""
    return _end_visit(db, background, job_id, no_show=True)


@router.post("/jobs/{job_id}/cancel", response_model=JobOut)
def job_cancel(job_id: uuid.UUID, background: BackgroundTasks, db: Session = Depends(get_db)) -> JobOut:
    """Main phone or admin: cancel a booked visit before it happens and before the machine was checked (else 409).
    The job becomes cancelled, the slot and part hold are released, the alert gets a new plan."""
    return _end_visit(db, background, job_id, no_show=False)


@router.get("/owners/{owner_id}/plans", response_model=list[PlanOut])
def owner_plans(owner_id: uuid.UUID, state: str | None = None, db: Session = Depends(get_db)) -> list[Plan]:
    if db.get(Owner, owner_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Owner not found")
    if state is not None and state not in PLAN_STATES:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, f"state must be one of {list(PLAN_STATES)}")
    stmt = select(Plan).where(Plan.owner_id == owner_id)
    if state:
        stmt = stmt.where(Plan.state == state)
    return list(db.scalars(stmt.order_by(Plan.created_at.desc()).limit(50)))


@router.get("/owners/{owner_id}/messages", response_model=list[MessageOut])
def owner_messages(owner_id: uuid.UUID, db: Session = Depends(get_db)) -> list[Message]:
    if db.get(Owner, owner_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Owner not found")
    return list(db.scalars(select(Message).where(Message.to_kind == "owner", Message.to_id == owner_id)
                           .order_by(Message.created_at.desc()).limit(50)))


@router.post("/approval/sweep", response_model=SweepOut)
def run_sweep(db: Session = Depends(get_db)) -> SweepOut:
    """Send due 24 h reminders and expire plans past 48 h now (the app also does this on a timer)."""
    r = sweep(db)
    return SweepOut(reminded=r.reminded, expired=r.expired)
