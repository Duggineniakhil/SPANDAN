"""B. a mechanic who became unavailable is not booked; E. a removed machine is refused; I. voice reply says what happened."""
import uuid

from sqlalchemy import select, text

from app.db import SessionLocal
from app.models import AnomalyEvent, Job, Mechanic, MechanicSlot, Plan
from tests.test_agent import event_id  # noqa: F401  (fixture)
from tests.test_approval import OWNER_PHONE, decide, plan_id, slot_of  # noqa: F401  (plan_id is a fixture)
from tests.test_voice import reply, voice  # noqa: F401  (voice is a fixture)


def _plan_mechanic(plan_id) -> uuid.UUID:
    with SessionLocal() as db:
        plan = db.get(Plan, plan_id)
        return uuid.UUID(next(a["mechanic_id"] for a in plan.plan["actions"] if a["type"] == "book_mechanic"))


def _set_mechanic(mech_id, **values) -> None:
    with SessionLocal() as db:
        for k, v in values.items():
            setattr(db.get(Mechanic, mech_id), k, v)
        db.commit()


# ---------- B ----------

def test_suspended_mechanic_is_not_booked(client, owner, event_id, plan_id):  # noqa: F811
    _set_mechanic(_plan_mechanic(plan_id), status="suspended")
    body = decide(client, plan_id).json()
    assert body["executed"] is False and body["replanning"] is True and "not taking jobs" in body["reason"]
    assert body["plan"]["state"] == "cancelled"
    with SessionLocal() as db:
        assert db.scalar(select(Job.id)) is None
        slot = slot_of(db, db.get(Plan, plan_id))
        assert slot.status == "free" and slot.held_for_event_id is None  # nothing kept held
        assert db.get(AnomalyEvent, event_id).status == "diagnosed"  # waits for a new plan
    kinds = [m["kind"] for m in client.get(f"/api/v1/owners/{owner['id']}/messages").json()]
    assert "slot_lost" in kinds and "booking_confirmed" not in kinds
    assert client.get("/api/v1/sim/messages", params={"to_kind": "mechanic"}).json() == []


def test_unavailable_mechanic_is_not_booked(client, plan_id):  # noqa: F811
    _set_mechanic(_plan_mechanic(plan_id), available=False)
    body = decide(client, plan_id).json()
    assert body["executed"] is False and body["replanning"] is True


# ---------- E ----------

def _remove_machine(event_id) -> None:
    with SessionLocal() as db:
        db.execute(text("UPDATE machines SET removed_at = now() WHERE id = (SELECT machine_id FROM anomaly_events "
                        "WHERE id = :e)"), {"e": event_id})
        db.commit()


def test_removed_machine_cannot_be_decided(client, event_id, plan_id):  # noqa: F811
    _remove_machine(event_id)
    r = decide(client, plan_id)
    assert r.status_code == 409 and r.json()["detail"] == "This machine was removed"
    with SessionLocal() as db:
        assert db.get(Plan, plan_id).state == "pending" and db.scalar(select(Job.id)) is None


def test_removed_machine_cannot_book_visit_or_plan(client, event_id):  # noqa: F811
    with SessionLocal() as db:
        mech_id = db.scalars(select(Mechanic.id).where(Mechanic.status == "active")).first()
    _remove_machine(event_id)
    r = client.post(f"/api/v1/events/{event_id}/book-mechanic", json={"mechanic_id": str(mech_id), "from_phone": OWNER_PHONE})
    assert r.status_code == 409 and r.json()["detail"] == "This machine was removed"
    with SessionLocal() as db:
        assert db.scalar(select(Plan.id)) is None
        assert db.scalar(select(MechanicSlot.id).where(MechanicSlot.held_for_event_id == event_id)) is None
    r = client.post(f"/api/v1/events/{event_id}/plan")
    assert r.status_code == 409 and r.json()["detail"] == "This machine was removed"


# ---------- I ----------

def test_voice_yes_when_nothing_was_booked_says_so(client, plan_id, voice):  # noqa: F811
    _set_mechanic(_plan_mechanic(plan_id), status="suspended")
    voice.replies = ["ಹೌದು, ಮಾಡಿ"]
    b = reply(client, plan_id).json()
    assert b["intent"] == "approve" and b["action"] == "replanning"  # not "approved"
    assert b["decision"]["executed"] is False and b["decision"]["replanning"] is True and b["decision"]["reason"]
    assert b["decision"]["job_id"] is None
    assert b["say"]["audio_url"].endswith("/replanning")
    from app.voice.phrases import phrase_text
    assert b["say"]["text"] == phrase_text("replanning", "kn") and b["say"]["text"] != phrase_text("approved", "kn")
