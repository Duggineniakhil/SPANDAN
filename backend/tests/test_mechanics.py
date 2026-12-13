"""Sandbox mechanic screen: the booked mechanic sees the job, accepts it, then files the job card."""
import uuid

from sqlalchemy import select

from app.db import SessionLocal
from app.models import AuditLog, Job, Mechanic, MechanicSlot
from tests.test_agent import event_id  # noqa: F401  (fixture)
from tests.test_approval import plan_id  # noqa: F401  (fixture)
from tests.test_devices import _device as device
from tests.test_feedback import card, job_id, mechanic_phone  # noqa: F401  (job_id is a fixture)


def mech_of(job_id) -> uuid.UUID:  # noqa: F811
    with SessionLocal() as db:
        return db.get(Job, job_id).mechanic_id


def test_mechanic_sees_the_booked_job_with_what_to_bring(client, job_id):  # noqa: F811
    mid = mech_of(job_id)
    listed = {m["id"]: m for m in client.get("/api/v1/mechanics").json()}
    assert listed[str(mid)]["open_jobs"] == 1
    jobs = client.get(f"/api/v1/mechanics/{mid}/jobs").json()
    assert [j["id"] for j in jobs] == [str(job_id)]
    j = jobs[0]
    assert j["status"] == "scheduled" and j["accepted_at"] is None
    assert j["machine"]["bearing_model"] == "6205-2RS" and j["fault_code"] == "bearing_outer"
    assert j["part"]["part_code"] == "6205-2RS" and j["part"]["qty"] == 1 and j["rate_inr"] > 0
    assert len(j["owner_phone_last4"]) == 4  # the owner's number stays masked


def test_accept_records_the_time_once_and_changes_nothing_approved(client, event_id, job_id):  # noqa: F811
    mid = mech_of(job_id)
    with SessionLocal() as db:
        before = db.get(MechanicSlot, db.get(Job, job_id).slot_id).status
    r1 = client.post(f"/api/v1/mechanics/{mid}/jobs/{job_id}/accept")
    assert r1.status_code == 200 and r1.json()["accepted_at"]
    r2 = client.post(f"/api/v1/mechanics/{mid}/jobs/{job_id}/accept")
    assert r2.json()["accepted_at"] == r1.json()["accepted_at"]  # accepting again keeps the first time
    with SessionLocal() as db:
        assert db.get(MechanicSlot, db.get(Job, job_id).slot_id).status == before
        assert len(db.scalars(select(AuditLog).where(AuditLog.action == "job_accepted")).all()) == 1
    # the owner's app sees that the mechanic confirmed
    jobs = client.get(f"/api/v1/events/{event_id}").json()["jobs"]
    assert jobs[0]["accepted_at"] == r1.json()["accepted_at"]


def test_after_accepting_the_mechanic_files_the_job_card(client, job_id):  # noqa: F811
    mid = mech_of(job_id)
    client.post(f"/api/v1/mechanics/{mid}/jobs/{job_id}/accept")
    assert card(client, job_id, mechanic_phone(job_id)).status_code == 200
    jobs = client.get(f"/api/v1/mechanics/{mid}/jobs").json()
    assert jobs[0]["status"] == "done" and jobs[0]["job_card"]["submitted_by"] == "mechanic"
    assert client.post(f"/api/v1/mechanics/{mid}/jobs/{job_id}/accept").status_code == 409  # done: nothing to accept


def test_another_mechanic_cannot_accept_it(client, job_id):  # noqa: F811
    with SessionLocal() as db:
        other = db.scalars(select(Mechanic).where(Mechanic.id != db.get(Job, job_id).mechanic_id)).first().id
    assert client.post(f"/api/v1/mechanics/{other}/jobs/{job_id}/accept").status_code == 404
    assert client.get(f"/api/v1/mechanics/{uuid.uuid4()}/jobs").status_code == 404


def test_an_owner_device_cannot_use_the_mechanic_screen(client, owner, job_id):  # noqa: F811
    mid = mech_of(job_id)
    _, phone_app = device(client, owner["id"])
    assert phone_app.get("/api/v1/mechanics").status_code == 403
    assert phone_app.get(f"/api/v1/mechanics/{mid}/jobs").status_code == 403
    # even for the owner's own job: only the mechanic may accept it
    assert phone_app.post(f"/api/v1/mechanics/{mid}/jobs/{job_id}/accept").status_code == 403
