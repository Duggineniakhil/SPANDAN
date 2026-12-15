"""Learned normal stored on the machine; a booked mechanic must answer in time."""
from datetime import UTC, datetime, timedelta

from fastapi.testclient import TestClient
from sqlalchemy import select

from app.approval.executor import reply_deadline
from app.approval.sweep import sweep
from app.db import SessionLocal
from app.main import app
from app.matching import declined_for
from app.models import AnomalyEvent, AuditLog, Job, MechanicSlot, Plan
from tests.test_agent import event_id  # noqa: F401  (fixture)
from tests.test_approval import owner_messages, plan_id  # noqa: F401  (fixture)
from tests.test_devices import _device as device
from tests.test_devices import other_machine  # noqa: F401  (fixture)
from tests.test_feedback import job_id  # noqa: F401  (fixture)

BODY = {"anomaly_threshold": 0.8, "model_version": "ae-v1"}


# ---------- learned normal ----------

def test_baseline_is_stored_read_and_cleared(client, owner, machine, other_machine):  # noqa: F811
    mid = machine["id"]
    blob = {"source": "bluetooth", "baseline": {"mean": [1.0, 2.0], "tempC": 41.5}}
    assert client.get(f"/api/v1/machines/{mid}/baseline").json()["baseline_model"] is None
    client.post(f"/api/v1/machines/{mid}/baseline/start")
    assert client.post(f"/api/v1/machines/{mid}/baseline/complete", json={**BODY, "baseline": blob}).status_code == 200
    got = client.get(f"/api/v1/machines/{mid}/baseline").json()
    assert got["baseline_model"] == blob and got["anomaly_threshold"] == 0.8 and got["baseline_done_at"]
    assert "baseline_model" not in client.get(f"/api/v1/machines/{mid}").json()
    # the owner's phones (main and member) read it; another owner's phone does not
    _, phone = device(client, owner["id"])
    assert phone.get(f"/api/v1/machines/{mid}/baseline").json()["baseline_model"] == blob
    _, stranger = device(client, other_machine["owner_id"])
    assert stranger.get(f"/api/v1/machines/{mid}/baseline").status_code == 403
    code = phone.post(f"/api/v1/owners/{owner['id']}/pairing-code").json()["code"]
    joined = TestClient(app).post("/api/v1/pair", json={"code": code, "phone": "+919876543210", "name": "Son"})
    assert joined.status_code == 201, joined.text
    member = TestClient(app, headers={"Authorization": f"Bearer {joined.json()['token']}"})
    assert member.get(f"/api/v1/machines/{mid}/baseline").json()["baseline_model"] == blob
    # a new learning round clears it
    client.post(f"/api/v1/machines/{mid}/baseline/start")
    assert client.get(f"/api/v1/machines/{mid}/baseline").json()["baseline_model"] is None


def test_baseline_over_64kb_is_refused(client, machine):
    mid = machine["id"]
    client.post(f"/api/v1/machines/{mid}/baseline/start")
    r = client.post(f"/api/v1/machines/{mid}/baseline/complete",
                    json={**BODY, "baseline": {"w": "x" * 70000}})
    assert r.status_code == 422


# ---------- mechanic must answer ----------

def test_reply_deadline():
    t, hour = datetime(2026, 1, 1, 9, tzinfo=UTC), timedelta(hours=1)
    assert reply_deadline(t, t + 48 * hour) == t + 2 * hour                  # normal: booking + 2 h
    assert reply_deadline(t, t + 4 * hour) == t + hour                       # visit soon: slot - 3 h
    assert reply_deadline(t, t + 2 * hour) == t + timedelta(minutes=30)      # never under 30 min


def test_job_has_reply_by(client, job_id):  # noqa: F811
    with SessionLocal() as db:
        job = db.get(Job, job_id)
        slot = db.get(MechanicSlot, job.slot_id)
        assert job.reply_by is not None and job.reply_by - datetime.now(UTC) <= timedelta(hours=2, minutes=1)
        assert job.reply_by <= max(slot.start_at - timedelta(hours=3), datetime.now(UTC) + timedelta(minutes=31))
    jobs = client.get(f"/api/v1/mechanics/{_mech(job_id)}/jobs").json()
    assert jobs[0]["reply_by"] is not None


def _mech(job_id):
    with SessionLocal() as db:
        return db.get(Job, job_id).mechanic_id


def _late(job_id, **cols):
    with SessionLocal() as db:
        job = db.get(Job, job_id)
        job.reply_by = datetime.now(UTC) - timedelta(minutes=1)
        for k, v in cols.items():
            setattr(job, k, v)
        db.commit()


def test_no_reply_is_a_decline(client, owner, event_id, job_id):  # noqa: F811
    with SessionLocal() as db:
        assert sweep(db).no_reply == 0  # not late yet
    _late(job_id)
    with SessionLocal() as db:
        r = sweep(db)
    assert r.no_reply == 1 and r.replan == [event_id]
    with SessionLocal() as db:
        job = db.get(Job, job_id)
        assert job.status == "declined" and job.part_status == "cancelled" and job.answered_by == "no_reply"
        assert db.get(MechanicSlot, job.slot_id).status == "free"
        assert db.get(Plan, job.plan_id).state == "cancelled"
        assert db.get(AnomalyEvent, event_id).status == "diagnosed"
        assert declined_for(db, event_id) == {job.mechanic_id}  # never offered again for this alert
        log = db.scalar(select(AuditLog).where(AuditLog.action == "job_no_reply"))
        assert log is not None and log.actor == "system"
    assert "mechanic_no_reply" in [m["kind"] for m in owner_messages(client, owner)]
    with SessionLocal() as db:
        assert sweep(db).no_reply == 0  # only once


def test_accepted_job_is_never_touched_by_the_sweep(client, job_id):  # noqa: F811
    _late(job_id, accepted_at=datetime.now(UTC))
    with SessionLocal() as db:
        assert sweep(db).no_reply == 0
        assert db.get(Job, job_id).status == "scheduled"


