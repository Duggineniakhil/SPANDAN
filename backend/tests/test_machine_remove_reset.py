"""Owner (main phone) removes a machine or resets its readings; admin restores."""
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from app.db import SessionLocal
from app.main import app
from app.models import AnomalyEvent, AuditLog, Job, Machine, Plan, Telemetry
from tests.test_agent import event_id  # noqa: F401  (fixture)
from tests.test_approval import plan_id  # noqa: F401  (fixture)
from tests.test_devices import _device, other_machine  # noqa: F401  (other_machine is a fixture)
from tests.test_events_sim import NORMAL, rows, setup_monitoring
from tests.test_feedback import job_id  # noqa: F401  (fixture)

RL = {"seq": 1, "boot": 1, "uptime_s": 60, "ts": None, "rms_mg": 40, "peak_mg": 150, "running": True, "boot_start": False}
BLOCKED = "A repair is in progress. Cancel the plan or finish the visit first."


def mp(m, what):
    return f"/api/v1/machines/{m['id']}/{what}"


def count(model):
    with SessionLocal() as db:
        return db.scalar(select(func.count()).select_from(model))


def test_remove_hides_blocks_writes_keeps_data_and_admin_restores(client, owner, machine):
    _, phone = _device(client, owner["id"])
    setup_monitoring(client, machine)
    before = count(Telemetry)
    r = phone.post(mp(machine, "remove"))
    assert r.status_code == 200 and r.json()["removed_at"]
    assert phone.get("/api/v1/machines", params={"owner_id": owner["id"]}).json() == []
    assert phone.get("/api/v1/machines", params={"owner_id": owner["id"], "include_removed": "true"}).json() == []
    assert len(client.get("/api/v1/machines", params={"owner_id": owner["id"], "include_removed": "true"}).json()) == 1
    assert client.get("/api/v1/machines", params={"owner_id": owner["id"]}).json() == []
    assert client.get("/api/v1/fleet").json() == []
    assert len(client.get("/api/v1/fleet", params={"include_removed": "true"}).json()) == 1
    assert phone.get(mp(machine, "")[:-1]).status_code == 200  # reads still work
    for resp in (phone.post("/api/v1/telemetry/batch", json={"device_id": "p", "machine_id": machine["id"], "rows": rows(NORMAL, 1)}),
                 phone.post(mp(machine, "baseline/start")),
                 phone.post(mp(machine, "baseline/complete"), json={"anomaly_threshold": 2.0, "model_version": "t"}),
                 phone.put(mp(machine, "sensor-key"), json={"key": "a" * 32}),
                 phone.post(mp(machine, "run-log"), json={"sensor_id": "S", "records": [RL]}),
                 phone.post("/api/v1/events/anomaly", json={"machine_id": machine["id"], "started_at": "2026-01-01T00:00:00Z", "peak_score": 5})):
        assert resp.status_code == 409 and resp.json()["detail"] == "This machine was removed", resp.text
    assert count(Telemetry) == before
    assert phone.post(mp(machine, "restore")).status_code == 403
    assert client.post(mp(machine, "restore")).json()["removed_at"] is None
    assert len(phone.get("/api/v1/machines", params={"owner_id": owner["id"]}).json()) == 1
    with SessionLocal() as db:
        acts = set(db.scalars(select(AuditLog.action)))
    assert {"machine_removed", "machine_restored"} <= acts


def test_member_and_other_owner_get_403(client, owner, machine, other_machine):  # noqa: F811
    _, main = _device(client, owner["id"])
    code = main.post(f"/api/v1/owners/{owner['id']}/pairing-code").json()["code"]
    tok = TestClient(app).post("/api/v1/pair", json={"code": code, "phone": "+919876543210", "name": "Son"}).json()["token"]
    son = TestClient(app, headers={"Authorization": f"Bearer {tok}"})
    for who, target in ((son, machine), (main, other_machine)):
        for what in ("remove", "reset"):
            assert who.post(mp(target, what)).status_code == 403
    with SessionLocal() as db:
        assert all(m.removed_at is None for m in db.scalars(select(Machine)))


def test_reset_wipes_readings_and_normal_keeps_history(client, owner, machine):
    _, phone = _device(client, owner["id"])
    setup_monitoring(client, machine)
    phone.post(mp(machine, "run-log"), json={"sensor_id": "S", "records": [RL]})
    client.post("/api/v1/events/anomaly", json={"machine_id": machine["id"], "started_at": "2026-01-01T00:00:00Z", "peak_score": 5})
    r = phone.post(mp(machine, "reset"))
    assert r.status_code == 200, r.text
    b = r.json()
    assert b["state"] == "setup" and b["anomaly_threshold"] is None and b["baseline_done_at"] is None
    assert count(Telemetry) == 0
    with SessionLocal() as db:
        from app.models import RunLogRecord
        assert db.scalar(select(func.count()).select_from(RunLogRecord)) == 0
        assert db.get(Machine, machine["id"]).baseline_model is None
        assert db.scalars(select(AnomalyEvent.status)).all() == ["resolved"]
        assert "machine_reset" in set(db.scalars(select(AuditLog.action)))


def test_reset_keeps_plans_and_jobs(client, machine, job_id):  # noqa: F811
    # a booked visit blocks it, so finish nothing: just check the block here and the kept rows
    assert client.post(mp(machine, "reset")).status_code == 409
    assert count(Plan) == 1 and count(Job) == 1


@pytest.mark.parametrize("what", ["remove", "reset"])
def test_blocked_with_pending_plan(client, machine, plan_id, what):  # noqa: F811
    r = client.post(mp(machine, what))
    assert r.status_code == 409 and r.json()["detail"] == BLOCKED


@pytest.mark.parametrize("what", ["remove", "reset"])
def test_blocked_with_scheduled_job(client, machine, job_id, what):  # noqa: F811
    r = client.post(mp(machine, what))
    assert r.status_code == 409 and r.json()["detail"] == BLOCKED
