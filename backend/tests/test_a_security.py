"""A phone cannot reach another owner's machine by hiding a victim's id in a +json body."""
import json

from sqlalchemy import select

from app.db import SessionLocal
from app.models import Machine
from tests.test_devices import _device, other_machine  # noqa: F401  (fixture)
from tests.test_events_sim import NORMAL, rows


def test_plus_json_body_ids_are_checked(client, owner, machine, other_machine):  # noqa: F811
    _, phone = _device(client, owner["id"])
    body = json.dumps({"device_id": "p", "machine_id": other_machine["id"], "rows": rows(NORMAL, 1)}, default=str)
    r = phone.post(f"/api/v1/telemetry/batch?machine_id={machine['id']}", content=body,
                   headers={"Content-Type": "application/vnd.api+json"})
    assert r.status_code == 403, r.text
    body = json.dumps({"owner_id": other_machine["owner_id"], "name": "planted", "sensor_id": "planted-1"})
    r = phone.post(f"/api/v1/machines?owner_id={owner['id']}", content=body,
                   headers={"Content-Type": "application/merge-patch+json"})
    assert r.status_code == 403, r.text
    with SessionLocal() as db:
        assert db.scalar(select(Machine.id).where(Machine.sensor_id == "planted-1")) is None


def test_query_and_body_ids_must_agree(client, owner, machine):
    _, phone = _device(client, owner["id"])
    other = "00000000-0000-0000-0000-000000000001"
    r = phone.post(f"/api/v1/telemetry/batch?machine_id={machine['id']}",
                   json={"device_id": "p", "machine_id": other, "rows": rows(NORMAL, 1)})
    assert r.status_code == 403, r.text
