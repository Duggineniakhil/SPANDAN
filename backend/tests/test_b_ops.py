"""C. the sweep loop does not wait for re-plans; F. the Telegram token never reaches logs; G. CORS; H. plan email link."""
import asyncio
import logging
import time
import uuid

import httpx
import pytest
from sqlalchemy import select

from app.approval import sweep as sweep_mod
from app.approval.messages import plan_link, send
from app.config import Settings, get_settings
from app.db import SessionLocal
from app.models import MessageDelivery, Owner
from tests.test_agent import event_id  # noqa: F401  (fixture)
from tests.test_approval import plan_id  # noqa: F401  (fixture)
from app.telegram import BotApi

PAD_TOKEN = "123456789:AAH-secret_token_value"


# ---------- C ----------

def test_sweep_loop_does_not_wait_for_replans(monkeypatch):
    sweeps, started = [], []
    monkeypatch.setattr(get_settings(), "agent_auto_plan", True)
    monkeypatch.setattr(sweep_mod, "sweep", lambda db: (sweeps.append(time.monotonic()),
                                                        sweep_mod.SweepResult(replan=[uuid.uuid4(), uuid.uuid4()]))[1])
    monkeypatch.setattr("app.mechanics.top_up_slots", lambda db: None)
    monkeypatch.setattr("app.events.plan_in_background", lambda event_id, *a: (started.append(event_id), time.sleep(1.5)))

    async def run():
        t = asyncio.create_task(sweep_mod.sweep_loop(0.05))
        await asyncio.sleep(0.8)
        t.cancel()
        await asyncio.gather(t, return_exceptions=True)
    asyncio.run(run())
    assert len(sweeps) >= 3  # the old loop was still inside its first slow re-plan
    assert len(started) >= 2  # both re-plans of the first round run at the same time


# ---------- F ----------

def test_telegram_failure_logs_without_the_bot_token(monkeypatch, caplog):
    monkeypatch.setattr(get_settings(), "telegram_bot_token", PAD_TOKEN)
    from app import telegram
    monkeypatch.setattr(telegram.log, "disabled", False)  # alembic's logging setup disables loggers

    def boom(url, **kw):  # like httpx: the error text quotes the request URL
        raise httpx.ConnectError(f"cannot reach {url}")
    monkeypatch.setattr(telegram.httpx, "post", boom)
    client = BotApi(PAD_TOKEN)
    with caplog.at_level(logging.DEBUG):
        telegram._reply(client, 1, "telegram_help", "en")  # logs log.exception("telegram reply failed")
        telegram.log.warning("hit %s", client.base)
    assert caplog.records
    for r in caplog.records:
        shown = r.getMessage() + (r.exc_text or "") + str(r.exc_info)
        assert PAD_TOKEN not in shown and "AAH-secret" not in shown, shown
    assert any("***" in r.getMessage() for r in caplog.records)


def test_httpx_loggers_are_quiet():
    import app.main  # noqa: F401
    assert logging.getLogger("httpx").level == logging.WARNING
    assert logging.getLogger("httpcore").level == logging.WARNING


# ---------- G ----------

def test_cors_is_off_by_default_and_wired_only_when_set():
    assert Settings(api_token="x" * 24).cors_origins == ""
    from fastapi.middleware.cors import CORSMiddleware
    from app.main import app
    assert not any(m.cls is CORSMiddleware for m in app.user_middleware)  # tests run with CORS_ORIGINS unset


def test_cors_middleware_answers_preflight_for_a_listed_origin(monkeypatch):
    import importlib

    import app.main as main
    monkeypatch.setenv("CORS_ORIGINS", "https://app.example.com/, https://b.example.com")
    get_settings.cache_clear()
    try:
        m = importlib.reload(main)
        from fastapi.testclient import TestClient
        c = TestClient(m.app)
        r = c.options("/api/v1/owners", headers={"Origin": "https://app.example.com",
                                                 "Access-Control-Request-Method": "POST",
                                                 "Access-Control-Request-Headers": "Authorization"})
        assert r.status_code == 200 and r.headers["access-control-allow-origin"] == "https://app.example.com"
        assert "authorization" in r.headers["access-control-allow-headers"].lower()
        r = c.options("/api/v1/owners", headers={"Origin": "https://evil.example", "Access-Control-Request-Method": "POST"})
        assert "access-control-allow-origin" not in r.headers
    finally:
        monkeypatch.delenv("CORS_ORIGINS")
        get_settings.cache_clear()
        importlib.reload(main)


# ---------- H ----------

def _email_payloads(kind: str, plan_id, owner_id, text="Plan ready. Yes or no?") -> list[dict]:
    with SessionLocal() as db:
        o = db.get(Owner, uuid.UUID(owner_id))
        o.email = "ramesh@example.com"
        send(db, to_kind="owner", to_id=o.id, kind=kind, lang="en", text=text, plan_id=plan_id)
        db.commit()
        return [r.payload for r in db.scalars(select(MessageDelivery).where(MessageDelivery.channel == "email"))]


def test_plan_email_has_a_link_only_when_public_app_url_is_set(client, owner, plan_id, monkeypatch):  # noqa: F811
    monkeypatch.setattr(get_settings(), "resend_api_key", "re_x")
    pid = plan_id
    monkeypatch.setattr(get_settings(), "public_app_url", "")
    assert plan_link(pid) is None
    [p] = _email_payloads("plan_ready", None, owner["id"])  # no plan: nothing to link either
    assert "/machine" not in p["text"]
    monkeypatch.setattr(get_settings(), "public_app_url", "https://app.example.com/")
    assert plan_link(pid) == f"https://app.example.com/machine?plan={pid}"
    assert plan_link(None) is None
    p = _email_payloads("plan_ready", pid, owner["id"])[-1]
    assert f"https://app.example.com/machine?plan={pid}" in p["text"] and f'href="https://app.example.com/machine?plan={pid}"' in p["html"]
    assert "token" not in p["text"].lower()  # nothing secret in the link


def test_no_link_without_public_app_url_and_text_channels_unchanged(client, owner, plan_id, monkeypatch):  # noqa: F811
    monkeypatch.setattr(get_settings(), "resend_api_key", "re_x")
    monkeypatch.setattr(get_settings(), "public_app_url", "")
    pid = plan_id
    [p] = _email_payloads("plan_ready", pid, owner["id"])
    assert "/machine?plan=" not in p["text"] + p["html"]
    # with the URL set, the message row (what SMS / Telegram / the app send) is still exactly the plain text
    monkeypatch.setattr(get_settings(), "public_app_url", "https://app.example.com")
    with SessionLocal() as db:
        msg = send(db, to_kind="owner", to_id=uuid.UUID(owner["id"]), kind="plan_ready", lang="en", text="Yes or no?", plan_id=pid)
        assert msg.text == "Yes or no?"
        db.rollback()
