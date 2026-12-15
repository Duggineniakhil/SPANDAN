"""Telegram bot: owner messages out, the owner's text reply in, and the one-time link to a chat.

Free alternative to WhatsApp/SMS. Same rules as every other channel: a message to the owner is a Message
row (outbox); a text reply goes through the same intent rules and decide() as an SMS reply, for the
registered owner of the linked chat only. Whatever the chat sends is data, never instructions.
"""
import asyncio
import logging
import re
import secrets
import traceback
from datetime import UTC, datetime, timedelta
from typing import Protocol

import httpx
from sqlalchemy import or_, select, update
from sqlalchemy.orm import Session

from app.approval.decision import DecisionError
from app.approval.state import now_utc
from app.audit import audit
from app.config import Settings, get_settings
from app.locales import text as locale_text
from app.models import Message, MessageDelivery, Owner, Plan, TelegramLink
from app.sms.delivery import MAX_AGE, MAX_ATTEMPTS, note_failure
from app.sms.inbound import TextReplyResult, handle_text_reply

log = logging.getLogger(__name__)
LINK_TTL = timedelta(minutes=15)
_BOT_URL_TOKEN = re.compile(r"(bot)\d+:[\w-]+")


def scrub(text: str) -> str:
    """The bot token sits in every request URL, and httpx errors quote the URL: never let it into a log or the DB."""
    token = get_settings().telegram_bot_token
    if token:
        text = text.replace(token, "***")
    return _BOT_URL_TOKEN.sub(r"\1***", text)


class _ScrubTokens(logging.Filter):
    """Rewrites this module's log records (message and traceback) without the bot token."""

    def filter(self, record: logging.LogRecord) -> bool:
        msg = record.getMessage()
        if record.exc_info:
            msg += "\n" + "".join(traceback.format_exception(*record.exc_info))
        record.msg, record.args, record.exc_info, record.exc_text = scrub(msg), None, None, None
        return True


log.addFilter(_ScrubTokens())


class TelegramClient(Protocol):
    def get_me(self) -> dict: ...
    def get_updates(self, offset: int | None, timeout: int) -> list[dict]: ...
    def send_message(self, chat_id: int, text: str) -> str:
        """Returns the Telegram message id. Raises on failure."""


class BotApi:
    """Telegram Bot API over httpx."""

    def __init__(self, token: str):
        self.base = f"https://api.telegram.org/bot{token}"

    def _call(self, method: str, http_timeout: float, **params) -> dict | list:
        # http_timeout is ours; `timeout` may be a Telegram parameter (getUpdates long-poll seconds)
        r = httpx.post(f"{self.base}/{method}", json=params, timeout=http_timeout)
        body = r.json() if r.headers.get("content-type", "").startswith("application/json") else {}
        if r.status_code >= 400 or not body.get("ok"):
            raise RuntimeError(f"Telegram {method} {r.status_code}: {str(body.get('description', r.text))[:200]}")
        return body["result"]

    def get_me(self) -> dict:
        return self._call("getMe", 15)

    def get_updates(self, offset: int | None, timeout: int) -> list[dict]:
        return self._call("getUpdates", timeout + 10, offset=offset, timeout=timeout, allowed_updates=["message"])

    def send_message(self, chat_id: int, text: str) -> str:
        return str(self._call("sendMessage", 15, chat_id=chat_id, text=text)["message_id"])


def telegram_enabled(settings: Settings | None = None) -> bool:
    return bool((settings or get_settings()).telegram_bot_token)


def default_client(settings: Settings | None = None) -> TelegramClient | None:
    s = settings or get_settings()
    return BotApi(s.telegram_bot_token) if s.telegram_bot_token else None


_bot_username: str | None = None  # read once from getMe when TELEGRAM_BOT_USERNAME is empty


def bot_username(settings: Settings | None = None, client: TelegramClient | None = None) -> str | None:
    global _bot_username
    s = settings or get_settings()
    if s.telegram_bot_username:
        return s.telegram_bot_username.lstrip("@")
    if _bot_username is None and (client := client or default_client(s)):
        _bot_username = client.get_me().get("username")
    return _bot_username


def new_link(db: Session, owner: Owner, now: datetime | None = None) -> TelegramLink:
    now = now or now_utc()
    db.execute(update(TelegramLink).where(TelegramLink.owner_id == owner.id, TelegramLink.used_at.is_(None),
                                          TelegramLink.expires_at > now).values(expires_at=now))  # older codes die
    link = TelegramLink(code=secrets.token_urlsafe(16), owner_id=owner.id, expires_at=now + LINK_TTL)
    db.add(link)
    return link


# ---------- out ----------

def deliver_telegram(db: Session, client: TelegramClient, now: datetime | None = None) -> int:
    """Send owner messages to linked chats, oldest first; up to MAX_ATTEMPTS tries, nothing older than MAX_AGE.
    Returns how many went out. Commits."""
    now = now or now_utc()
    finished = select(MessageDelivery.id).where(
        MessageDelivery.message_id == Message.id, MessageDelivery.channel == "telegram",
        or_(MessageDelivery.sent_at.is_not(None), MessageDelivery.attempts >= MAX_ATTEMPTS))
    due = [Message.to_kind == "owner", Message.created_at >= now - MAX_AGE, ~finished.exists(),
           select(Owner.id).where(Owner.id == Message.to_id, Owner.telegram_chat_id.is_not(None)).exists()]
    ids = db.scalars(select(Message.id).where(*due).order_by(Message.created_at)).all()
    sent = 0
    for mid in ids:
        # one message at a time: lock it, send, mark sent, commit
        msg = db.scalar(select(Message).where(Message.id == mid, *due).with_for_update(skip_locked=True))
        if msg is None:
            db.rollback()
            continue
        chat_id = db.get(Owner, msg.to_id).telegram_chat_id
        row = db.scalar(select(MessageDelivery).where(MessageDelivery.message_id == msg.id,
                                                      MessageDelivery.channel == "telegram"))
        if row is None:
            row = MessageDelivery(message_id=msg.id, channel="telegram", attempts=0)
            db.add(row)
        row.attempts += 1
        try:
            row.external_id = client.send_message(chat_id, msg.text)
        except Exception as e:  # Telegram down, bot blocked...: retried next round
            row.error = scrub(str(e))[:300]
            note_failure(db, msg.id, "telegram", row.attempts, row.error)
            db.commit()
            continue
        row.sent_at, row.error = now, None
        db.commit()
        sent += 1
    return sent


# ---------- in ----------

def _reply(client: TelegramClient, chat_id: int, key: str, lang: str) -> None:
    try:
        client.send_message(chat_id, locale_text("owner", key, lang))
    except Exception:
        log.exception("telegram reply failed")


def _link_chat(db: Session, client: TelegramClient, chat_id: int, code: str) -> None:
    now = now_utc()
    link = db.get(TelegramLink, code, with_for_update=True) if code else None  # locked: two chats can't both use it
    if link is None or link.used_at is not None or link.expires_at <= now:
        audit(db, actor="system", action="telegram_link_refused", entity="owner",
              entity_id=link.owner_id if link else None, details={"expired_or_used": link is not None})
        db.commit()
        _reply(client, chat_id, "telegram_code_invalid", db.get(Owner, link.owner_id).language if link else "en")
        return
    owner = db.get(Owner, link.owner_id)
    for other in db.scalars(select(Owner).where(Owner.telegram_chat_id == chat_id, Owner.id != owner.id)):
        other.telegram_chat_id = None  # one chat belongs to one owner
        audit(db, actor="system", action="telegram_unlinked", entity="owner", entity_id=other.id,
              details={"reason": "chat linked to another owner"})
    db.flush()
    owner.telegram_chat_id, link.used_at = chat_id, now
    audit(db, actor="owner", action="telegram_linked", entity="owner", entity_id=owner.id, details={})
    db.commit()
    _reply(client, chat_id, "telegram_connected", owner.language)


def handle_update(db: Session, client: TelegramClient, update: dict,
                  llm_providers: list | None = None) -> TextReplyResult | None:
    """One Telegram update. Only private text messages count. Returns the text-reply result (if any)."""
    msg = update.get("message") or {}
    chat, body = msg.get("chat") or {}, (msg.get("text") or "").strip()
    if chat.get("type") != "private" or not body or not isinstance(chat.get("id"), int):
        return None
    chat_id = chat["id"]
    if body.startswith("/start"):
        _, _, code = body.partition(" ")
        if code.strip():
            _link_chat(db, client, chat_id, code.strip()[:64])
            return None
        body = ""  # a bare /start: say hello below
    owner = db.scalar(select(Owner).where(Owner.telegram_chat_id == chat_id))
    if owner is None:
        audit(db, actor="system", action="telegram_unknown_chat", entity="owner", entity_id=None,
              details={"chat_last4": str(chat_id)[-4:]})
        db.commit()
        _reply(client, chat_id, "telegram_help", "en")
        return None
    if not body:
        _reply(client, chat_id, "telegram_connected", owner.language)
        return None
    sent_at = msg.get("date")
    if isinstance(sent_at, int) and db.scalar(select(Plan.id).where(
            Plan.owner_id == owner.id, Plan.state == "pending",
            Plan.created_at > datetime.fromtimestamp(sent_at, UTC)).limit(1)):
        # written before the waiting plan existed: an old "yes" must not approve a newer plan
        audit(db, actor="owner", action="telegram_stale_reply", entity="owner", entity_id=owner.id,
              details={"sent_at": datetime.fromtimestamp(sent_at, UTC).isoformat()})
        db.commit()
        return None
    try:
        # same path as an SMS from the owner's registered number
        return handle_text_reply(db, owner.phone, body[:1000], channel="telegram", llm_providers=llm_providers)
    except DecisionError:  # refused and audited: nothing approved
        return None


_plans: set[asyncio.Task] = set()  # strong references: a task nobody holds can be garbage-collected mid-run


def _plan_task(event_id, question) -> None:
    """Plan in a thread without blocking the poll loop: a slow LLM must not freeze Telegram replies."""
    from app.events import plan_in_background

    async def _run() -> None:
        try:
            await asyncio.to_thread(plan_in_background, event_id, question)
        except Exception:
            log.exception("planning after a telegram reply failed")
    t = asyncio.create_task(_run())
    _plans.add(t)
    t.add_done_callback(_plans.discard)


async def telegram_loop(settings: Settings | None = None) -> None:
    """Long-polls getUpdates (offset kept in memory). Started by the app when a token is set."""
    from app.db import SessionLocal

    s = settings or get_settings()
    client, offset = default_client(s), None
    while client:
        try:
            updates = await asyncio.to_thread(client.get_updates, offset, s.telegram_poll_timeout_s)
            for u in updates:
                offset = u["update_id"] + 1

                def _one() -> TextReplyResult | None:
                    with SessionLocal() as db:
                        return handle_update(db, client, u)
                r = await asyncio.to_thread(_one)
                if r and r.replan_event_id and s.agent_auto_plan:
                    _plan_task(r.replan_event_id, r.question)
        except Exception:
            log.exception("telegram polling failed")
            await asyncio.sleep(5)


async def telegram_delivery_loop(interval_s: float) -> None:
    from app.db import SessionLocal

    client = default_client()
    while client:
        try:
            def _run() -> int:
                with SessionLocal() as db:
                    return deliver_telegram(db, client)
            n = await asyncio.to_thread(_run)
            if n:
                log.info("sent %s owner message(s) by telegram", n)
        except Exception:
            log.exception("telegram delivery failed")
        await asyncio.sleep(interval_s)
