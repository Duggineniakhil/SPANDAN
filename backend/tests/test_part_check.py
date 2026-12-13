"""The part waits for the mechanic: ordered only after the fault is confirmed on the machine. Plus the owner's
own choices when the plan doesn't suit them: book a mechanic they picked, or ask for a different plan."""
import uuid

from sqlalchemy import select

from app.db import SessionLocal
from app.models import AnomalyEvent, Job, MaintenanceRecord, Mechanic, MechanicSlot, Plan
from tests.test_agent import event_id  # noqa: F401  (fixture)
from tests.test_approval import OWNER_PHONE, owner_messages, plan_id  # noqa: F401  (plan_id is a fixture)
from tests.test_devices import _device
from tests.test_feedback import card, job_id, mechanic_phone  # noqa: F401  (job_id is a fixture)


def inspect(client, job_id, **body):  # noqa: F811
    with SessionLocal() as db:
        mid = db.get(Job, job_id).mechanic_id
    return client.post(f"/api/v1/mechanics/{mid}/jobs/{job_id}/inspection", json=body)


def dealer_orders(client) -> list[dict]:
    return [m for m in client.get("/api/v1/sim/messages", params={"to_kind": "dealer"}).json() if m["kind"] == "order"]


def test_confirmed_fault_orders_the_held_part(client, owner, job_id):  # noqa: F811
    assert dealer_orders(client) == []
    r = inspect(client, job_id, confirmed=True)
    assert r.status_code == 200, r.text
    assert r.json()["part_status"] == "ordered" and r.json()["checked_fault"] == "bearing_outer"
    assert r.json()["accepted_at"] is not None  # checking the machine means the visit happened
    orders = dealer_orders(client)
    assert len(orders) == 1 and "pays ₹1180 at pickup" in orders[0]["text"]
    told = [m for m in owner_messages(client, owner) if m["kind"] == "part_ordered"]
    assert len(told) == 1 and "₹1180" in told[0]["text"] and told[0]["lang"] == "kn"
    assert inspect(client, job_id, confirmed=True).status_code == 409  # decided once


def test_different_problem_cancels_the_part_and_it_is_not_counted(client, owner, job_id):  # noqa: F811
    assert inspect(client, job_id, confirmed=False).status_code == 422  # must say what it is
    r = inspect(client, job_id, confirmed=False, actual_fault="looseness")
    assert r.status_code == 200, r.text
    assert r.json()["part_status"] == "cancelled" and r.json()["checked_fault"] == "looseness"
    assert dealer_orders(client) == []
    assert [m["kind"] for m in owner_messages(client, owner)].count("part_not_needed") == 1
    assert card(client, job_id, mechanic_phone(job_id), fault="looseness").status_code == 200
    with SessionLocal() as db:
        job = db.get(Job, job_id)
        plan = db.get(Plan, job.plan_id)
        rec = db.scalars(select(MaintenanceRecord).where(MaintenanceRecord.event_id == plan.event_id)).one()
        assert rec.cost_inr == plan.total_cost_inr - 1180  # the mechanic's visit only


def test_job_card_without_a_check_releases_the_held_part(client, job_id):  # noqa: F811
    assert card(client, job_id, mechanic_phone(job_id)).status_code == 200
    with SessionLocal() as db:
        assert db.get(Job, job_id).part_status == "cancelled"
    assert dealer_orders(client) == []


def test_only_the_mechanic_screen_can_confirm(client, owner, job_id):  # noqa: F811
    _, phone = _device(client, owner["id"])
    with SessionLocal() as db:
        mid = db.get(Job, job_id).mechanic_id
    r = phone.post(f"/api/v1/mechanics/{mid}/jobs/{job_id}/inspection", json={"confirmed": True})
    assert r.status_code == 403


def free_mechanic(skill="bearing") -> Mechanic:
    with SessionLocal() as db:
        return next(m for m in db.scalars(select(Mechanic)) if skill in m.skills)


def test_owner_books_a_mechanic_they_chose(client, owner, event_id):  # noqa: F811
    mech = free_mechanic()
    url = f"/api/v1/events/{event_id}/book-mechanic"
    assert client.post(url, json={"mechanic_id": str(mech.id), "from_phone": "+919000000099"}).status_code == 403
    r = client.post(url, json={"mechanic_id": str(mech.id), "from_phone": OWNER_PHONE})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["executed"] is True and body["plan"]["total_cost_inr"] == mech.rate_inr
    with SessionLocal() as db:
        job = db.get(Job, uuid.UUID(body["job_id"]))
        assert job.mechanic_id == mech.id and job.part_status is None  # a visit: nothing to buy
        assert db.get(MechanicSlot, job.slot_id).status == "booked"
        assert db.get(AnomalyEvent, event_id).status == "planned"
    assert client.post(url, json={"mechanic_id": str(mech.id), "from_phone": OWNER_PHONE}).status_code == 409
    assert "booking_confirmed" in [m["kind"] for m in owner_messages(client, owner)]


def test_ask_for_a_different_plan(client, owner, event_id, plan_id):  # noqa: F811
    url = f"/api/v1/plans/{plan_id}/replan"
    assert client.post(url, json={"from_phone": "+919000000099"}).status_code == 403
    with SessionLocal() as db:
        sid = next(a["slot_id"] for a in db.get(Plan, plan_id).plan["actions"] if a["type"] == "book_mechanic")
    r = client.post(url, json={"from_phone": OWNER_PHONE})
    assert r.status_code == 200, r.text
    assert r.json()["state"] == "cancelled"
    with SessionLocal() as db:
        assert db.get(MechanicSlot, uuid.UUID(sid)).status == "free"
    assert client.post(url, json={"from_phone": OWNER_PHONE}).status_code == 409
