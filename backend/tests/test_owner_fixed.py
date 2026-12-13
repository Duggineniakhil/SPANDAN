"""Owner fixed it, and the maintenance log."""
import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select

from app.db import SessionLocal
from app.models import AnomalyEvent, FeedbackLabel, Job, MaintenanceRecord, Plan
from tests.test_agent import event_id  # noqa: F401  (fixture)
from tests.test_approval import OWNER_PHONE, plan_id, slot_of  # noqa: F401  (plan_id is a fixture)
from tests.test_devices import _device, other_machine  # noqa: F401  (other_machine is a fixture)
from tests.test_events_sim import setup_monitoring
from tests.test_feedback import card, job_id, mechanic_phone  # noqa: F401  (job_id is a fixture)


def fixed(client, event_id, phone=OWNER_PHONE, **extra):
    body = {"from_phone": phone, "problem": "bearing_outer", "description": "changed the bearing myself",
            "parts": ["6205-2RS"], "cost_inr": 450, **extra}
    return client.post(f"/api/v1/alerts/{event_id}/owner-fixed", json=body)


def log(client, machine_id, phone=OWNER_PHONE, **extra):
    body = {"from_phone": phone, "problem": "looseness", "description": "tightened the base bolts", **extra}
    return client.post(f"/api/v1/machines/{machine_id}/maintenance", json=body)


def test_owner_fixed_closes_the_alert(client, owner, machine, event_id, plan_id):  # noqa: F811
    r = fixed(client, event_id)
    assert r.status_code == 200, r.text
    b = r.json()
    assert b["event"]["status"] == "resolved" and b["machine_state"] == "baseline"
    assert b["cancelled_plan_id"] == str(plan_id)
    assert b["record"]["done_by"] == "owner" and b["record"]["cost_inr"] == 450
    with SessionLocal() as db:
        plan = db.get(Plan, plan_id)
        assert plan.state == "cancelled" and slot_of(db, plan).status == "free"
        lb = db.scalars(select(FeedbackLabel)).one()
        assert (lb.label, lb.source) == ("bearing_outer", "owner_fix")
    m = client.get(f"/api/v1/machines/{machine['id']}").json()
    assert m["state"] == "baseline" and m["baseline_done_at"] is None
    msgs = client.get(f"/api/v1/owners/{owner['id']}/messages").json()
    assert msgs[0]["kind"] == "owner_fixed" and "ಬೇರಿಂಗ್" in msgs[0]["text"]
    listed = client.get(f"/api/v1/machines/{machine['id']}/maintenance").json()
    assert [x["id"] for x in listed] == [b["record"]["id"]] and listed[0]["parts"] == ["6205-2RS"]
    assert fixed(client, event_id).status_code == 409  # closed now


def test_owner_fixed_wrong_number_is_403(client, event_id):  # noqa: F811
    assert fixed(client, event_id, phone="+919000000001").status_code == 403
    with SessionLocal() as db:
        assert db.get(AnomalyEvent, event_id).status != "resolved"
        assert db.scalars(select(MaintenanceRecord)).all() == []


def test_owner_fixed_refused_when_a_mechanic_is_booked(client, event_id, job_id):  # noqa: F811
    r = fixed(client, event_id)
    assert r.status_code == 409 and "mechanic is already booked" in r.json()["detail"]
    with SessionLocal() as db:
        assert db.scalars(select(MaintenanceRecord)).all() == []


def test_owner_fixed_other_needs_a_description(client, event_id):  # noqa: F811
    assert fixed(client, event_id, problem="other", description=" ").status_code == 422
    assert fixed(client, event_id, problem="other", description="belt was slipping").status_code == 200


@pytest.mark.parametrize("bad", [{"cost_inr": -1}, {"parts": ["x"] * 11}, {"description": "d" * 1001}, {"extra": 1}])
def test_owner_fixed_validation(client, event_id, bad):  # noqa: F811
    assert fixed(client, event_id, **bad).status_code == 422


def test_maintenance_log_without_an_alert(client, machine):
    setup_monitoring(client, machine)
    r = log(client, machine["id"], cost_inr=None)
    assert r.status_code == 201, r.text
    assert r.json()["event_id"] is None and r.json()["cost_inr"] is None
    assert client.get(f"/api/v1/machines/{machine['id']}").json()["state"] == "baseline"
    with SessionLocal() as db:
        assert db.scalars(select(FeedbackLabel)).one().source == "owner_fix"


def test_maintenance_log_can_skip_relearning_and_is_newest_first(client, machine):
    setup_monitoring(client, machine)
    old = (datetime.now(UTC) - timedelta(days=3)).isoformat()
    assert log(client, machine["id"], done_at=old, relearn=False, problem="imbalance").status_code == 201
    assert client.get(f"/api/v1/machines/{machine['id']}").json()["state"] == "monitoring"
    assert log(client, machine["id"]).status_code == 201
    assert [x["problem"] for x in client.get(f"/api/v1/machines/{machine['id']}/maintenance?limit=5").json()] == [
        "looseness", "imbalance"]
    future = (datetime.now(UTC) + timedelta(days=1)).isoformat()
    assert log(client, machine["id"], done_at=future).status_code == 422
    assert log(client, machine["id"], phone="+919000000001").status_code == 403


def test_maintenance_log_refused_while_an_alert_is_open(client, machine, event_id):  # noqa: F811
    r = log(client, machine["id"])
    assert r.status_code == 409 and "I fixed it" in r.json()["detail"]
    assert client.get(f"/api/v1/machines/{uuid.uuid4()}/maintenance").status_code == 404


def test_job_card_adds_a_mechanic_record_with_the_plan_cost(client, machine, event_id, job_id):  # noqa: F811
    with SessionLocal() as db:  # the mechanic confirmed the fault, so the part was ordered and counts
        mid = db.get(Job, job_id).mechanic_id
    assert client.post(f"/api/v1/mechanics/{mid}/jobs/{job_id}/inspection", json={"confirmed": True}).status_code == 200
    assert card(client, job_id, mechanic_phone(job_id)).status_code == 200
    with SessionLocal() as db:
        rec = db.scalars(select(MaintenanceRecord)).one()
        plan = db.scalars(select(Plan).where(Plan.event_id == event_id)).one()
        assert rec.done_by == "mechanic" and rec.event_id == event_id and rec.problem == "bearing_outer"
        assert rec.parts == ["6205-2RS"] and rec.description == "outer race pitted"
        assert rec.cost_inr == plan.total_cost_inr


def test_another_owners_device_is_refused(client, owner, machine, event_id, other_machine):  # noqa: F811
    _, stranger = _device(client, other_machine["owner_id"])
    body = {"from_phone": OWNER_PHONE, "problem": "imbalance", "description": "x"}
    assert stranger.post(f"/api/v1/alerts/{event_id}/owner-fixed", json=body).status_code == 403
    assert stranger.post(f"/api/v1/machines/{machine['id']}/maintenance", json=body).status_code == 403
    assert stranger.get(f"/api/v1/machines/{machine['id']}/maintenance").status_code == 403
    _, mine = _device(client, owner["id"])
    assert mine.get(f"/api/v1/machines/{machine['id']}/maintenance").status_code == 200
