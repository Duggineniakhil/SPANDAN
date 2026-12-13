"""Owner messages in the owner's language (app/locales/*.json), plus sandbox messages to dealers and mechanics.

Fixed templates, not LLM text, so they are predictable and safe. The plan itself is explained by the
agent's voice script. Wording outside English still needs a native speaker's review before real use.
Numbers, dates and times are always digits.
"""
import uuid
from datetime import datetime, timedelta, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.locales import by_key, fmt_day
from app.models import AnomalyEvent, Machine, Message, Owner, Plan

IST = timezone(timedelta(hours=5, minutes=30))

# Fixed owner texts and fault names (the job card's actual fault), one JSON file per language
OWNER_TEMPLATES: dict[str, dict[str, str]] = by_key("owner")
FAULT_TEXT: dict[str, dict[str, str]] = by_key("faults")


def fault_text(fault: str, lang: str) -> str:
    names = FAULT_TEXT.get(fault, FAULT_TEXT["other"])
    return names.get(lang, names["en"])

# Sandbox messages to simulated dealers and mechanics (English)
DEALER_ORDER = ("Order confirmation (sandbox): {qty} x {part_code} for {owner}. Pickup by the owner, "
                "who pays ₹{price} at pickup. Ref {ref}.")
MECHANIC_BOOKING = ("Booking confirmed (sandbox): {when} to {end} at {owner}'s mill ({machine}). "
                    "Rate ₹{rate}. Likely fault: {fault}. Ref {ref}.")
MECHANIC_CHECK = (" Check the machine first, then tap 'Fault confirmed' or 'Different problem' on the mechanic "
                  "screen: {part} is ordered from the dealer only after you confirm.")


def fmt_when(iso: str | datetime, lang: str = "en") -> str:
    """'15 Dec, 10:00' in IST, month name in the owner's language (ends with HH:MM: callers may slice it)."""
    dt = (datetime.fromisoformat(iso) if isinstance(iso, str) else iso).astimezone(IST)
    return f"{fmt_day(dt, lang)}, {dt:%H:%M}"


def send(db: Session, *, to_kind: str, to_id: uuid.UUID, kind: str, lang: str, text: str,
         plan_id: uuid.UUID | None = None, event_id: uuid.UUID | None = None) -> Message:
    msg = Message(id=uuid.uuid4(), to_kind=to_kind, to_id=to_id, kind=kind, lang=lang, text=text,
                  plan_id=plan_id, event_id=event_id)
    db.add(msg)
    return msg


def owner_text(kind: str, lang: str, **values) -> str:
    templates = OWNER_TEMPLATES[kind]
    return templates.get(lang, templates["en"]).format(**values)


def notify_owner(db: Session, owner: Owner, kind: str, *, plan: Plan | None = None,
                 event_id: uuid.UUID | None = None, once: bool = False, **values) -> Message | None:
    """Send a template message to the owner. `once`: skip if this kind was already sent for the event."""
    event_id = event_id or (plan.event_id if plan else None)
    if once and event_id and db.scalar(select(Message.id).where(
            Message.to_kind == "owner", Message.event_id == event_id, Message.kind == kind)):
        return None
    if "machine" not in values and event_id:
        event = db.get(AnomalyEvent, event_id)
        values["machine"] = db.get(Machine, event.machine_id).name
    return send(db, to_kind="owner", to_id=owner.id, kind=kind, lang=owner.language,
                text=owner_text(kind, owner.language, **values), plan_id=plan.id if plan else None,
                event_id=event_id)


def plan_values(plan: Plan, lang: str = "en") -> dict:
    """Values for the templates, taken from the plan's own (server-built) actions."""
    acts = {a["type"]: a for a in plan.plan.get("actions", [])}
    mech = acts.get("book_mechanic", {})
    return {"total": plan.total_cost_inr, "when": fmt_when(mech["start"], lang) if mech else "-",
            "mechanic": mech.get("mechanic", "-")}
