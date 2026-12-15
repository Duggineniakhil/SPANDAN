"""The sensor box's Bluetooth key lives with the machine: main phone sets it, every phone of the owner reads it."""
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.db import SessionLocal
from app.main import app
from app.models import AuditLog
from tests.test_devices import OWNER_PHONE, _device, other_machine  # noqa: F401

KEY = "00112233445566778899aabbccddeeff"


def test_set_and_read_own_key(client, owner, machine):
    _, phone = _device(client, owner["id"])
    url = f"/api/v1/machines/{machine['id']}/sensor-key"
    assert phone.get(url).status_code == 404  # none yet: the box is unclaimed
    assert phone.put(url, json={"key": KEY}).status_code == 200
    assert phone.get(url).json() == {"key": KEY}
    assert KEY not in phone.get(f"/api/v1/machines/{machine['id']}").text  # not in other responses
    with SessionLocal() as db:
        assert all(KEY not in str(a.details) for a in db.scalars(select(AuditLog)))


def test_bad_key_is_refused(client, owner, machine):
    _, phone = _device(client, owner["id"])
    for bad in ("short", KEY.upper(), KEY + "00", "zz" * 16):
        assert phone.put(f"/api/v1/machines/{machine['id']}/sensor-key", json={"key": bad}).status_code == 422


def test_another_owner_is_refused(client, owner, machine, other_machine):
    _, phone = _device(client, owner["id"])
    url = f"/api/v1/machines/{other_machine['id']}/sensor-key"
    assert client.put(url, json={"key": KEY}).status_code == 200  # admin
    assert phone.get(url).status_code == 403
    assert phone.put(url, json={"key": "ab" * 16}).status_code == 403


def test_member_reads_but_cannot_set(client, owner, machine):
    _, main = _device(client, owner["id"])
    url = f"/api/v1/machines/{machine['id']}/sensor-key"
    assert main.put(url, json={"key": KEY}).status_code == 200
    code = main.post(f"/api/v1/owners/{owner['id']}/pairing-code").json()["code"]
    r = TestClient(app).post("/api/v1/pair", json={"code": code, "phone": OWNER_PHONE, "name": "Son"}).json()
    son = TestClient(app, headers={"Authorization": f"Bearer {r['token']}"})
    assert son.get(url).json() == {"key": KEY}
    assert son.put(url, json={"key": "ab" * 16}).status_code == 403
