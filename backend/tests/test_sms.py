"""Owner messages out by WhatsApp/SMS (outbox) and the owner's text reply back in (Twilio webhook)."""
import asyncio
import base64
import hashlib
import hmac
import uuid
from datetime import timedelta

import pytest
from sqlalchemy import select

from app.api import voice as voice_api
from app.config import get_settings
from app.db import SessionLocal
from app.main import app
from app.models import AuditLog, Message, Plan
from app.sms.delivery import MAX_ATTEMPTS, deliver_pending, e164
from app.approval.state import now_utc
from tests.test_agent import event_id  # noqa: F401  (fixture)
from tests.test_approval import OWNER_PHONE, plan_id  # noqa: F401  (plan_id is a fixture)
from tests.test_voice import FakeVoice, tone_wav
from app.api import sms as sms_api

BASE = "https://spandan.test"
TOKEN = "test-auth-token"


class FakeSender:
    channel = "whatsapp"

    def __init__(self, fail: bool = False):
        self.sent: list[tuple[str, str]] = []
        self.fail = fail

    def send(self, to_phone: str, body: str) -> str:
        if self.fail:
            raise RuntimeError("provider down")
        self.sent.append((to_phone, body))
        return f"SM{len(self.sent)}"


@pytest.fixture
def twilio(monkeypatch):
    s = get_settings()
    for k, v in {"twilio_account_sid": "AC1", "twilio_auth_token": TOKEN,
                 "twilio_from": "whatsapp:+14155238886", "public_base_url": BASE}.items():
        monkeypatch.setattr(s, k, v)
    app.dependency_overrides[voice_api.llm_providers] = lambda: []  # keywords only, no LLM
    yield
    app.dependency_overrides.clear()


def sign(path: str, params: dict) -> str:
    data = BASE + path + "".join(k + params[k] for k in sorted(params))
    return base64.b64encode(hmac.new(TOKEN.encode(), data.encode(), hashlib.sha1).digest()).decode()


def text_reply(client, body: str, phone: str = OWNER_PHONE, signature: str | None = None, **extra):
    path = "/api/v1/webhooks/twilio"
    params = {"From": f"whatsapp:{phone}", "Body": body, "MessageSid": "SM" + uuid.uuid4().hex, **extra}
    return client.post(path, data=params, headers={"X-Twilio-Signature": signature or sign(path, params)})


def owner_msgs(kind: str = "") -> list[Message]:
    """Owner messages of this kind ("reply_" matches every reply kind; "" matches all)."""
    with SessionLocal() as db:
        msgs = db.scalars(select(Message).where(Message.to_kind == "owner").order_by(Message.created_at))
        return [m for m in msgs if m.kind == kind or (kind.endswith("_") or not kind) and m.kind.startswith(kind)]


def plan_state(pid) -> Plan:
    with SessionLocal() as db:
        return db.get(Plan, pid)


def test_e164():
    assert e164("9876543210") == "+919876543210"
    assert e164("+91 98765 43210") == "+919876543210"


# ---------- out ----------

def test_plan_text_goes_to_the_owner_once(plan_id):  # noqa: F811
    [msg] = owner_msgs("plan_ready")
    assert msg.text == plan_state(plan_id).voice_script["text"]
    fake = FakeSender()
    with SessionLocal() as db:
        assert deliver_pending(db, fake) >= 1
        assert deliver_pending(db, fake) == 0  # never sent twice
    assert (OWNER_PHONE, msg.text) in fake.sent
    [msg] = owner_msgs("plan_ready")
    assert msg.sent_at is not None and msg.channel == "whatsapp" and msg.external_id.startswith("SM")


def test_failed_sends_are_retried_then_given_up(plan_id):  # noqa: F811
    with SessionLocal() as db:
        for _ in range(MAX_ATTEMPTS + 1):
            assert deliver_pending(db, FakeSender(fail=True)) == 0
        assert deliver_pending(db, FakeSender()) == 0  # gave up: no endless retries
        fails = db.scalars(select(AuditLog).where(AuditLog.action == "message_send_failed")).all()
        undelivered = db.scalars(select(AuditLog).where(AuditLog.action == "message_undelivered")).all()
    assert fails and all(m.send_attempts == MAX_ATTEMPTS and m.sent_at is None for m in owner_msgs())
    assert len(undelivered) == len(owner_msgs())  # one "gave up" record per message, for support to follow up


def test_fleet_counts_undelivered_messages(client, plan_id):  # noqa: F811
    with SessionLocal() as db:
        for _ in range(MAX_ATTEMPTS):
            deliver_pending(db, FakeSender(fail=True))
    assert client.get("/api/v1/stats").json()["undelivered_messages"] == len(owner_msgs())


def test_old_messages_are_not_sent_when_delivery_is_turned_on(plan_id):  # noqa: F811
    with SessionLocal() as db:
        assert deliver_pending(db, FakeSender(), now=now_utc() + timedelta(hours=2)) == 0


# ---------- in ----------

def test_whatsapp_yes_approves(client, twilio, plan_id):  # noqa: F811
    r = text_reply(client, "ಹೌದು")
    assert r.status_code == 200 and "<Response/>" in r.text
    plan = plan_state(plan_id)
    assert plan.state in ("approved", "executed") and plan.decided_via == "whatsapp"
    assert owner_msgs("booking_confirmed")  # the outcome goes out by the outbox like any message


def test_whatsapp_no_rejects(client, twilio, plan_id):  # noqa: F811
    text_reply(client, "नहीं")
    assert plan_state(plan_id).state == "rejected"
    assert owner_msgs("rejected")


def test_unclear_is_asked_again_then_sent_to_the_buttons(client, twilio, plan_id):  # noqa: F811
    for _ in range(3):
        text_reply(client, "hmm")
    assert [m.kind for m in owner_msgs("reply_")] == ["reply_reask", "reply_reask", "reply_use_buttons"]
    assert plan_state(plan_id).state == "pending"  # never approved by guess


def test_stranger_cannot_approve_and_gets_no_answer(client, twilio, plan_id):  # noqa: F811
    text_reply(client, "yes", phone="+919000000001")
    assert plan_state(plan_id).state == "pending"
    assert not owner_msgs("reply_")
    with SessionLocal() as db:
        assert db.scalar(select(AuditLog).where(AuditLog.action == "text_reply_unknown_number"))


def test_bad_signature_is_refused(client, twilio, plan_id):  # noqa: F811
    assert text_reply(client, "ಹೌದು", signature="forged").status_code == 403
    assert plan_state(plan_id).state == "pending"


def test_webhook_is_off_without_twilio(client, plan_id):  # noqa: F811
    assert text_reply(client, "ಹೌದು").status_code == 404


# ---------- WhatsApp voice notes ----------

def voice_note(client, monkeypatch, transcript: str | None, url: str = "https://api.twilio.com/2010-04-01/Accounts/AC1/Messages/MM1/Media/ME1"):
    fake = FakeVoice(replies=[transcript] if transcript is not None else [], fail_stt=transcript is None)
    app.dependency_overrides[voice_api.voice_provider] = lambda: fake

    async def fetch(u, settings):
        assert u == url
        return tone_wav()
    monkeypatch.setattr(sms_api, "fetch_media", fetch)
    return text_reply(client, "", NumMedia="1", MediaContentType0="audio/ogg", MediaUrl0=url)


def test_whatsapp_voice_note_yes_approves(client, twilio, plan_id, monkeypatch, tmp_path):  # noqa: F811
    monkeypatch.setattr(get_settings(), "voice_dir", str(tmp_path))
    assert voice_note(client, monkeypatch, "ಹೌದು").status_code == 200
    plan = plan_state(plan_id)
    assert plan.state in ("approved", "executed") and plan.decided_via == "voice"
    assert owner_msgs("booking_confirmed")


def test_whatsapp_voice_note_unclear_is_asked_again(client, twilio, plan_id, monkeypatch, tmp_path):  # noqa: F811
    monkeypatch.setattr(get_settings(), "voice_dir", str(tmp_path))
    voice_note(client, monkeypatch, "hmm")
    assert [m.kind for m in owner_msgs("reply_")] == ["reply_reask"]
    assert plan_state(plan_id).state == "pending"


def test_whatsapp_voice_note_without_speech_to_text_points_to_buttons(client, twilio, plan_id, monkeypatch, tmp_path):  # noqa: F811
    monkeypatch.setattr(get_settings(), "voice_dir", str(tmp_path))
    voice_note(client, monkeypatch, None)  # STT fails
    assert [m.kind for m in owner_msgs("reply_")] == ["reply_use_buttons"]
    assert plan_state(plan_id).state == "pending"


def test_media_is_only_fetched_from_twilio():
    from app.voice.audio import AudioError
    with pytest.raises(AudioError):
        asyncio.run(sms_api.fetch_media("https://evil.example/steal", get_settings()))
