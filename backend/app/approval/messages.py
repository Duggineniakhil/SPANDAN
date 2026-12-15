"""Owner messages in the owner's language (app/locales/*.json), plus sandbox messages to dealers and mechanics.

Fixed templates, not LLM text, so they are predictable and safe. The plan itself is explained by the
agent's voice script. Wording outside English still needs a native speaker's review before real use.
Numbers, dates and times are always digits.
"""
import html
import uuid
from datetime import datetime, timedelta, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.locales import by_key, fmt_day
from app.config import get_settings
from app.models import AnomalyEvent, Machine, Message, MessageDelivery, Owner, Plan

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


# Owner messages that also go by email (when the owner saved an address and RESEND_API_KEY is set): the ones that
# need the owner to know or act. Reports send their own richer email (app/reports.py).
EMAIL_KINDS = frozenset({"alert", "plan_ready", "reminder", "expired", "could_not_plan", "inspection", "slot_lost",
                         "booking_confirmed", "part_ordered", "part_not_needed", "job_done", "sensor_silent",
                         "mechanic_declined", "mechanic_no_reply", "visit_check"})


def send(db: Session, *, to_kind: str, to_id: uuid.UUID, kind: str, lang: str, text: str,
         plan_id: uuid.UUID | None = None, event_id: uuid.UUID | None = None) -> Message:
    msg = Message(id=uuid.uuid4(), to_kind=to_kind, to_id=to_id, kind=kind, lang=lang, text=text,
                  plan_id=plan_id, event_id=event_id)
    db.add(msg)
    if to_kind == "owner" and kind in EMAIL_KINDS and get_settings().resend_api_key:
        owner = db.get(Owner, to_id)
        if owner is not None and owner.email:
            db.flush()  # the message row must exist before its delivery row
            # queued here, sent by the email loop (app.reports.retry_emails): rolled back with the message
            db.add(MessageDelivery(id=uuid.uuid4(), message_id=msg.id, channel="email", attempts=0,
                                   payload=email_payload(owner.email, text,
                                                         plan_link(plan_id) if kind in LINK_KINDS else None)))
    return msg


# Emails that ask the owner to answer a plan carry a link to it (docs/09_Roadmap.md section 7). Email only:
# SMS, Telegram and voice texts are not changed.
LINK_KINDS = frozenset({"plan_ready", "reminder"})


def plan_link(plan_id: uuid.UUID | None) -> str | None:
    """<PUBLIC_APP_URL>/machine?plan=<id>. No token or secret in it (emails get forwarded): the app asks the
    phone's own device token to approve. None when PUBLIC_APP_URL is empty."""
    if plan_id is None:
        return None
    base = get_settings().public_app_url.strip().rstrip("/")
    return f"{base}/machine?plan={plan_id}" if base else None


def email_payload(to: str, text: str, link: str | None = None) -> dict:
    first = text.split(". ")[0].split("। ")[0].strip()
    subject = "SPANDAN: " + (first if len(first) <= 70 else first[:67] + "...")
    body = "".join(f"<p style='font:16px/1.5 sans-serif;margin:0 0 12px'>{html.escape(p)}</p>" for p in text.split("\n") if p)
    if link:
        href = html.escape(link, quote=True)
        return {"to": to, "subject": subject,
                "html": body + f"<p style='font:16px sans-serif'><a href=\"{href}\">Open the plan and answer</a></p>",
                "text": f"{text}\n\nOpen the plan and answer: {link}"}
    return {"to": to, "subject": subject, "html": body + "<p style='font:13px sans-serif;color:#777'>Open the SPANDAN app to answer.</p>",
            "text": text + "\n\nOpen the SPANDAN app to answer."}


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
