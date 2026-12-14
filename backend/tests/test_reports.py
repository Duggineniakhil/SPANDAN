"""Owner reports (numbers, periods, scheduler), Telegram (link, out, in) and email. No network: fake clients."""
import uuid
from datetime import UTC, date, datetime, timedelta

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.analytics.runlog import IST
from app.api import reports as reports_api
from app.approval.state import now_utc
from app.config import get_settings
from app.db import SessionLocal
from app.main import app
from app.models import (
    AnomalyEvent,
    AuditLog,
    MaintenanceRecord,
    Message,
    MessageDelivery,
    Owner,
    Report,
    RunLogRecord,
    Telemetry,
    TelegramLink,
)
from app.locales import text as locale_text
from app.reports import ResendClient, build_report, period_range, render_email, render_text, retry_emails, run_reports
from app.telegram import BotApi, deliver_telegram, handle_update
from tests.test_agent import event_id  # noqa: F401  (fixture)
from tests.test_approval import OWNER_PHONE, plan_id  # noqa: F401  (plan_id is a fixture)
from tests.test_devices import _device, other_machine  # noqa: F401  (other_machine is a fixture)
from tests.test_sms import plan_state

MON = datetime(2026, 12, 7, 8, 30, tzinfo=IST)  # a Monday
END = date(2026, 12, 6)  # the Sunday before


class FakeTelegram:
    def __init__(self, fail: bool = False):
        self.sent: list[tuple[int, str]] = []
        self.fail = fail

    def get_me(self):
        return {"username": "spandan_test_bot"}

    def get_updates(self, offset, timeout):
        return []

    def send_message(self, chat_id, text):
        if self.fail:
            raise RuntimeError("telegram down")
        self.sent.append((chat_id, text))
        return str(len(self.sent))


class FakeEmail:
    def __init__(self, fail: bool = False):
        self.sent: list[tuple[str, str, str, str]] = []
        self.fail = fail

    def send(self, to, subject, html, text):
        if self.fail:
            raise RuntimeError("resend down")
        self.sent.append((to, subject, html, text))
        return "em_1"


@pytest.fixture
def telegram_on(monkeypatch):
    s = get_settings()
    monkeypatch.setattr(s, "telegram_bot_token", "123:abc")
    monkeypatch.setattr(s, "telegram_bot_username", "spandan_test_bot")


def at(day: date, hh: int = 12, mm: int = 0) -> datetime:
    return datetime(day.year, day.month, day.day, hh, mm, tzinfo=IST)


def load(db, owner, machine, end=END):
    return build_report(db, db.get(Owner, uuid.UUID(owner["id"])), "weekly", end)


def add_run_log(db, machine_id, day: date):
    """15 minutes logged (10 running), then a power cut of 30 minutes."""
    base = at(day, 10)
    for i in range(15):
        db.add(RunLogRecord(machine_id=machine_id, sensor_id="s1", seq=i, boot=1, uptime_s=i * 60, ts=base + timedelta(minutes=i),
                            rms_mg=10, peak_mg=20, running=i < 10, boot_start=False))
    db.add(RunLogRecord(machine_id=machine_id, sensor_id="s1", seq=15, boot=2, uptime_s=0, ts=base + timedelta(minutes=14 + 31),
                        rms_mg=0, peak_mg=0, running=False, boot_start=True))


def add_health(db, machine_id, points):
    for ts, h in points:
        db.add(Telemetry(row_id=uuid.uuid4(), machine_id=machine_id, device_id="t", ts=ts, features={}, health_index=h))


def add_event(db, machine_id, started, status) -> uuid.UUID:
    e = AnomalyEvent(machine_id=machine_id, started_at=started, status=status, source="phone")
    db.add(e)
    db.flush()
    return e.id


def add_repair(db, machine_id, done_at, problem="bearing_outer", cost=200, event=None, by="owner"):
    db.add(MaintenanceRecord(machine_id=machine_id, event_id=event, done_by=by, problem=problem, description="",
                             parts=[], cost_inr=cost, done_at=done_at))


# ---------- periods ----------

def test_period_boundaries():
    assert period_range("daily", date(2026, 12, 7)) == (date(2026, 12, 6), date(2026, 12, 6))
    assert period_range("weekly", date(2026, 12, 7)) == (date(2026, 11, 30), date(2026, 12, 6))  # Mon-Sun before
    assert period_range("weekly", date(2026, 12, 9)) == (date(2026, 11, 30), date(2026, 12, 6))
    assert period_range("weekly", date(2026, 12, 9), current=True) == (date(2026, 12, 7), date(2026, 12, 9))
    assert period_range("monthly", date(2027, 1, 1)) == (date(2026, 12, 1), date(2026, 12, 31))
    assert period_range("monthly", date(2026, 3, 1)) == (date(2026, 2, 1), date(2026, 2, 28))
    assert period_range("monthly", date(2026, 12, 9), current=True) == (date(2026, 12, 1), date(2026, 12, 9))


# ---------- numbers ----------

def test_report_numbers(owner, machine):
    mid = uuid.UUID(machine["id"])
    with SessionLocal() as db:
        add_run_log(db, mid, date(2026, 12, 2))
        add_health(db, mid, [(at(date(2026, 11, 29), 23, 59), 50), (at(date(2026, 11, 30), 0, 0), 92),
                             (at(date(2026, 12, 3)), 70), (at(date(2026, 12, 6), 23, 59), 88),
                             (at(date(2026, 12, 7), 0, 0), 10)])  # the two outside the week are ignored
        e_ok = add_event(db, mid, at(date(2026, 12, 1)), "resolved")
        add_event(db, mid, at(date(2026, 12, 2)), "false_alarm")
        add_event(db, mid, at(date(2026, 12, 3)), "diagnosed")
        add_event(db, mid, at(date(2026, 12, 8)), "resolved")  # next week (one open alert per machine)
        add_repair(db, mid, at(date(2026, 12, 1)), cost=200, event=e_ok)
        db.commit()
        rep = load(db, owner, machine)
    m, t = rep["machines"][0], rep["totals"]
    assert (m["run"]["minutes"], m["run"]["days_logged"], m["run"]["avg_minutes_per_logged_day"]) == (10, 1, 10)
    assert m["power_cuts"] == {"count": 1, "known_minutes": 30, "undated": 0}
    assert m["health"] == {"first": 92, "last": 88, "min": 70, "direction": "same"}
    assert t["alerts"] == {"count": 3, "resolved": 1, "false_alarm": 1, "open": 1}
    assert t["repairs"] == 1 and t["repairs_by_owner"] == 1 and t["repair_cost_inr"] == 200
    assert t["money_saved_inr"] == 8000 + 2 * 1500 - 200 == 10800
    assert rep["estimated"] is True and rep["start_date"] == "2026-11-30" and rep["end_date"] == "2026-12-06"


def test_health_direction_and_no_data(owner, machine):
    mid = uuid.UUID(machine["id"])
    with SessionLocal() as db:
        assert load(db, owner, machine)["totals"]["health"] == {"first": None, "last": None, "direction": None}
        add_health(db, mid, [(at(date(2026, 12, 1)), 95), (at(date(2026, 12, 5)), 80)])
        db.commit()
        assert load(db, owner, machine)["machines"][0]["health"]["direction"] == "worse"
        rep = load(db, owner, machine, end=date(2026, 12, 13))  # a week with no readings
        assert rep["machines"][0]["health"]["first"] is None
        assert "no data" in render_text(rep, "en")


def test_money_saved_rules(owner, machine):
    mid = uuid.UUID(machine["id"])
    with SessionLocal() as db:
        day = at(date(2026, 12, 2))
        e1, e2, e3, e4 = (add_event(db, mid, day, "resolved") for _ in range(4))
        add_repair(db, mid, day, problem="no_fault_found", event=e1)  # not a real fault
        add_repair(db, mid, day, problem="other", event=e2)
        add_repair(db, mid, day, problem="looseness", cost=50_000, event=e3)  # costs more than saved: floor at 0
        add_repair(db, mid, day, problem="bearing_outer", cost=None, event=e4, by="mechanic")  # no cost = 0
        add_repair(db, mid, day, problem="bearing_outer", cost=100, event=None)  # no alert: nothing prevented
        db.commit()
        t = load(db, owner, machine)["totals"]
    assert t["money_saved_inr"] == 11000 and t["repairs"] == 5


def test_text_and_email_in_every_language(owner, machine):
    with SessionLocal() as db:
        rep = load(db, owner, machine)
    from app.locales import LANGUAGES
    for lang in LANGUAGES:
        text = render_text(rep, lang)
        assert len(text) < 900 and "₹0" in text
        subject, html, plain = render_email(rep, lang)
        assert subject and "<table" in html and "<img" not in html and plain == text
    assert "Estimated money saved: ₹0" in render_text(rep, "en")


# ---------- scheduler ----------

def set_owner(owner, **fields):
    with SessionLocal() as db:
        o = db.get(Owner, uuid.UUID(owner["id"]))
        for k, v in fields.items():
            setattr(o, k, v)
        db.commit()


def tick(now, email=None) -> int:
    with SessionLocal() as db:
        return run_reports(db, now, email)


def report_msgs() -> list[Message]:
    with SessionLocal() as db:
        return list(db.scalars(select(Message).where(Message.kind == "report")))


def test_weekly_report_made_once_with_message(owner, machine):
    assert tick(MON) == 1
    assert tick(MON + timedelta(hours=3)) == 0  # idempotent
    msgs = report_msgs()
    assert len(msgs) == 1 and msgs[0].to_kind == "owner" and msgs[0].lang == "kn"
    with SessionLocal() as db:
        rep = db.scalars(select(Report)).one()
        assert (rep.period, rep.start_date, rep.end_date, rep.message_id) == ("weekly", date(2026, 11, 30), END, msgs[0].id)
        assert rep.data["estimated"] is True


def test_scheduler_respects_hour_weekday_frequency_and_machines(owner, client):
    assert tick(MON) == 0  # no machine yet
    client.post("/api/v1/machines", json={"owner_id": owner["id"], "name": "M", "sensor_id": "x1"})
    assert tick(MON.replace(hour=7, minute=59)) == 0  # before REPORT_HOUR_IST
    assert tick(MON + timedelta(days=1)) == 0  # Tuesday: not the weekly day
    set_owner(owner, report_frequency="off")
    assert tick(MON) == 0
    set_owner(owner, report_frequency="daily")
    assert tick(MON + timedelta(days=1)) == 1  # daily: yesterday, any weekday
    set_owner(owner, report_frequency="monthly")
    assert tick(MON) == 0
    assert tick(at(date(2027, 1, 1), 9)) == 1
    with SessionLocal() as db:
        assert {(r.period, r.start_date) for r in db.scalars(select(Report))} == {
            ("daily", date(2026, 12, 7)), ("monthly", date(2026, 12, 1))}


def test_email_only_when_owner_has_one(owner, machine):
    fake = FakeEmail()
    assert tick(MON, fake) == 1
    assert fake.sent == []  # no email on file
    with SessionLocal() as db:
        db.execute(Report.__table__.delete())
        db.commit()
    set_owner(owner, email="ramesh@example.com")
    assert tick(MON, fake) == 1
    assert [s[0] for s in fake.sent] == ["ramesh@example.com"]
    to, subject, html, text = fake.sent[0]
    assert "<table" in html and "ಸ್ಪಂದನ" in subject
    with SessionLocal() as db:
        d = db.scalars(select(MessageDelivery)).one()
        assert d.channel == "email" and d.sent_at and d.external_id == "em_1"


def test_email_failure_does_not_stop_the_report(owner, machine):
    set_owner(owner, email="ramesh@example.com")
    assert tick(MON, FakeEmail(fail=True)) == 1
    assert len(report_msgs()) == 1
    with SessionLocal() as db:
        d = db.scalars(select(MessageDelivery)).one()
        assert d.sent_at is None and d.attempts == 1 and "resend down" in d.error


def test_one_owner_failing_does_not_stop_others(owner, machine, other_machine, monkeypatch):  # noqa: F811
    import app.reports as rp
    real = rp.build_report

    def flaky(db, o, *a, **k):
        if o.name == "Ramesh":
            raise RuntimeError("boom")
        return real(db, o, *a, **k)
    monkeypatch.setattr(rp, "build_report", flaky)
    assert tick(MON) == 1
    assert len(report_msgs()) == 1


# ---------- catch-up ----------

LATE_KN = locale_text("owner", "report_late", "kn")


def reports_made() -> list[Report]:
    with SessionLocal() as db:
        return list(db.scalars(select(Report).order_by(Report.created_at)))


def test_on_time_report_is_not_marked_late(owner, machine):
    assert tick(MON) == 1
    assert LATE_KN not in report_msgs()[0].text and "late" not in reports_made()[0].data


def test_server_off_on_report_day_still_sends_later_marked_late(owner, machine):
    set_owner(owner, created_at=datetime(2026, 12, 1, tzinfo=UTC))
    assert tick(MON + timedelta(days=3, hours=1)) == 1  # Thursday: Monday was missed
    assert tick(MON + timedelta(days=3, hours=5)) == 0
    assert LATE_KN in report_msgs()[0].text
    assert reports_made()[0].start_date == date(2026, 11, 30) and reports_made()[0].data["late"] is True


def test_long_outage_sends_only_the_last_four_weeks_oldest_first(owner, machine):
    set_owner(owner, created_at=datetime(2026, 1, 1, tzinfo=UTC))
    assert tick(at(date(2027, 1, 4), 9)) == 4  # a Monday, five weeks after MON
    assert [r.start_date for r in reports_made()] == [date(2026, 12, 7), date(2026, 12, 14), date(2026, 12, 21),
                                                      date(2026, 12, 28)]
    assert [bool(r.data.get("late")) for r in reports_made()] == [True, True, True, False]  # the newest is on time
    assert tick(at(date(2027, 1, 4), 12)) == 0  # each once


def test_no_report_for_periods_before_the_owner_existed(owner, machine):
    set_owner(owner, created_at=datetime(2026, 12, 8, tzinfo=UTC))
    assert tick(at(date(2026, 12, 10), 9)) == 0  # Nov 30 - Dec 6 ended before the owner
    assert tick(at(date(2026, 12, 15), 9)) == 1  # Dec 7 - 13 did not
    assert [r.start_date for r in reports_made()] == [date(2026, 12, 7)]


def test_daily_catch_up_window_is_seven_days(owner, machine):
    set_owner(owner, report_frequency="daily", created_at=datetime(2026, 1, 1, tzinfo=UTC))
    assert tick(MON) == 7 and reports_made()[0].start_date == date(2026, 11, 30)


# ---------- email retry ----------

class FlakyEmail(FakeEmail):
    def __init__(self, fails: int):
        super().__init__()
        self.fails = fails

    def send(self, to, subject, html, text):
        if self.fails > 0:
            self.fails -= 1
            raise RuntimeError("resend down")
        return super().send(to, subject, html, text)


def delivery() -> MessageDelivery:
    with SessionLocal() as db:
        return db.scalars(select(MessageDelivery)).one()


def retry(client, minutes: int, hours: int = 0) -> int:
    with SessionLocal() as db:
        return retry_emails(db, client, now_utc() + timedelta(minutes=minutes, hours=hours))


def test_email_fails_twice_then_succeeds_on_third_attempt(owner, machine):
    set_owner(owner, email="ramesh@example.com")
    mail = FlakyEmail(2)
    assert tick(MON, mail) == 1
    assert delivery().attempts == 1 and delivery().sent_at is None
    assert retry(mail, 6) == 0 and delivery().attempts == 2
    assert retry(mail, 12) == 1
    d = delivery()
    assert d.attempts == 3 and d.sent_at and d.error is None and d.external_id == "em_1"
    assert [m[0] for m in mail.sent] == ["ramesh@example.com"] and mail.sent[0][1] == d.payload["subject"]
    assert retry(mail, 30) == 0  # sent: not again


def test_email_gives_up_after_three_and_audits(owner, machine):
    set_owner(owner, email="ramesh@example.com")
    assert tick(MON, FakeEmail(fail=True)) == 1
    bad = FakeEmail(fail=True)
    assert retry(bad, 6) == 0 and retry(bad, 12) == 0 and retry(bad, 18) == 0
    d = delivery()
    assert d.attempts == 3 and d.sent_at is None and "resend down" in d.error
    with SessionLocal() as db:
        assert db.scalars(select(AuditLog).where(AuditLog.action == "report_email_gave_up")).one().details["attempts"] == 3
    good = FakeEmail()
    assert retry(good, 40) == 0 and good.sent == []


def test_email_not_retried_before_five_minutes(owner, machine):
    set_owner(owner, email="ramesh@example.com")
    assert tick(MON, FakeEmail(fail=True)) == 1
    good = FakeEmail()
    assert retry(good, 4) == 0 and good.sent == [] and delivery().attempts == 1
    assert retry(good, 6) == 1


def test_email_older_than_24_hours_is_ignored(owner, machine):
    set_owner(owner, email="ramesh@example.com")
    assert tick(MON, FakeEmail(fail=True)) == 1
    good = FakeEmail()
    assert retry(good, 0, hours=25) == 0 and good.sent == [] and delivery().attempts == 1


# ---------- Telegram out ----------

def test_telegram_delivery_sent_and_message_is_the_report(owner, machine):
    set_owner(owner, telegram_chat_id=777)
    tick(MON)
    tg = FakeTelegram()
    with SessionLocal() as db:
        assert deliver_telegram(db, tg) == 1
        assert deliver_telegram(db, tg) == 0  # not twice
    assert tg.sent[0][0] == 777 and tg.sent[0][1] == report_msgs()[0].text
    with SessionLocal() as db:
        d = db.scalars(select(MessageDelivery)).one()
        assert d.channel == "telegram" and d.sent_at and d.attempts == 1


def test_telegram_failure_retried_at_most_three_times(owner, machine):
    set_owner(owner, telegram_chat_id=777)
    tick(MON)
    bad = FakeTelegram(fail=True)
    with SessionLocal() as db:
        assert [deliver_telegram(db, bad) for _ in range(5)] == [0] * 5
    with SessionLocal() as db:
        d = db.scalars(select(MessageDelivery)).one()
        assert d.attempts == 3 and d.sent_at is None and "telegram down" in d.error
        good = FakeTelegram()
        assert deliver_telegram(db, good) == 0 and good.sent == []


def test_telegram_skips_unlinked_owner_and_old_messages(owner, machine):
    tick(MON)
    tg = FakeTelegram()
    with SessionLocal() as db:
        assert deliver_telegram(db, tg) == 0  # not linked
    set_owner(owner, telegram_chat_id=777)
    with SessionLocal() as db:
        assert deliver_telegram(db, tg, now=now_utc() + timedelta(hours=2)) == 0  # too old
    assert tg.sent == []


# ---------- Telegram in ----------

def start(code, chat=777):
    return {"update_id": 1, "message": {"chat": {"id": chat, "type": "private"}, "text": f"/start {code}"}}


def say(text, chat=777):
    return {"update_id": 2, "message": {"chat": {"id": chat, "type": "private"}, "text": text}}


def make_link(owner_id, ttl=timedelta(minutes=30)) -> str:
    with SessionLocal() as db:
        link = TelegramLink(code=uuid.uuid4().hex[:20], owner_id=uuid.UUID(owner_id), expires_at=now_utc() + ttl)
        db.add(link)
        db.commit()
        return link.code


def chat_of(owner_id):
    with SessionLocal() as db:
        return db.get(Owner, uuid.UUID(owner_id)).telegram_chat_id


def test_start_links_the_chat(owner):
    tg, code = FakeTelegram(), make_link(owner["id"])
    with SessionLocal() as db:
        handle_update(db, tg, start(code))
    assert chat_of(owner["id"]) == 777 and "ಸಂಪರ್ಕ" in tg.sent[0][1]  # in the owner's language (kn)
    with SessionLocal() as db:
        assert db.get(TelegramLink, code).used_at is not None
        handle_update(db, tg, start(code, chat=888))  # the code is single-use
    assert chat_of(owner["id"]) == 777 and len(tg.sent) == 2


def test_expired_code_does_not_link(owner):
    tg, code = FakeTelegram(), make_link(owner["id"], ttl=timedelta(minutes=-1))
    with SessionLocal() as db:
        handle_update(db, tg, start(code))
        handle_update(db, tg, start("nonsense"))
    assert chat_of(owner["id"]) is None and len(tg.sent) == 2


def test_chat_moves_to_the_new_owner(owner, other_machine):  # noqa: F811
    tg = FakeTelegram()
    with SessionLocal() as db:
        handle_update(db, tg, start(make_link(owner["id"])))
        handle_update(db, tg, start(make_link(other_machine["owner_id"])))
    assert chat_of(owner["id"]) is None and chat_of(other_machine["owner_id"]) == 777


def test_telegram_yes_approves_only_for_the_linked_owner(owner, plan_id):  # noqa: F811
    tg = FakeTelegram()
    with SessionLocal() as db:
        handle_update(db, tg, say("yes", chat=999), llm_providers=[])  # a chat nobody linked
    assert plan_state(plan_id).state == "pending"
    assert "Telegram" in tg.sent[-1][1] and tg.sent[-1][0] == 999  # help reply
    set_owner(owner, telegram_chat_id=777)
    with SessionLocal() as db:
        handle_update(db, tg, say("yes", chat=777), llm_providers=[])
    plan = plan_state(plan_id)
    assert plan.state in ("approved", "executed") and plan.decided_via == "telegram"


def test_telegram_no_rejects_and_unclear_asks_again(owner, plan_id):  # noqa: F811
    set_owner(owner, telegram_chat_id=777)
    tg = FakeTelegram()
    with SessionLocal() as db:
        handle_update(db, tg, say("hmm maybe", chat=777), llm_providers=[])
    assert plan_state(plan_id).state == "pending"
    with SessionLocal() as db:
        handle_update(db, tg, say("no", chat=777), llm_providers=[])
    assert plan_state(plan_id).state == "rejected"


def test_group_chats_and_non_text_are_ignored(owner):
    tg = FakeTelegram()
    with SessionLocal() as db:
        handle_update(db, tg, {"update_id": 3, "message": {"chat": {"id": 5, "type": "group"}, "text": "yes"}})
        handle_update(db, tg, {"update_id": 4, "message": {"chat": {"id": 5, "type": "private"}, "photo": []}})
        handle_update(db, tg, {"update_id": 5})
    assert tg.sent == []


# ---------- API ----------

@pytest.fixture
def api(client):
    fake = FakeEmail()
    app.dependency_overrides[reports_api.email_client] = lambda: fake
    app.dependency_overrides[reports_api.telegram_client] = lambda: FakeTelegram()
    yield client, fake
    app.dependency_overrides.pop(reports_api.email_client, None)
    app.dependency_overrides.pop(reports_api.telegram_client, None)


def test_report_settings_roundtrip_and_validation(api, owner):
    client, _ = api
    base = f"/api/v1/owners/{owner['id']}/report-settings"
    assert client.get(base).json() == {"email": None, "report_frequency": "weekly", "telegram_linked": False,
                                       "telegram_bot": None, "email_enabled": False, "telegram_enabled": False}
    r = client.patch(base, json={"email": " ramesh@example.com ", "report_frequency": "monthly"})
    assert r.status_code == 200 and r.json()["email"] == "ramesh@example.com" and r.json()["report_frequency"] == "monthly"
    assert client.patch(base, json={"report_frequency": "daily"}).json()["email"] == "ramesh@example.com"  # kept
    assert client.patch(base, json={"email": None}).json()["email"] is None  # removed
    for bad in ({"email": "not-an-email"}, {"email": "a@b"}, {"email": "a b@c.com"}, {"report_frequency": "hourly"},
                {"extra": 1}):
        assert client.patch(base, json=bad).status_code == 422, bad
    assert client.get(f"/api/v1/owners/{uuid.uuid4()}/report-settings").status_code == 404


def test_get_report_not_stored(api, owner, machine):
    client, _ = api
    r = client.get(f"/api/v1/owners/{owner['id']}/report", params={"period": "weekly"})
    assert r.status_code == 200
    body = r.json()
    assert body["period"] == "weekly" and body["current"] is False and body["text"] and body["estimated"] is True
    assert len(body["machines"]) == 1
    assert client.get(f"/api/v1/owners/{owner['id']}/report", params={"period": "yearly"}).status_code == 422
    assert client.get(f"/api/v1/owners/{owner['id']}/report", params={"current": True}).json()["current"] is True
    with SessionLocal() as db:
        assert db.scalars(select(Report)).first() is None


def test_send_now_makes_message_emails_and_is_rate_limited(api, owner, machine, telegram_on):
    client, fake = api
    url = f"/api/v1/owners/{owner['id']}/report/send"
    r = client.post(url, params={"period": "weekly"})
    assert r.status_code == 200 and r.json()["channels"] == ["app"] and fake.sent == []  # no email on file
    assert r.json()["skipped"] == {"email": "no email address saved", "telegram": "not connected"}
    set_owner(owner, email="ramesh@example.com", telegram_chat_id=5)
    r = client.post(url)
    assert r.json()["channels"] == ["app", "telegram", "email"]
    assert r.json()["skipped"] == {}
    assert [s[0] for s in fake.sent] == ["ramesh@example.com"]
    assert r.json()["report"]["current"] is True
    msgs = client.get(f"/api/v1/owners/{owner['id']}/messages").json()
    assert sum(m["kind"] == "report" for m in msgs) == 2
    for _ in range(3):
        assert client.post(url).status_code == 200
    assert client.post(url).status_code == 429  # 5 a day
    with SessionLocal() as db:
        assert db.scalars(select(Report)).first() is None  # a running period is never stored


def test_send_now_says_why_telegram_was_skipped_without_a_bot(api, owner, machine):
    client, _ = api
    set_owner(owner, telegram_chat_id=5)  # linked earlier, but this server has no bot token
    r = client.post(f"/api/v1/owners/{owner['id']}/report/send")
    assert r.json()["channels"] == ["app"]
    assert "TELEGRAM_BOT_TOKEN" in r.json()["skipped"]["telegram"]


def test_telegram_link_and_unlink(api, owner, telegram_on):
    client, _ = api
    r = client.post(f"/api/v1/owners/{owner['id']}/telegram/link")
    assert r.status_code == 200
    body = r.json()
    assert body["url"] == f"https://t.me/spandan_test_bot?start={body['code']}"
    with SessionLocal() as db:
        handle_update(db, FakeTelegram(), start(body["code"]))
    s = client.get(f"/api/v1/owners/{owner['id']}/report-settings").json()
    assert s["telegram_linked"] is True and s["telegram_bot"] == "spandan_test_bot" and s["telegram_enabled"] is True
    assert client.delete(f"/api/v1/owners/{owner['id']}/telegram").json()["telegram_linked"] is False
    assert chat_of(owner["id"]) is None


def test_telegram_link_unavailable_when_not_configured(api, owner):
    client, _ = api
    assert client.post(f"/api/v1/owners/{owner['id']}/telegram/link").status_code == 503


def test_another_owners_device_gets_403_on_every_new_route(api, owner, other_machine, telegram_on):  # noqa: F811
    client, _ = api
    _, phone = _device(client, other_machine["owner_id"])
    o = owner["id"]
    for method, path, kw in [
        ("get", f"/api/v1/owners/{o}/report", {}), ("post", f"/api/v1/owners/{o}/report/send", {}),
        ("get", f"/api/v1/owners/{o}/report-settings", {}),
        ("patch", f"/api/v1/owners/{o}/report-settings", {"json": {"report_frequency": "off"}}),
        ("post", f"/api/v1/owners/{o}/telegram/link", {}), ("delete", f"/api/v1/owners/{o}/telegram", {}),
    ]:
        assert getattr(phone, method)(path, **kw).status_code == 403, (method, path)
    assert phone.get(f"/api/v1/owners/{other_machine['owner_id']}/report-settings").status_code == 200


# ---------- HTTP shapes ----------

def test_resend_and_bot_requests(monkeypatch):
    calls = []

    def fake_post(url, **kw):
        calls.append((url, kw))
        return httpx.Response(200, json={"id": "em_9", "ok": True, "result": {"message_id": 42}},
                              request=httpx.Request("POST", url))
    monkeypatch.setattr(httpx, "post", fake_post)
    s = get_settings().model_copy(update={"resend_api_key": "re_key", "report_from_email": "SPANDAN <a@b.dev>"})
    assert ResendClient(s).send("o@x.com", "Sub", "<b>h</b>", "t") == "em_9"
    url, kw = calls[0]
    assert url == "https://api.resend.com/emails" and kw["headers"]["Authorization"] == "Bearer re_key"
    assert kw["json"] == {"from": "SPANDAN <a@b.dev>", "to": ["o@x.com"], "subject": "Sub", "html": "<b>h</b>", "text": "t"}
    assert BotApi("T0K").send_message(5, "hi") == "42"
    assert calls[1][0] == "https://api.telegram.org/botT0K/sendMessage" and calls[1][1]["json"] == {"chat_id": 5, "text": "hi"}


def test_bot_long_poll_sends_telegrams_timeout_and_waits_longer(monkeypatch):
    calls = []

    def fake_post(url, **kw):
        calls.append((url, kw))
        return httpx.Response(200, json={"ok": True, "result": []}, request=httpx.Request("POST", url))
    monkeypatch.setattr(httpx, "post", fake_post)
    assert BotApi("T0K").get_updates(7, 25) == []
    url, kw = calls[0]
    assert url.endswith("/getUpdates")
    assert kw["json"] == {"offset": 7, "timeout": 25, "allowed_updates": ["message"]}  # Telegram's long-poll seconds
    assert kw["timeout"] == 35  # our HTTP wait: longer than the long poll
