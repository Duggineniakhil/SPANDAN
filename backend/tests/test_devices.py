"""Per-device tokens: scoped to one owner, revocable, stored only as a hash. API_TOKEN stays the admin token."""
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.db import SessionLocal
from app.main import app
from app.models import Device
from tests.test_events_sim import NORMAL, rows

OWNER_PHONE = "+919876543210"  # conftest owner; the API returns it masked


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
    # naming its own owner must not unlock an admin route
    assert getattr(phone, method)(f"{path}?owner_id={owner['id']}").status_code == 403


def test_main_phone_adds_machines_only_for_its_own_owner(client, owner, other_machine):
    _, phone = _device(client, owner["id"])
    mine = phone.post("/api/v1/machines", json={"owner_id": owner["id"], "name": "Second grinder", "sensor_id": "s-own-2"})
    assert mine.status_code == 201
    theirs = phone.post("/api/v1/machines", json={"owner_id": other_machine["owner_id"], "name": "x", "sensor_id": "s-x"})
    assert theirs.status_code == 403


def test_mixed_case_json_content_type_is_still_checked(client, owner, other_machine):
    _, phone = _device(client, owner["id"])
    r = phone.post("/api/v1/telemetry/batch", content=f'{{"device_id":"p","machine_id":"{other_machine['id']}","rows":[]}}',
                   headers={"Content-Type": "Application/JSON"})
    assert r.status_code == 403


def test_non_ascii_token_is_401_not_500(owner):
    r = TestClient(app).get("/api/v1/fleet", headers={"Authorization": "Bearer tökén".encode("latin-1")})
    assert r.status_code == 401


def test_revoked_device_is_locked_out(client, owner):
    dev, phone = _device(client, owner["id"])
    assert phone.delete(f"/api/v1/owners/{owner['id']}/devices/{dev['id']}").status_code == 403  # not its own main phone
    assert client.delete(f"/api/v1/owners/{owner['id']}/devices/{dev['id']}").json()["revoked_at"]  # support can
    assert phone.get(f"/api/v1/owners/{owner['id']}").status_code == 401


def test_only_the_token_hash_is_stored(client, owner):
    dev, _ = _device(client, owner["id"])
    with SessionLocal() as db:
        stored = db.scalars(select(Device)).one()
    assert stored.token_hash != dev["token"] and len(stored.token_hash) == 64
    assert "token" not in client.get(f"/api/v1/owners/{owner['id']}/devices").json()[0]


def test_unknown_token_is_401(owner):
    assert TestClient(app, headers={"Authorization": "Bearer nope"}).get(f"/api/v1/owners/{owner['id']}").status_code == 401


def test_a_phone_cannot_mint_tokens(client, owner):
    _, phone = _device(client, owner["id"])
    assert phone.post(f"/api/v1/owners/{owner['id']}/devices", json={"name": "x"}).status_code == 403


def test_second_phone_joins_with_code_and_owner_phone(client, owner, machine):
    first, phone = _device(client, owner["id"])
    code = phone.post(f"/api/v1/owners/{owner['id']}/pairing-code").json()["code"]
    new = TestClient(app)  # no token at all
    r = new.post("/api/v1/pair", json={"code": code.lower().replace("-", " "), "phone": OWNER_PHONE, "name": "Son's phone"})
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["owner_id"] == owner["id"] and body["machine_ids"] == [machine["id"]]
    second = TestClient(app, headers={"Authorization": f"Bearer {body['token']}"})
    assert second.get(f"/api/v1/machines/{machine['id']}").status_code == 200
    assert new.post("/api/v1/pair", json={"code": code, "phone": OWNER_PHONE, "name": "again"}).status_code == 400  # one use
    listed = second.get(f"/api/v1/owners/{owner['id']}/devices").json()
    assert [d["current"] for d in listed] == [False, True]
    # the first phone removes the second: its token stops working
    assert phone.delete(f"/api/v1/owners/{owner['id']}/devices/{body['device_id']}").status_code == 200
    assert second.get(f"/api/v1/machines/{machine['id']}").status_code == 401


def test_pairing_with_the_wrong_phone_burns_the_code(client, owner):
    _, phone = _device(client, owner["id"])
    code = phone.post(f"/api/v1/owners/{owner['id']}/pairing-code").json()["code"]
    new = TestClient(app)
    assert new.post("/api/v1/pair", json={"code": code, "phone": "+919999999999", "name": "x"}).status_code == 400
    assert new.post("/api/v1/pair", json={"code": code, "phone": OWNER_PHONE, "name": "x"}).status_code == 400
    assert new.post("/api/v1/pair", json={"code": "AAAA-AAAA", "phone": OWNER_PHONE, "name": "x"}).status_code == 400


def test_owner_edits_details_but_not_the_phone(client, owner, machine):
    _, phone = _device(client, owner["id"])
    r = phone.patch(f"/api/v1/owners/{owner['id']}", json={"name": "Ramesh K", "language": "hi", "spending_limit_inr": 3000})
    assert r.status_code == 200 and r.json()["name"] == "Ramesh K" and r.json()["language"] == "hi"
    assert phone.patch(f"/api/v1/owners/{owner['id']}", json={"phone": "+919000000001"}).status_code == 422
    assert phone.patch(f"/api/v1/owners/{owner['id']}", json={"spending_limit_inr": -1}).status_code == 422
    r = phone.patch(f"/api/v1/machines/{machine['id']}", json={"name": "Big grinder", "motor_rpm": 1440})
    assert r.status_code == 200 and r.json()["motor_rpm"] == 1440 and r.json()["name"] == "Big grinder"


def test_member_phone_watches_and_runs_the_sensor_but_cannot_act(client, owner, machine):
    main_dev, main = _device(client, owner["id"])
    code = main.post(f"/api/v1/owners/{owner['id']}/pairing-code").json()["code"]
    r = TestClient(app).post("/api/v1/pair", json={"code": code, "phone": OWNER_PHONE, "name": "Son"}).json()
    assert r["role"] == "member"
    son = TestClient(app, headers={"Authorization": f"Bearer {r['token']}"})
    # reads and sensor uploads
    assert son.get(f"/api/v1/machines/{machine['id']}").status_code == 200
    assert son.post("/api/v1/telemetry/batch", json={"device_id": "p", "machine_id": machine["id"],
                                                     "rows": rows(NORMAL, 1)}).status_code == 200
    # learning is the main phone's job: a joined phone can't reset the machine
    assert son.post(f"/api/v1/machines/{machine['id']}/baseline/start").status_code == 403
    # no acting for the owner
    no = [son.patch(f"/api/v1/owners/{owner['id']}", json={"name": "x"}),
          son.patch(f"/api/v1/machines/{machine['id']}", json={"name": "x"}),
          son.post(f"/api/v1/owners/{owner['id']}/pairing-code"),
          son.post(f"/api/v1/owners/{owner['id']}/report/send"),
          son.delete(f"/api/v1/owners/{owner['id']}/devices/{main_dev['id']}")]
    assert [x.status_code for x in no] == [403] * 5
    assert "main phone" in no[0].json()["detail"]
    devices = main.get(f"/api/v1/owners/{owner['id']}/devices").json()
    assert [d["role"] for d in devices] == ["main", "member"]


def test_support_replaces_a_lost_main_phone(client, owner, machine):
    lost_dev, lost = _device(client, owner["id"])
    assert lost.post(f"/api/v1/owners/{owner['id']}/pairing-code", params={"role": "main"}).status_code == 403
    code = client.post(f"/api/v1/owners/{owner['id']}/pairing-code", params={"role": "main"}).json()["code"]
    r = TestClient(app).post("/api/v1/pair", json={"code": code, "phone": OWNER_PHONE, "name": "New phone"}).json()
    assert r["role"] == "main"
    assert lost.get(f"/api/v1/machines/{machine['id']}").status_code == 401  # the lost phone is cut off
    new = TestClient(app, headers={"Authorization": f"Bearer {r['token']}"})
    assert new.patch(f"/api/v1/owners/{owner['id']}", json={"name": "Ramesh"}).status_code == 200
