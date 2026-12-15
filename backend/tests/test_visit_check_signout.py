"""'Did the mechanic come?' reminder (sweep) and a phone signing itself out."""
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.approval.sweep import sweep
from app.db import SessionLocal
from app.main import app
from app.models import AnomalyEvent, Device, Job, MechanicSlot, Message
from app.security import hash_token
from tests.test_agent import event_id  # noqa: F401  (fixture)
from tests.test_approval import plan_id  # noqa: F401  (fixture)
from tests.test_devices import _device as device
from tests.test_devices import other_machine  # noqa: F401  (fixture)
from tests.test_feedback import job_id  # noqa: F401  (fixture)


def _checks() -> int:
    with SessionLocal() as db:
        return len(db.scalars(select(Message).where(Message.kind == "visit_check")).all())


def _start(job_id):
    with SessionLocal() as db:  # accepted: an unanswered job would be declined by the sweep first
        db.get(Job, job_id).accepted_at = datetime.now(UTC)
        db.commit()
        return db.get(MechanicSlot, db.get(Job, job_id).slot_id).start_at


def test_visit_check_once_after_two_hours(client, owner, job_id):  # noqa: F811
    start = _start(job_id)
    with SessionLocal() as db:
        sweep(db, now=start + timedelta(hours=1, minutes=59))
    assert _checks() == 0
    with SessionLocal() as db:
        sweep(db, now=start + timedelta(hours=2, minutes=1))
        sweep(db, now=start + timedelta(hours=5))
    assert _checks() == 1
    with SessionLocal() as db:
        msg = db.scalars(select(Message).where(Message.kind == "visit_check")).one()
        assert "SPANDAN" in msg.text and msg.to_kind == "owner" and msg.lang == "kn"
        job = db.get(Job, job_id)
        assert job.status == "scheduled"  # nothing else changes


@pytest.mark.parametrize("status", ["done", "declined", "no_show", "cancelled"])
def test_no_visit_check_for_a_finished_job(client, owner, job_id, status):  # noqa: F811
    with SessionLocal() as db:
        db.get(Job, job_id).status = status
        db.commit()
    with SessionLocal() as db:
        sweep(db, now=_start(job_id) + timedelta(hours=3))
    assert _checks() == 0


def _member(client, owner, main):
    code = main.post(f"/api/v1/owners/{owner['id']}/pairing-code").json()["code"]
    j = TestClient(app).post("/api/v1/pair", json={"code": code, "phone": "+919876543210", "name": "Son"})
    assert j.status_code == 201, j.text
    return TestClient(app, headers={"Authorization": f"Bearer {j.json()['token']}"})


def test_member_signs_out(client, owner):
    _, main = device(client, owner["id"])
    member = _member(client, owner, main)
    url = f"/api/v1/owners/{owner['id']}/devices/current/sign-out"
    assert member.get(f"/api/v1/owners/{owner['id']}").status_code == 200
    r = member.post(url)
    assert r.status_code == 200 and r.json() == {"ok": True}
    assert member.get(f"/api/v1/owners/{owner['id']}").status_code == 401
    assert main.get(f"/api/v1/owners/{owner['id']}").status_code == 200  # others are untouched


def test_main_signs_out_but_others_still_work(client, owner):
    _, main = device(client, owner["id"])
    _, other = device(client, owner["id"])
    assert main.post(f"/api/v1/owners/{owner['id']}/devices/current/sign-out").json() == {"ok": True}
    assert main.get(f"/api/v1/owners/{owner['id']}").status_code == 401
    assert other.get(f"/api/v1/owners/{owner['id']}").status_code == 200


def test_sign_out_edges(client, owner, other_machine):  # noqa: F811
    _, phone = device(client, owner["id"])
    assert phone.post(f"/api/v1/owners/{other_machine['owner_id']}/devices/current/sign-out").status_code == 403
    assert phone.get(f"/api/v1/owners/{owner['id']}").status_code == 200  # the refused call revoked nothing
    assert client.post(f"/api/v1/owners/{owner['id']}/devices/current/sign-out").status_code == 404  # admin: no device


def test_mechanic_token_cannot_sign_out(client, owner, job_id):  # noqa: F811
    with SessionLocal() as db:
        mech_id = db.get(Job, job_id).mechanic_id
        db.add(Device(id=uuid.uuid4(), mechanic_id=mech_id, name="m", role="mechanic", token_hash=hash_token("mtok")))
        db.commit()
    m = TestClient(app, headers={"Authorization": "Bearer mtok"})
    assert m.post(f"/api/v1/owners/{owner['id']}/devices/current/sign-out").status_code == 403
