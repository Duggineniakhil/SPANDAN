"""Reminder and expiry sweep (M2-16): reminder after 24 h without a reply, expiry at 48 h.
Never auto-approves: silence means no action."""
import asyncio
import logging
from dataclasses import dataclass, field
from datetime import datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.approval.decision import expire
from app.approval.messages import fmt_when, notify_owner, plan_values
from app.approval.state import now_utc
from app.audit import audit
from app.config import get_settings
from app.models import AnomalyEvent, Job, Mechanic, MechanicSlot, Message, Owner, Plan

log = logging.getLogger(__name__)
REMIND_AFTER = timedelta(hours=24)
VISIT_CHECK_AFTER = timedelta(hours=2)


@dataclass
class SweepResult:
    reminded: int = 0
    expired: int = 0
    no_reply: int = 0
    replan: list = field(default_factory=list)  # events whose booked mechanic never answered


def sweep(db: Session, now: datetime | None = None) -> SweepResult:
    now = now or now_utc()
    result = SweepResult()
    ids = db.execute(select(Plan.id, Plan.event_id).where(Plan.state == "pending").order_by(Plan.created_at)).all()
    db.rollback()  # end the read transaction; each plan below is its own small transaction
    for plan_id, event_id in ids:
        try:
            # Lock order is event, then plan, then slot: the same as decide() and feedback.py, so no deadlock.
            # skip_locked: an alert being decided right now is left for the next sweep.
            if db.scalars(select(AnomalyEvent.id).where(AnomalyEvent.id == event_id)
                          .with_for_update(skip_locked=True, key_share=True)).first() is None:
                db.rollback()
                continue
            plan = db.scalars(select(Plan).where(Plan.id == plan_id, Plan.state == "pending")
                              .with_for_update(skip_locked=True).execution_options(populate_existing=True)).first()
            if plan is None:
                db.rollback()
                continue
            owner = db.get(Owner, plan.owner_id)
            if plan.expires_at is not None and now >= plan.expires_at:
                expire(db, plan, owner)
                done = "expired"
            elif plan.reminded_at is None and now >= plan.created_at + REMIND_AFTER:
                plan.reminded_at = now
                notify_owner(db, owner, "reminder", plan=plan, **plan_values(plan, owner.language))
                audit(db, actor="system", action="plan_reminder_sent", entity="plan", entity_id=plan.id,
                      details={"expires_at": plan.expires_at.isoformat() if plan.expires_at else None})
                done = "reminded"
            else:
                done = None
            db.commit()
            if done:
                setattr(result, done, getattr(result, done) + 1)
        except Exception:  # one bad plan must not block the others
            db.rollback()
            log.exception("approval sweep: plan %s failed", plan_id)
    from app.mechanics import decline_unanswered  # app.mechanics imports the approval package

    late = db.scalars(select(Job.id).where(Job.status == "scheduled", Job.accepted_at.is_(None),
                                           Job.reply_by < now)).all()
    db.rollback()
    for job_id in late:
        try:
            event_id = decline_unanswered(db, job_id, now)
            if event_id:
                result.no_reply += 1
                result.replan.append(event_id)
        except Exception:
            db.rollback()
            log.exception("approval sweep: job %s failed", job_id)
    # "Did the mechanic come?": one message per plan, 2 h after the visit start; nothing else changes.
    due = db.execute(select(Job.id).join(MechanicSlot, MechanicSlot.id == Job.slot_id)
                     .where(Job.status == "scheduled", MechanicSlot.start_at < now - VISIT_CHECK_AFTER,
                            ~select(Message.id).where(Message.plan_id == Job.plan_id, Message.kind == "visit_check")
                            .exists())).scalars().all()
    db.rollback()
    for job_id in due:
        try:
            job = db.scalars(select(Job).where(Job.id == job_id, Job.status == "scheduled")
                             .with_for_update(skip_locked=True).execution_options(populate_existing=True)).first()
            plan = db.get(Plan, job.plan_id) if job else None
            if plan is None or db.scalar(select(Message.id).where(Message.plan_id == plan.id,
                                                                   Message.kind == "visit_check")):
                db.rollback()
                continue
            owner = db.get(Owner, plan.owner_id)
            notify_owner(db, owner, "visit_check", plan=plan, mechanic=db.get(Mechanic, job.mechanic_id).name,
                         when=fmt_when(db.get(MechanicSlot, job.slot_id).start_at, owner.language))
            db.commit()
        except Exception:
            db.rollback()
            log.exception("approval sweep: visit check for job %s failed", job_id)
    return result


_replans: set[asyncio.Task] = set()  # strong references: a task nobody holds can be garbage-collected mid-run


def start_replans(event_ids) -> None:
    """Each re-plan (an LLM run, up to 90 s) is its own background task, so the loop goes on with
    reminders, expiry and calendar top-ups instead of waiting for them one after another."""
    from app.events import plan_in_background

    async def _run(event_id) -> None:
        try:
            await asyncio.to_thread(plan_in_background, event_id)
        except Exception:
            log.exception("approval sweep: re-plan for event %s failed", event_id)
    for event_id in event_ids:
        t = asyncio.create_task(_run(event_id))
        _replans.add(t)
        t.add_done_callback(_replans.discard)


async def sweep_loop(interval_s: float) -> None:
    """Background loop started by the app (see app.main lifespan)."""
    from app.db import SessionLocal

    while True:
        try:
            def _run() -> SweepResult:
                from app.mechanics import top_up_slots  # app.mechanics imports the approval package

                with SessionLocal() as db:
                    result = sweep(db)
                    top_up_slots(db)  # self-registered mechanics' calendars stay 14 days ahead
                    return result
            r = await asyncio.to_thread(_run)
            if get_settings().agent_auto_plan and r.replan:
                start_replans(r.replan)  # a new plan for each alert whose mechanic did not reply
            if r.reminded or r.expired:
                log.info("approval sweep: %s reminded, %s expired", r.reminded, r.expired)
        except Exception:
            log.exception("approval sweep failed")
        await asyncio.sleep(interval_s)
