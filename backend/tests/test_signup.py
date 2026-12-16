"""Owner self sign-up (POST /signup, no token): a new owner and their main phone, rate-limited per address."""
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.api import owners as owners_api
from app.db import SessionLocal
from app.main import app
from app.models import AuditLog, Device

BODY = {"name": "Lakshmi", "phone": "+919845012345", "language": "kn", "spending_limit_inr": 3000}
MACHINE = {"name": "Main grinder motor", "motor_rpm": 2880, "bearing_model": "6205-2RS", "sensor_id": "sim-1"}


@pytest.fixture(autouse=True)
def _fresh_limit():
    owners_api._signups.clear()
    yield
    owners_api._signups.clear()


def test_signup_needs_no_token_and_gives_a_main_phone_for_that_owner_only(client, owner):
    r = TestClient(app).post("/api/v1/signup", json={**BODY, "device_name": "Lakshmi's phone"})
    assert r.status_code == 201, r.text
    s = r.json()
    assert s["role"] == "main" and s["token"]
    phone = TestClient(app, headers={"Authorization": f"Bearer {s['token']}"})
    m = phone.post("/api/v1/machines", json={"owner_id": s["owner_id"], **MACHINE})
    assert m.status_code == 201, m.text  # the main phone adds the first machine itself
    assert phone.get(f"/api/v1/owners/{s['owner_id']}").json()["phone"].endswith("2345")
    assert phone.get(f"/api/v1/owners/{owner['id']}").status_code == 403  # never another owner
    assert phone.get("/api/v1/fleet").status_code == 403  # and nothing admin-only
    with SessionLocal() as db:
        dev = db.get(Device, s["device_id"])
        assert dev.role == "main" and dev.name == "Lakshmi's phone"
        assert db.scalar(select(AuditLog).where(AuditLog.action == "owner_signed_up")) is not None


def test_a_registered_number_cannot_sign_up_again(client, owner):
    r = TestClient(app).post("/api/v1/signup", json={**BODY, "phone": "+919876543210"})  # the owner fixture's number
    assert r.status_code == 409
    with SessionLocal() as db:
        assert db.scalars(select(Device).where(Device.owner_id == owner["id"])).all() == []  # no token minted


def test_signups_are_limited_per_address():
    anon = TestClient(app)
    for i in range(owners_api.SIGNUP_PER_HOUR):
        assert anon.post("/api/v1/signup", json={**BODY, "phone": f"+91900000000{i}"}).status_code == 201
    r = anon.post("/api/v1/signup", json={**BODY, "phone": "+919000000099"})
    assert r.status_code == 429 and "Try again in an hour" in r.json()["detail"]


def test_the_limit_forgets_attempts_after_an_hour():
    for _ in range(owners_api.SIGNUP_PER_HOUR):
        assert owners_api.signup_allowed("1.2.3.4", 0.0)
    assert not owners_api.signup_allowed("1.2.3.4", 10.0)
    assert owners_api.signup_allowed("5.6.7.8", 10.0)  # another address is not affected
    assert owners_api.signup_allowed("1.2.3.4", 3600.0)
