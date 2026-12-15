"""The owner picks a mechanic themself (no plan from the agent): book that mechanic's earliest free slot for an
inspection visit. Rules only, no LLM: a one-action plan (book_mechanic + downtime, no part) is created, approved
by the owner's own tap from their registered number, and run by the same executor as an agent plan."""
import re
import uuid
from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.approval.decision import DecisionError, same_number
from app.approval.executor import ExecutionResult, execute_plan
from app.approval.state import now_utc, transition
from app.audit import audit
from app.models import AnomalyEvent, Diagnosis, Machine, Mechanic, MechanicSlot, Owner, Plan

MIN_LEAD = timedelta(hours=1)  # the mechanic needs some notice


def book_visit(db: Session, event_id: uuid.UUID, mechanic_id: uuid.UUID, *, from_phone: str,
               channel: str = "tap") -> tuple[Plan, ExecutionResult]:
    """Commits. Raises DecisionError (audited): 404 unknown event or mechanic, 403 not the owner's number,
    409 the alert is not waiting for a plan or the mechanic has no free slot."""
    # NO KEY UPDATE, like every other event lock: the planner's quote inserts hold KEY SHARE on the event
    # for a whole LLM run, and a plain FOR UPDATE would wait for them.
    event = db.get(AnomalyEvent, event_id, with_for_update={"key_share": True})
    if event is None:
        raise DecisionError(404, "Alert not found")
    machine = db.get(Machine, event.machine_id)
    owner = db.get(Owner, machine.owner_id)

    def refuse(code: int, message: str, **details) -> DecisionError:
        audit(db, actor="system", action="visit_refused", entity="anomaly_event", entity_id=event.id,
              details={"reason": message, "mechanic_id": str(mechanic_id), **details})
        db.commit()
        return DecisionError(code, message)

    if not same_number(from_phone, owner.phone):
        raise refuse(403, "Not accepted: it did not come from the owner's registered number",
                     from_phone_last4=re.sub(r"\D", "", from_phone or "")[-4:])
    if machine.removed_at is not None:
        raise refuse(409, "This machine was removed")
    if event.status != "diagnosed":
        raise refuse(409, f"The alert is '{event.status}', not waiting for a plan")
    mech = db.get(Mechanic, mechanic_id)
    if mech is None:
        raise refuse(404, "Mechanic not found")
    if mech.status != "active" or not mech.available:
        raise refuse(409, f"{mech.name} is not taking jobs now. Choose another mechanic.")
    now = now_utc()
    slot = db.scalars(select(MechanicSlot).where(
        MechanicSlot.mechanic_id == mech.id, MechanicSlot.status == "free", MechanicSlot.start_at >= now + MIN_LEAD)
        .order_by(MechanicSlot.start_at).limit(1).with_for_update(skip_locked=True)).first()
    if slot is None:
        raise refuse(409, f"{mech.name} has no free slot. Call them, or choose another mechanic.")

    diag = db.scalars(select(Diagnosis).where(Diagnosis.event_id == event.id)
                      .order_by(Diagnosis.created_at.desc())).first()
    top = diag.faults[0] if diag and diag.faults else {"fault": "unknown", "confidence": 0, "evidence": ""}
    start, end = slot.start_at.isoformat(), slot.end_at.isoformat()
    plan = Plan(id=uuid.uuid4(), event_id=event.id, owner_id=owner.id, total_cost_inr=mech.rate_inr, state="draft",
                plan={"machine_id": str(machine.id), "event_id": str(event.id), "source": "owner_choice",
                      "fault": {"code": top["fault"], "confidence": top["confidence"], "evidence": top["evidence"]},
                      "rul_days": {"low": diag.rul_days_low if diag else None,
                                   "high": diag.rul_days_high if diag else None,
                                   "status": diag.rul_status if diag else None},
                      "actions": [
                          {"type": "book_mechanic", "mechanic_id": str(mech.id), "mechanic": mech.name,
                           "slot_id": str(slot.id), "start": start, "end": end, "rate_inr": mech.rate_inr,
                           "outside_idle_hours": False},
                          {"type": "schedule_downtime", "start": start, "end": end}],
                      "total_cost_inr": mech.rate_inr,
                      "summary_en": f"Inspection visit by {mech.name}, chosen by the owner"},
                expires_at=now + timedelta(minutes=10))
    db.add(plan)
    transition(db, plan, "pending", actor="owner", details={"source": "owner_choice", "channel": channel})
    slot.status, slot.held_for_event_id, slot.held_until = "held", event.id, plan.expires_at
    event.status = "planned"
    plan.decided_at, plan.decided_via = now, channel
    transition(db, plan, "approved", actor="owner", details={"channel": channel, "source": "owner_choice"})
    result = execute_plan(db, plan)
    db.commit()
    return plan, result
