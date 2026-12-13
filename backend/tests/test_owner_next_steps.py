"""When the agent can't make a plan, the owner can ask again (capped) or call a mechanic from a short list."""
from sqlalchemy import select

from app.audit import audit
from app.db import SessionLocal
from app.models import AnomalyEvent, Diagnosis
from tests.test_agent import event_id  # noqa: F401  (fixture)
from tests.test_devices import _device, other_machine  # noqa: F401  (other_machine is a fixture)


def test_mechanics_to_call_have_the_skill_this_fault_needs(client, event_id):  # noqa: F811
    r = client.get(f"/api/v1/events/{event_id}/mechanics?limit=10")
    assert r.status_code == 200, r.text
    rows = r.json()
    assert rows and all("bearing" in m["skills"] for m in rows)  # the fixture's fault is a bearing fault
    assert {"name", "phone", "rate_inr", "distance_km"} <= set(rows[0])
    known = [m["distance_km"] for m in rows if m["distance_km"] is not None]
    assert known == sorted(known)  # nearest first
    assert len(client.get(f"/api/v1/events/{event_id}/mechanics").json()) <= 3  # default: a short list


def test_unclear_cause_lists_any_mechanic(client, event_id):  # noqa: F811
    with SessionLocal() as db:
        d = db.scalars(select(Diagnosis).where(Diagnosis.event_id == event_id)).first()
        d.faults = [{"fault": "unknown", "confidence": 0.3, "evidence": "no known pattern"}]
        db.commit()
    rows = client.get(f"/api/v1/events/{event_id}/mechanics?limit=10").json()
    assert rows and any("bearing" not in m["skills"] for m in rows)


def test_asking_the_agent_again_is_capped_per_hour(client, event_id):  # noqa: F811
    with SessionLocal() as db:
        for _ in range(5):
            audit(db, actor="agent", action="agent_started", entity="anomaly_event", entity_id=event_id)
        db.commit()
    r = client.post(f"/api/v1/events/{event_id}/plan")
    assert r.status_code == 429 and "Choose a mechanic" in r.json()["detail"]
    with SessionLocal() as db:
        assert db.get(AnomalyEvent, event_id).status == "diagnosed"  # nothing changed


def test_another_owners_device_gets_no_mechanics_or_retries(client, owner, event_id, other_machine):  # noqa: F811
    _, stranger = _device(client, other_machine["owner_id"])
    assert stranger.get(f"/api/v1/events/{event_id}/mechanics").status_code == 403
    assert stranger.post(f"/api/v1/events/{event_id}/plan").status_code == 403
    _, mine = _device(client, owner["id"])
    assert mine.get(f"/api/v1/events/{event_id}/mechanics").status_code == 200
