"""The owner's text reply on WhatsApp or SMS (yes / no / a change), in any of the 11 languages.

Same rules as a tap or a spoken reply: only the registered number, only a pending plan, never after
expiry. The same intent rules as voice decide what the text means; anything doubtful is asked again.
"""
import base64
import hashlib
import hmac
import re
import uuid
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.agent.llm import Provider
from app.approval.decision import DecisionOutcome, decide, same_number, withdraw_for_change
from app.approval.messages import send
from app.audit import audit
from app.config import get_settings
from app.models import Owner, Plan
from app.voice.intent import classify
from app.voice.phrases import phrase_text
from app.voice.provider import VoiceError, VoiceProvider
from app.voice.reply import handle_reply, previous_unclear


def valid_signature(url: str, params: dict[str, str], signature: str, auth_token: str) -> bool:
    """Twilio's X-Twilio-Signature: base64 HMAC-SHA1 of the URL followed by the sorted POST params."""
    data = url + "".join(k + params[k] for k in sorted(params))
    expected = base64.b64encode(hmac.new(auth_token.encode(), data.encode(), hashlib.sha1).digest()).decode()
    return hmac.compare_digest(expected, signature or "")


@dataclass
class TextReplyResult:
    action: str  # ignored | no_plan | approved | rejected | replanning | reask | use_buttons
    plan_id: uuid.UUID | None = None
    intent: str | None = None
    question: str | None = None
    outcome: DecisionOutcome | None = None
    replan_event_id: uuid.UUID | None = None


def find_owner(db: Session, phone: str) -> Owner | None:
    last10 = re.sub(r"\D", "", phone)[-10:]
    if len(last10) < 10:
        return None
    # ponytail: suffix LIKE scan; store a normalised number with an index if owners reach the thousands
    owners = db.scalars(select(Owner).where(Owner.phone.like(f"%{last10}"))).all()
    return next((o for o in owners if same_number(o.phone, phone)), None)


def _say(db: Session, owner: Owner, plan: Plan | None, name: str, lang: str) -> None:
    send(db, to_kind="owner", to_id=owner.id, kind=f"reply_{name}", lang=lang, text=phrase_text(name, lang),
         plan_id=plan.id if plan else None, event_id=plan.event_id if plan else None)


def _the_plan(db: Session, from_phone: str, channel: str) -> tuple[Owner | None, Plan | None, TextReplyResult | None]:
    """The owner and their one waiting plan, or the result to return when there isn't exactly one. Commits."""
    owner = find_owner(db, from_phone)
    if owner is None:  # a stranger: not answered, so the number can't be probed
        audit(db, actor="system", action="text_reply_unknown_number", entity="owner", entity_id=None,
              details={"channel": channel, "from_last4": re.sub(r"\D", "", from_phone)[-4:]})
        db.commit()
        return None, None, TextReplyResult("ignored")

    pending = db.scalars(select(Plan).where(Plan.owner_id == owner.id, Plan.state == "pending")
                         .order_by(Plan.created_at.desc())).all()
    if len(pending) != 1:
        # None waiting, or several machines waiting: a "yes" can't say which, so use the app
        audit(db, actor="owner", action="text_reply_no_single_plan", entity="owner", entity_id=owner.id,
              details={"channel": channel, "pending": len(pending)})
        if pending:
            _say(db, owner, None, "use_buttons", owner.language)
        db.commit()
        return owner, None, TextReplyResult("use_buttons" if pending else "no_plan")
    return owner, pending[0], None


def handle_text_reply(db: Session, from_phone: str, text: str, *, channel: str,
                      llm_providers: list[Provider] | None = None) -> TextReplyResult:
    """Commits. Raises DecisionError (audited) if the decision is refused (e.g. the plan just expired)."""
    owner, plan, done = _the_plan(db, from_phone, channel)
    if done:
        return done
    lang = (plan.voice_script or {}).get("lang") or owner.language
    intent = classify(text, lang, llm_providers)
    attempt = previous_unclear(db, plan.id, "text_reply") + 1
    audit(db, actor="owner", action="text_reply", entity="plan", entity_id=plan.id,
          details={"channel": channel, "text": text[:500], "intent": intent.intent, "source": intent.source,
                   "question": intent.question, "attempt": attempt})
    db.commit()
    result = TextReplyResult("", plan.id, intent.intent, intent.question)

    if intent.intent in ("approve", "reject"):
        # decide() sends the outcome message itself (booked / cancelled / slot lost)
        result.outcome = decide(db, plan.id, decision=intent.intent, channel=channel, from_phone=from_phone,
                                transcript=text)
        ex = result.outcome.execution
        if intent.intent == "reject":
            result.action = "rejected"
        elif ex and not ex.executed:
            result.action, result.replan_event_id = "replanning", plan.event_id if ex.replan else None
        else:
            result.action = "approved"
        return result

    if intent.intent == "question":
        plan = withdraw_for_change(db, plan.id, channel=channel, from_phone=from_phone,
                                   request=intent.question, transcript=text)
        _say(db, owner, plan, "replanning", lang)
        db.commit()
        result.action, result.replan_event_id = "replanning", plan.event_id
        return result

    result.action = "reask" if attempt <= get_settings().voice_reask_max else "use_buttons"
    _say(db, owner, plan, result.action, lang)
    db.commit()
    return result


def handle_voice_note(db: Session, from_phone: str, audio: bytes, *, channel: str,
                      provider: VoiceProvider | None, llm_providers: list[Provider] | None = None) -> TextReplyResult:
    """A WhatsApp voice note as the reply: the same path as a spoken reply in the app (STT, then intent,
    then the same rules), answered by a message instead of audio. Commits. Raises DecisionError or
    AudioError; with no speech-to-text the owner is sent to the buttons."""
    owner, plan, done = _the_plan(db, from_phone, channel)
    if done:
        return done
    lang = (plan.voice_script or {}).get("lang") or owner.language
    try:
        r = handle_reply(db, plan.id, audio, from_phone=from_phone, provider=provider, llm_providers=llm_providers)
    except VoiceError:
        _say(db, owner, plan, "use_buttons", lang)
        db.commit()
        return TextReplyResult("use_buttons", plan.id)
    # approve/reject already sent their outcome message; the rest need a word back
    if r.action in ("replanning", "reask", "use_buttons"):
        _say(db, owner, plan, r.action, r.lang)
        db.commit()
    return TextReplyResult(r.action, plan.id, r.intent, r.question, r.outcome, r.replan_event_id)
