"""Sandbox mechanic screen: the booked mechanic sees the job, accepts it, then files the job card.

No sign-up yet: the mechanics are the sandbox ones (app/sim/seed.py) and the screen uses the admin token,
like the judge dashboard. Accepting changes nothing the owner approved (part, slot, price): it only records
that the mechanic confirmed. The job card itself is the existing feedback step (app/feedback.py).
"""
import uuid
from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.approval.executor import order_part
from app.approval.messages import fault_text, notify_owner
from app.audit import audit
from app.feedback import NO_KEY, FeedbackError, job_view
from app.models import AnomalyEvent, Diagnosis, Job, Machine, Mechanic, Owner, Plan


def mechanic_list(db: Session) -> list[dict]:
    mechs = db.scalars(select(Mechanic).order_by(Mechanic.name)).all()
    counts: dict[uuid.UUID, int] = {}
    for mid in db.scalars(select(Job.mechanic_id).where(Job.status == "scheduled")):
        counts[mid] = counts.get(mid, 0) + 1
    return [{"id": m.id, "name": m.name, "phone": m.phone, "skills": m.skills or [], "rate_inr": m.rate_inr,
             "sandbox": m.sandbox, "open_jobs": counts.get(m.id, 0)} for m in mechs]


def _job_detail(db: Session, job: Job) -> dict:
    plan = db.get(Plan, job.plan_id)
    event = db.get(AnomalyEvent, plan.event_id)
    machine = db.get(Machine, event.machine_id)
    owner = db.get(Owner, plan.owner_id)
    diagnosis = db.scalars(select(Diagnosis).where(Diagnosis.event_id == event.id)
                           .order_by(Diagnosis.created_at.desc())).first()
    acts = {a["type"]: a for a in plan.plan.get("actions", [])}
    part = acts.get("buy_part")
    book = acts.get("book_mechanic", {})
    fault = plan.plan.get("fault", {})
    return {
        **job_view(db, job),
        "event_id": event.id,
        "machine": {"name": machine.name, "motor_rpm": machine.motor_rpm, "bearing_model": machine.bearing_model},
        "owner_name": owner.name,
        "owner_phone_last4": "".join(ch for ch in owner.phone if ch.isdigit())[-4:],
        "owner_language": owner.language,
        "fault_code": fault.get("code"),
        "evidence": fault.get("evidence"),
        "predicted_fault": diagnosis.faults[0]["fault"] if diagnosis and diagnosis.faults else None,
        "summary_en": plan.plan.get("summary_en", ""),
        "rate_inr": book.get("rate_inr"),
        "part": None if part is None else {
            "part_code": part["part_code"], "description": part.get("description"), "qty": part["qty"],
            "dealer": part["dealer"], "price_inr": part["price_inr"], "payment": part.get("payment"),
        },
    }


def mechanic_jobs(db: Session, mechanic_id: uuid.UUID) -> list[dict]:
    if db.get(Mechanic, mechanic_id) is None:
        raise FeedbackError(404, "Mechanic not found")
    jobs = db.scalars(select(Job).where(Job.mechanic_id == mechanic_id)).all()
    details = [_job_detail(db, j) for j in jobs]
    # open jobs first (soonest first), then finished ones (latest first)
    open_ = sorted((d for d in details if d["status"] == "scheduled"), key=lambda d: d["start"])
    done = sorted((d for d in details if d["status"] != "scheduled"), key=lambda d: d["start"], reverse=True)
    return open_ + done


def accept_job(db: Session, mechanic_id: uuid.UUID, job_id: uuid.UUID) -> dict:
    job = db.get(Job, job_id, with_for_update=NO_KEY)
    if job is None or job.mechanic_id != mechanic_id:
        raise FeedbackError(404, "No such job for this mechanic")
    if job.status != "scheduled":
        raise FeedbackError(409, f"The job is already '{job.status}'")
    if job.accepted_at is None:  # accepting twice is harmless: keep the first time
        job.accepted_at = datetime.now(UTC)
        audit(db, actor="mechanic", action="job_accepted", entity="job", entity_id=job.id,
              details={"mechanic_id": str(mechanic_id), "plan_id": str(job.plan_id)})
        db.commit()
    return _job_detail(db, job)


def inspect_job(db: Session, mechanic_id: uuid.UUID, job_id: uuid.UUID, *, confirmed: bool,
                actual_fault: str | None) -> dict:
    """The mechanic has checked the machine. Confirmed: the held part is ordered from the dealer at the quoted
    price. Not confirmed: the part is not ordered and the owner pays nothing for it. The owner is told either way.
    409 if the job is done or its part was already decided (or it has none)."""
    job = db.get(Job, job_id, with_for_update=NO_KEY)
    if job is None or job.mechanic_id != mechanic_id:
        raise FeedbackError(404, "No such job for this mechanic")
    if job.status != "scheduled":
        raise FeedbackError(409, f"The job is already '{job.status}'")
    if job.part_status != "on_hold":
        raise FeedbackError(409, "Nothing to confirm: this job has no part waiting" if job.part_status is None
                            else f"The part was already {job.part_status}")
    if not confirmed and not actual_fault:
        raise FeedbackError(422, "Say what the problem is when it is not the predicted fault")
    plan = db.get(Plan, job.plan_id)
    owner = db.get(Owner, plan.owner_id)
    mechanic = db.get(Mechanic, mechanic_id)
    part = next(a for a in plan.plan["actions"] if a["type"] == "buy_part")
    predicted = plan.plan.get("fault", {}).get("code")
    if job.accepted_at is None:  # they are at the machine: the visit is evidently on
        job.accepted_at = datetime.now(UTC)
    if confirmed:
        order_part(db, plan, job)
        job.checked_fault = predicted
        notify_owner(db, owner, "part_ordered", plan=plan, mechanic=mechanic.name, part=part["part_code"],
                     dealer=part["dealer"], part_cost=part["price_inr"])
    else:
        job.part_status, job.checked_fault = "cancelled", actual_fault
        notify_owner(db, owner, "part_not_needed", plan=plan, mechanic=mechanic.name, part=part["part_code"],
                     fault=fault_text(actual_fault, owner.language))
    audit(db, actor="mechanic", action="fault_checked", entity="job", entity_id=job.id,
          details={"confirmed": confirmed, "predicted": predicted, "found": job.checked_fault,
                   "part_status": job.part_status})
    db.commit()
    return _job_detail(db, job)
