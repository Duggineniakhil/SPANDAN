"""Owner messages out by WhatsApp or SMS through Twilio.

Every owner message is still stored and shown in the app; this sends a copy to the owner's phone.
A background loop picks up unsent owner messages (an outbox), so nothing is sent for a transaction
that was rolled back. Dealers and mechanics stay in the sandbox: only owners are messaged.
"""
import asyncio
import logging
import re
from datetime import datetime, timedelta
from typing import Protocol

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.approval.state import now_utc
from app.audit import audit
from app.config import Settings, get_settings
from app.models import Message, Owner

log = logging.getLogger(__name__)
MAX_ATTEMPTS = 3
# Turning delivery on later must not flood the owner with old messages
MAX_AGE = timedelta(hours=1)


class Sender(Protocol):
    channel: str  # whatsapp | sms

    def send(self, to_phone: str, body: str) -> str:
        """Send one message; returns the provider's message id. Raises on failure."""


def e164(phone: str) -> str:
    """+919876543210 from any stored form; a bare 10-digit number is taken as Indian."""
    digits = re.sub(r"\D", "", phone)
    return "+91" + digits if len(digits) == 10 else "+" + digits.lstrip("0")


class TwilioSender:
    def __init__(self, settings: Settings):
        self.sid, self.token, self.sender = (settings.twilio_account_sid, settings.twilio_auth_token,
                                             settings.twilio_from)
        self.channel = "whatsapp" if self.sender.startswith("whatsapp:") else "sms"

    def send(self, to_phone: str, body: str) -> str:
        to = ("whatsapp:" if self.channel == "whatsapp" else "") + e164(to_phone)
        r = httpx.post(f"https://api.twilio.com/2010-04-01/Accounts/{self.sid}/Messages.json",
                       auth=(self.sid, self.token), data={"From": self.sender, "To": to, "Body": body},
                       timeout=15)
        if r.status_code >= 400:
            raise RuntimeError(f"Twilio {r.status_code}: {r.text[:300]}")
        return r.json()["sid"]


def twilio_enabled(settings: Settings | None = None) -> bool:
    s = settings or get_settings()
    return bool(s.twilio_account_sid and s.twilio_auth_token and s.twilio_from)


def default_sender() -> Sender | None:
    return TwilioSender(get_settings()) if twilio_enabled() else None


def note_failure(db: Session, msg_id, channel: str, attempt: int, error: str) -> None:
    """Audit a failed send; after the last try also `message_undelivered`, which the Fleet page counts so support
    can call the owner. The message itself stays in the app's inbox, and other channels keep trying on their own."""
    audit(db, actor="system", action="message_send_failed", entity="message", entity_id=msg_id,
          details={"channel": channel, "attempt": attempt, "error": error[:300]})
    if attempt >= MAX_ATTEMPTS:
        audit(db, actor="system", action="message_undelivered", entity="message", entity_id=msg_id,
              details={"channel": channel, "error": error[:300]})
        log.warning("owner message %s not delivered by %s after %s tries", msg_id, channel, attempt)


def deliver_pending(db: Session, sender: Sender, now: datetime | None = None) -> int:
    """Send unsent owner messages, oldest first. Returns how many went out. Commits."""
    now = now or now_utc()
    ids = db.scalars(select(Message.id).where(
        Message.to_kind == "owner", Message.sent_at.is_(None), Message.send_attempts < MAX_ATTEMPTS,
        Message.created_at >= now - MAX_AGE).order_by(Message.created_at)).all()
    sent = 0
    for mid in ids:
        # one message at a time: lock it, send, mark sent, commit. A failed commit can then repeat only this one.
        msg = db.scalar(select(Message).where(Message.id == mid, Message.sent_at.is_(None),
                                              Message.send_attempts < MAX_ATTEMPTS)
                        .with_for_update(skip_locked=True))
        if msg is None:  # sent or locked by another worker meanwhile
            db.rollback()
            continue
        owner = db.get(Owner, msg.to_id)
        msg.send_attempts += 1
        try:
            msg.external_id = sender.send(owner.phone, msg.text)
        except Exception as e:  # provider down, bad number...: retried next round, up to MAX_ATTEMPTS
            note_failure(db, msg.id, sender.channel, msg.send_attempts, str(e))
            db.commit()
            continue
        msg.sent_at, msg.channel = now, sender.channel
        db.commit()
        sent += 1
    return sent


async def delivery_loop(interval_s: float) -> None:
    """Background loop started by the app (see app.main lifespan) when Twilio is configured."""
    from app.db import SessionLocal

    sender = default_sender()
    while sender:
        try:
            def _run() -> int:
                with SessionLocal() as db:
                    return deliver_pending(db, sender)
            n = await asyncio.to_thread(_run)
            if n:
                log.info("sent %s owner message(s) by %s", n, sender.channel)
        except Exception:
            log.exception("message delivery failed")
        await asyncio.sleep(interval_s)
