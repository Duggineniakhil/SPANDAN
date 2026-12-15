"""Outbox loops commit per message (a crash can repeat one send, not a batch), Telegram polling/links, Resend errors."""
import asyncio
import logging
import time
import uuid
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from sqlalchemy import select

from app import telegram
from app.approval.messages import send
from app.approval.state import now_utc
from app.config import get_settings
from app.db import SessionLocal
from app.models import AuditLog, Message, MessageDelivery, Owner, TelegramLink
from app.reports import EMAIL_REFUSED, log as reports_log, ResendClient, retry_emails
from app.sms.delivery import deliver_pending
from app.telegram import deliver_telegram, handle_update, new_link
from tests.test_agent import event_id  # noqa: F401  (fixture)
from tests.test_approval import plan_id  # noqa: F401  (fixture)
from tests.test_reports import FakeTelegram, make_link, say, set_owner, start
from tests.test_sms import plan_state


class Crash(BaseException):
    """Not an Exception: the loops do not catch it, like a killed process."""


def two_messages(owner) -> None:
    with SessionLocal() as db:
        for t in ("one", "two"):
            send(db, to_kind="owner", to_id=uuid.UUID(owner["id"]), kind="alert", lang="en", text=t)
            db.commit()  # one transaction each: created_at (= transaction start) keeps the order


def test_twilio_commits_each_message_before_the_next(owner):
    two_messages(owner)

    class Sender:
        channel = "sms"

        def send(self, to, body):
            if body == "two":
                raise Crash
            return "SM1"
    with SessionLocal() as db, pytest.raises(Crash):
        deliver_pending(db, Sender())
    with SessionLocal() as db:
        sent = {m.text: m.sent_at for m in db.scalars(select(Message))}
    assert sent["one"] is not None and sent["two"] is None


def test_telegram_commits_each_message_before_the_next(owner):
    set_owner(owner, telegram_chat_id=777)
    two_messages(owner)

    class Tg(FakeTelegram):
        def send_message(self, chat_id, text):
            if text == "two":
                raise Crash
            return super().send_message(chat_id, text)
    with SessionLocal() as db, pytest.raises(Crash):
        deliver_telegram(db, Tg())
    with SessionLocal() as db:
        rows = {d.message_id: d.sent_at for d in db.scalars(select(MessageDelivery))}
        texts = {m.id: m.text for m in db.scalars(select(Message))}
    assert [texts[i] for i, t in rows.items() if t] == ["one"]


def test_email_commits_each_message_before_the_next(owner, monkeypatch):
    monkeypatch.setattr(get_settings(), "resend_api_key", "re_x")
    set_owner(owner, email="ramesh@example.com")
    two_messages(owner)

    class Mail:
        def send(self, to, subject, html, text):
            if text.startswith("two"):
                raise Crash
            return "em_1"
    with SessionLocal() as db, pytest.raises(Crash):
        retry_emails(db, Mail())
    with SessionLocal() as db:
        done = [d for d in db.scalars(select(MessageDelivery)) if d.sent_at]
    assert len(done) == 1


def test_resend_refusal_hides_the_account_email(monkeypatch, caplog):
    body = {"message": "You can only send testing emails to your own email address (secret.owner@example.com)"}
    monkeypatch.setattr(httpx, "post", lambda url, **kw: httpx.Response(403, json=body, request=httpx.Request("POST", url)))
    s = get_settings().model_copy(update={"resend_api_key": "re_key"})
    monkeypatch.setattr(reports_log, "disabled", False)  # alembic's logging config switches loggers off in tests
    with caplog.at_level(logging.WARNING, logger="app.reports"), pytest.raises(RuntimeError) as e:
        ResendClient(s).send("o@x.com", "S", "<b>h</b>", "t")
    assert str(e.value) == EMAIL_REFUSED
    assert "secret.owner" not in caplog.text and "403" in caplog.text


# ---------- Telegram ----------

def test_a_new_link_code_cancels_older_unused_ones(owner):
    with SessionLocal() as db:
        o = db.get(Owner, uuid.UUID(owner["id"]))
        old, new = new_link(db, o), None
        db.commit()
        new = new_link(db, o)
        db.commit()
        old_code, new_code = old.code, new.code
    tg = FakeTelegram()
    with SessionLocal() as db:
        handle_update(db, tg, start(old_code))
        assert db.get(Owner, uuid.UUID(owner["id"])).telegram_chat_id is None
        handle_update(db, tg, start(new_code))
        assert db.get(Owner, uuid.UUID(owner["id"])).telegram_chat_id == 777
        handle_update(db, tg, start(new_code, chat=888))  # already used
        assert db.get(Owner, uuid.UUID(owner["id"])).telegram_chat_id == 777
        assert (db.get(TelegramLink, new_code).expires_at - now_utc()) <= timedelta(minutes=15)


def test_an_old_yes_does_not_approve_a_newer_plan(owner, plan_id):  # noqa: F811
    set_owner(owner, telegram_chat_id=777)
    tg = FakeTelegram()
    old = {**say("yes"), "message": {**say("yes")["message"], "date": int(time.time()) - 3600}}
    with SessionLocal() as db:
        handle_update(db, tg, old, llm_providers=[])
        assert db.scalar(select(AuditLog.id).where(AuditLog.action == "telegram_stale_reply")) is not None
    assert plan_state(plan_id).state == "pending"
    fresh = {**say("yes"), "message": {**say("yes")["message"], "date": int(time.time()) + 5}}
    with SessionLocal() as db:
        handle_update(db, tg, fresh, llm_providers=[])
    assert plan_state(plan_id).state in ("approved", "executed")


def test_planning_after_a_telegram_reply_does_not_block_the_loop(monkeypatch):
    done = []
    monkeypatch.setattr("app.events.plan_in_background", lambda eid, q: (time.sleep(0.3), done.append(eid)))

    async def go():
        t0 = time.monotonic()
        telegram._plan_task(uuid.uuid4(), "q")
        fast = time.monotonic() - t0 < 0.2
        await asyncio.gather(*telegram._plans)
        return fast
    assert asyncio.run(go()) and len(done) == 1 and not telegram._plans
