"""Owner ends a booked visit: 'mechanic did not come' and 'cancel visit'; removed machine; planner bad types."""
import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy import select

from app.agent.tools import execute
from app.db import SessionLocal
from app.matching import declined_for
from app.models import AnomalyEvent, AuditLog, Job, Machine, MechanicSlot, Plan
from fastapi.testclient import TestClient
from app.main import app
from tests.test_agent import FakeProvider, _ctx, event_id, good_script  # noqa: F401  (fixture)
from tests.test_approval import plan_id  # noqa: F401  (fixture)
from tests.test_devices import _device
from tests.test_feedback import job_id  # noqa: F401  (fixture)
from tests.test_mechanic_accounts import owner_messages


def _start_at(job_id, when):
    with SessionLocal() as db:
        db.get(MechanicSlot, db.get(Job, job_id).slot_id).start_at = when
        db.commit()


def test_no_show_needs_the_visit_time_to_pass(client, owner, event_id, job_id):  # noqa: F811
    _, phone = _device(client, owner["id"])
    r = phone.post(f"/api/v1/jobs/{job_id}/no-show")
    assert r.status_code == 409 and r.json()["detail"] == "The visit time has not passed yet"
    _start_at(job_id, datetime.now(UTC) - timedelta(hours=1))
    r = phone.post(f"/api/v1/jobs/{job_id}/no-show")
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["status"] == "no_show" and j["answered_by"] == "owner" and j["part_status"] == "cancelled"
    with SessionLocal() as db:
        job = db.get(Job, job_id)
        assert db.get(MechanicSlot, job.slot_id).status == "free"
        assert db.get(Plan, job.plan_id).state == "cancelled"
        assert db.get(AnomalyEvent, event_id).status == "diagnosed"
        assert declined_for(db, event_id) == {job.mechanic_id}  # never offered this alert again
        assert db.scalar(select(AuditLog.id).where(AuditLog.action == "job_no_show")) is not None
    assert "mechanic_declined" in [m["kind"] for m in owner_messages(client, owner)]
    assert phone.post(f"/api/v1/jobs/{job_id}/no-show").status_code == 409


def test_cancel_before_the_visit_frees_everything_and_keeps_the_mechanic(client, owner, event_id, job_id):  # noqa: F811
    _, phone = _device(client, owner["id"])
    r = phone.post(f"/api/v1/jobs/{job_id}/cancel")
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "cancelled" and r.json()["part_status"] == "cancelled"
    with SessionLocal() as db:
        job = db.get(Job, job_id)
        assert db.get(MechanicSlot, job.slot_id).status == "free"
        assert db.get(Plan, job.plan_id).state == "cancelled"
        assert db.get(AnomalyEvent, event_id).status == "diagnosed"
        assert declined_for(db, event_id) == set()  # not the mechanic's fault
        assert db.scalar(select(AuditLog.id).where(AuditLog.action == "job_cancelled")) is not None
    mid = client.get(f"/api/v1/events/{event_id}").json()["jobs"][0]["id"]
    assert mid == str(job_id)


def test_cancel_refused_after_the_visit_time_or_inspection(client, owner, job_id):  # noqa: F811
    _, phone = _device(client, owner["id"])
    with SessionLocal() as db:
        mid = db.get(Job, job_id).mechanic_id
    assert client.post(f"/api/v1/mechanics/{mid}/jobs/{job_id}/inspection", json={"confirmed": True}).status_code == 200
    assert phone.post(f"/api/v1/jobs/{job_id}/cancel").status_code == 409


def test_cancel_refused_once_the_visit_time_has_passed(client, owner, job_id):  # noqa: F811
    _, phone = _device(client, owner["id"])
    _start_at(job_id, datetime.now(UTC) - timedelta(minutes=5))
    assert phone.post(f"/api/v1/jobs/{job_id}/cancel").status_code == 409


def test_member_mechanic_and_other_owner_cannot_end_a_visit(client, owner, machine, job_id):  # noqa: F811
    _, main = _device(client, owner["id"])
    code = main.post(f"/api/v1/owners/{owner['id']}/pairing-code").json()["code"]
    r = TestClient(app).post("/api/v1/pair", json={"code": code, "phone": "+919876543210", "name": "Son"}).json()
    son = TestClient(app, headers={"Authorization": f"Bearer {r['token']}"})
    other = client.post("/api/v1/owners", json={"name": "S", "phone": "+919811112222", "language": "hi",
                                                "spending_limit_inr": 2000}).json()
    _, stranger = _device(client, other["id"])
    for who in (son, stranger):
        for path in ("cancel", "no-show"):
            assert who.post(f"/api/v1/jobs/{job_id}/{path}").status_code == 403


def test_removed_machine_gets_no_plan_and_closes_its_alerts(client, owner, machine, event_id):  # noqa: F811
    _, phone = _device(client, owner["id"])
    assert phone.post(f"/api/v1/machines/{machine['id']}/remove").status_code == 200
    with SessionLocal() as db:
        assert db.get(AnomalyEvent, event_id).status == "resolved"
    # even if an alert is open again, the planner stops
    with SessionLocal() as db:
        db.get(AnomalyEvent, event_id).status = "diagnosed"
        db.commit()
        from app.agent.planner import run_planner
        res = run_planner(db, event_id, providers=[FakeProvider("fake", good_script)])
        assert res.status == "skipped" and "removed" in res.reason
        assert db.scalar(select(Plan.id).where(Plan.event_id == event_id)) is None
    assert phone.patch(f"/api/v1/machines/{machine['id']}", json={"name": "x"}).status_code == 409
    r = client.post(f"/api/v1/alerts/{event_id}/false-alarm", json={"from_phone": "+919876543210"})
    assert r.status_code == 409 and r.json()["detail"] == "This machine was removed"


def test_wrongly_typed_tool_arguments_are_tool_errors(event_id):  # noqa: F811
    with SessionLocal() as db:
        ctx = _ctx(db, event_id)
        for name, args in (("request_quote", {"dealer_id": str(uuid.uuid4()), "part_code": "6205-2RS", "qty": "1"}),
                           ("submit_plan", {"quote_id": None, "slot_id": "x", "fault_code": "a", "summary_en": "s",
                                            "voice_script": "v"}),
                           ("submit_plan", {"quote_id": "none", "slot_id": "x", "fault_code": ["a"], "summary_en": "s",
                                            "voice_script": "v"})):
            result, is_error = execute(ctx, name, args)
            assert is_error and "Bad argument types" in result["error"], (name, result)
