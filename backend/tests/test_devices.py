"""Per-device tokens: scoped to one owner, revocable, stored only as a hash. API_TOKEN stays the admin token."""
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.db import SessionLocal
from app.main import app
from app.models import Device
from tests.test_events_sim import NORMAL, rows


def _device(client, owner_id) -> tuple[dict, TestClient]:
    r = client.post(f"/api/v1/owners/{owner_id}/devices", json={"name": "Ramesh's phone"})
    assert r.status_code == 201, r.text
    return r.json(), TestClient(app, headers={"Authorization": f"Bearer {r.json()['token']}"})


@pytest.fixture
def other_machine(client) -> dict:
    o = client.post("/api/v1/owners", json={"name": "Suresh", "phone": "+919811112222", "language": "hi",
                                             "spending_limit_inr": 2000}).json()
    return client.post("/api/v1/machines", json={"owner_id": o["id"], "name": "Other mill", "motor_rpm": 1440,
                                                 "bearing_model": "6205-2RS", "sensor_id": "other-1"}).json()


def test_device_reaches_its_own_owner(client, owner, machine):
    _, phone = _device(client, owner["id"])
    assert phone.get(f"/api/v1/owners/{owner['id']}").status_code == 200
    assert phone.get(f"/api/v1/machines/{machine['id']}").status_code == 200
    assert phone.get("/api/v1/machines", params={"owner_id": owner["id"]}).status_code == 200
    r = phone.post("/api/v1/telemetry/batch", json={"device_id": "p", "machine_id": machine["id"],
                                                    "rows": rows(NORMAL, 1)})
    assert r.status_code == 200, r.text


def test_device_cannot_reach_another_owner(client, owner, machine, other_machine):
    _, phone = _device(client, owner["id"])
    assert phone.get(f"/api/v1/owners/{other_machine['owner_id']}").status_code == 403
    assert phone.get(f"/api/v1/machines/{other_machine['id']}").status_code == 403
    assert phone.get("/api/v1/machines", params={"owner_id": other_machine["owner_id"]}).status_code == 403
    r = phone.post("/api/v1/telemetry/batch", json={"device_id": "p", "machine_id": other_machine["id"],
                                                    "rows": rows(NORMAL, 1)})
    assert r.status_code == 403
    assert phone.post(f"/api/v1/owners/{other_machine['owner_id']}/devices", json={"name": "x"}).status_code == 403


@pytest.mark.parametrize("method,path", [
    ("post", "/api/v1/owners"), ("get", "/api/v1/audit"), ("post", "/api/v1/approval/sweep"),
    ("post", "/api/v1/sim/reset"), ("get", "/api/v1/fleet"), ("get", "/api/v1/stats"),
])
def test_admin_routes_refuse_device_tokens(client, owner, method, path):
    _, phone = _device(client, owner["id"])
    assert getattr(phone, method)(path).status_code == 403


def test_revoked_device_is_locked_out(client, owner):
    dev, phone = _device(client, owner["id"])
    assert phone.delete(f"/api/v1/owners/{owner['id']}/devices/{dev['id']}").json()["revoked_at"]
    assert phone.get(f"/api/v1/owners/{owner['id']}").status_code == 401


def test_only_the_token_hash_is_stored(client, owner):
    dev, _ = _device(client, owner["id"])
    with SessionLocal() as db:
        stored = db.scalars(select(Device)).one()
    assert stored.token_hash != dev["token"] and len(stored.token_hash) == 64
    assert "token" not in client.get(f"/api/v1/owners/{owner['id']}/devices").json()[0]


def test_unknown_token_is_401(owner):
    assert TestClient(app, headers={"Authorization": "Bearer nope"}).get(f"/api/v1/owners/{owner['id']}").status_code == 401
