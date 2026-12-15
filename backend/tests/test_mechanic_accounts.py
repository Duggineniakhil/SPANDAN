"""Mechanic accounts: sign-up, login, lockout, password reset, token scope, decline, admin actions, ratings,
and rule-based matching (app/matching.py)."""
import uuid
from datetime import UTC, datetime

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select, update

from app import mechanics as mech
from app.db import SessionLocal
from app.main import app
from app.matching import bayes_stars, declined_for, rank
from app.models import AnomalyEvent, Job, Mechanic, MechanicSlot, Owner, Plan
from app.sim.seed import IST
from tests.test_agent import event_id  # noqa: F401  (fixture)
from tests.test_approval import owner_messages, plan_id  # noqa: F401  (fixture)
from tests.test_devices import _device as device
from tests.test_feedback import card, job_id, mechanic_phone  # noqa: F401  (job_id is a fixture)

HOURS = {"days": [0, 1, 2, 3, 4, 5, 6], "start": "09:00", "end": "17:00"}


def signup(client, email="Ravi@Example.com", password="secret-pass-1", **extra) -> dict:
    body = {"name": "Ravi", "phone": "+919900011122", "email": email, "password": password, "area": "Mysuru",
            "lat": 12.31, "lng": 76.65, "radius_km": 15, "skills": ["bearing", "motor"], "rate_inr": 450,
            "hours": HOURS, **extra}
    return TestClient(app).post("/api/v1/mechanic-auth/register", json=body)


def as_mech(token: str) -> TestClient:
    return TestClient(app, headers={"Authorization": f"Bearer {token}"})


def login(email="ravi@example.com", password="secret-pass-1"):
    return TestClient(app).post("/api/v1/mechanic-auth/login", json={"email": email, "password": password})


def give_job(job_id, mechanic_id) -> None:  # noqa: F811
    with SessionLocal() as db:
        db.execute(update(Job).where(Job.id == job_id).values(mechanic_id=uuid.UUID(mechanic_id)))
        db.commit()


# ---------- sign-up and login ----------

def test_register_returns_a_token_and_fills_14_days_of_2_hour_slots(client):
    r = signup(client)
    assert r.status_code == 201, r.text
    me = r.json()["mechanic"]
    assert me["email"] == "ravi@example.com" and me["status"] == "active" and me["available"] is True
    assert me["rating_avg"] is None and me["jobs_done"] == 0 and me["earned_inr_month"] == 0
    with SessionLocal() as db:
        m = db.get(Mechanic, uuid.UUID(me["id"]))
        assert m.password_hash.startswith("scrypt$") and "secret-pass-1" not in m.password_hash
        slots = db.scalars(select(MechanicSlot).where(MechanicSlot.mechanic_id == m.id)).all()
    assert 52 <= len(slots) <= 56  # 4 visits a day (9, 11, 13, 15 IST) for 14 days, minus today's past ones
    assert {s.start_at.astimezone(IST).hour for s in slots} <= {9, 11, 13, 15}
    assert all((s.end_at - s.start_at).total_seconds() == 7200 and s.status == "free" for s in slots)
    assert as_mech(r.json()["token"]).get("/api/v1/mechanics/me").json()["id"] == me["id"]


def test_register_refuses_a_taken_email_and_a_short_password(client):
    assert signup(client).status_code == 201
    assert signup(client, email="RAVI@example.com").status_code == 409
    assert signup(client, email="new@example.com", password="short").status_code == 422


def test_login_wrong_password_then_lockout_after_five(client):
    signup(client)
    ok = login(email="RAVI@example.com ")
    assert ok.status_code == 200 and ok.json()["token"]
    for _ in range(4):
        r = login(password="wrong-pass")
        assert r.status_code == 401 and r.json()["detail"] == "Wrong email or password"
    r = login(password="wrong-pass")
    assert r.status_code == 423 and "15 minute" in r.json()["detail"]
    assert login().status_code == 423  # even the right password waits
    assert login(email="nobody@example.com").status_code == 401


def test_suspended_is_refused_at_once_and_removed_looks_like_a_wrong_password(client):
    r = signup(client)
    mid, phone = r.json()["mechanic"]["id"], as_mech(r.json()["token"])
    assert client.post(f"/api/v1/mechanics/{mid}/suspend").json()["status"] == "suspended"
    assert phone.get("/api/v1/mechanics/me").status_code == 403
    r = login()
    assert r.status_code == 403 and r.json()["detail"] == "Your account is suspended. Contact SPANDAN support."
    with SessionLocal() as db:
        assert not db.scalars(select(MechanicSlot).where(MechanicSlot.mechanic_id == uuid.UUID(mid),
                                                         MechanicSlot.status == "free")).all()
    assert client.post(f"/api/v1/mechanics/{mid}/restore").json()["status"] == "active"
    assert phone.get("/api/v1/mechanics/me").status_code == 200
    assert client.delete(f"/api/v1/mechanics/{mid}").json()["status"] == "removed"
    assert phone.get("/api/v1/mechanics/me").status_code == 401  # token revoked
    r = login()
    assert r.status_code == 401 and r.json()["detail"] == "Wrong email or password"


# ---------- password reset ----------

@pytest.fixture
def sent(monkeypatch) -> list:
    out = []
    monkeypatch.setattr(mech, "send_reset_code", lambda email, name, code: out.append((email, code)))
    return out


def test_forgot_and_reset(client, sent):
    r = signup(client)
    old = as_mech(r.json()["token"])
    nobody = TestClient(app).post("/api/v1/mechanic-auth/forgot", json={"email": "nobody@example.com"})
    assert nobody.status_code == 200 and nobody.json() == {"sent": True} and sent == []
    for _ in range(5):
        login(password="wrong-pass")  # locked
    assert TestClient(app).post("/api/v1/mechanic-auth/forgot", json={"email": "RAVI@example.com"}).json() == {"sent": True}
    (email, code), = sent
    assert email == "ravi@example.com" and len(code) == 6 and code.isdigit()
    reset = lambda c, pw="new-pass-123": TestClient(app).post(  # noqa: E731
        "/api/v1/mechanic-auth/reset", json={"email": "ravi@example.com", "code": c, "new_password": pw})
    wrong = f"{(int(code) + 1) % 10**6:06d}"
    assert reset(wrong).status_code == 400
    r = reset(code)
    assert r.status_code == 200 and r.json()["token"]
    assert old.get("/api/v1/mechanics/me").status_code == 401  # other logins signed out
    assert reset(code).status_code == 400  # single use
    assert login(password="new-pass-123").status_code == 200  # unlocked, new password


def test_reset_code_dies_after_five_wrong_tries(client):
    mid = signup(client).json()["mechanic"]["id"]
    r = client.post(f"/api/v1/mechanics/{mid}/reset-code")
    assert r.status_code == 200 and len(r.json()["code"]) == 6 and r.json()["expires_at"]
    code = r.json()["code"]
    wrong = f"{(int(code) + 1) % 10**6:06d}"
    body = {"email": "ravi@example.com", "new_password": "new-pass-123"}
    for _ in range(5):
        assert TestClient(app).post("/api/v1/mechanic-auth/reset", json={**body, "code": wrong}).status_code == 400
    assert TestClient(app).post("/api/v1/mechanic-auth/reset", json={**body, "code": code}).status_code == 400


# ---------- token scope ----------

def test_mechanic_token_reaches_only_its_own_things(client, owner, event_id, job_id):  # noqa: F811
    r = signup(client)
    mid, phone = r.json()["mechanic"]["id"], as_mech(r.json()["token"])
    other = signup(client, email="other@example.com").json()["mechanic"]["id"]
    assert phone.get(f"/api/v1/mechanics/{mid}").status_code == 200
    assert phone.get(f"/api/v1/mechanics/{mid}/jobs").json() == []
    assert phone.patch(f"/api/v1/mechanics/{mid}", json={"rate_inr": 520}).json()["rate_inr"] == 520
    assert phone.get(f"/api/v1/mechanics/{other}").status_code == 403
    assert phone.patch(f"/api/v1/mechanics/{other}", json={"rate_inr": 1}).status_code == 403
    # the job belongs to a sandbox mechanic: not this login's
    assert phone.post(f"/api/v1/mechanics/{mid}/jobs/{job_id}/accept").status_code == 403
    assert phone.post(f"/api/v1/jobs/{job_id}/job-card", json={
        "actual_fault": "bearing_outer", "from_phone": "+919900011122"}).status_code == 403
    for method, path in [("get", "/api/v1/mechanics"), ("get", f"/api/v1/owners/{owner['id']}"),
                         ("get", "/api/v1/fleet"), ("get", f"/api/v1/events/{event_id}"),
                         ("get", f"/api/v1/events/{event_id}/mechanic-matches"),
                         ("post", f"/api/v1/jobs/{job_id}/rating"), ("post", f"/api/v1/mechanics/{mid}/suspend")]:
        assert phone.request(method.upper(), path, json={} if method == "post" else None).status_code == 403, path
    # an owner's phone gets no mechanic screen
    _, owner_app = device(client, owner["id"])
    assert owner_app.get("/api/v1/mechanics/me").status_code == 403
    assert owner_app.post(f"/api/v1/mechanics/{mid}/suspend").status_code == 403
    assert phone.post("/api/v1/mechanic-auth/logout").status_code == 204
    assert phone.get("/api/v1/mechanics/me").status_code == 401


def test_mechanic_files_the_job_card_for_its_own_job(client, owner, job_id):  # noqa: F811
    r = signup(client)
    mid, phone = r.json()["mechanic"]["id"], as_mech(r.json()["token"])
    give_job(job_id, mid)
    jobs = phone.get(f"/api/v1/mechanics/{mid}/jobs").json()
    assert [j["id"] for j in jobs] == [str(job_id)] and jobs[0]["rating"] is None
    assert phone.post(f"/api/v1/mechanics/{mid}/jobs/{job_id}/accept").status_code == 200
    assert card(phone, job_id, owner["phone"]).status_code == 403  # a mechanic login files as itself
    r = card(phone, job_id, "+919900011122")
    assert r.status_code == 200 and r.json()["job"]["job_card"]["submitted_by"] == "mechanic"
    assert phone.get("/api/v1/mechanics/me").json()["jobs_done"] == 1


def test_the_demo_page_answers_as_support(client, job_id):  # noqa: F811
    """Accept or decline from the demo mechanic page (admin token) is shown as support's, on both pages."""
    mid = signup(client).json()["mechanic"]["id"]
    give_job(job_id, mid)
    r = client.post(f"/api/v1/mechanics/{mid}/jobs/{job_id}/accept")
    assert r.status_code == 200 and r.json()["answered_by"] == "support"
    r = client.post(f"/api/v1/mechanics/{mid}/jobs/{job_id}/decline", json={})
    assert r.status_code == 200 and r.json()["answered_by"] == "support"


# ---------- decline ----------

def event_owner(db, event):
    return db.get(Plan, db.scalar(select(Plan.id).where(Plan.event_id == event.id))).owner_id


def test_decline_cancels_the_booking_and_reopens_the_alert(client, owner, event_id, job_id):  # noqa: F811
    r = signup(client)
    mid, phone = r.json()["mechanic"]["id"], as_mech(r.json()["token"])
    give_job(job_id, mid)
    r = phone.post(f"/api/v1/mechanics/{mid}/jobs/{job_id}/decline", json={"reason": "fever"})
    assert r.status_code == 200 and r.json()["status"] == "declined" and r.json()["part_status"] == "cancelled"
    assert r.json()["answered_by"] == "mechanic"
    with SessionLocal() as db:
        job = db.get(Job, job_id)
        assert db.get(MechanicSlot, job.slot_id).status == "free"
        assert db.get(Plan, job.plan_id).state == "cancelled"
        assert db.get(AnomalyEvent, event_id).status == "diagnosed"
    assert "mechanic_declined" in [m["kind"] for m in owner_messages(client, owner)]
    assert phone.post(f"/api/v1/mechanics/{mid}/jobs/{job_id}/decline", json={}).status_code == 409
    # the new plan for this alert never offers the mechanic who said no
    with SessionLocal() as db:
        event = db.get(AnomalyEvent, event_id)
        assert declined_for(db, event_id) == {uuid.UUID(mid)}
        offered = rank(db, event, db.get(Owner, event_owner(db, event)), None, None, None, datetime.now(UTC))
        assert uuid.UUID(mid) not in {c["mechanic_id"] for c in offered}
    # nor in the owner's "call a mechanic" list
    assert mid not in [m["id"] for m in client.get(f"/api/v1/events/{event_id}/mechanics?limit=10").json()]


def test_cannot_decline_after_inspecting(client, job_id):  # noqa: F811
    with SessionLocal() as db:
        mid = db.get(Job, job_id).mechanic_id
    assert client.post(f"/api/v1/mechanics/{mid}/jobs/{job_id}/inspection", json={"confirmed": True}).status_code == 200
    assert client.post(f"/api/v1/mechanics/{mid}/jobs/{job_id}/decline", json={}).status_code == 409


# ---------- admin ----------

def test_admin_list_shows_account_fields(client):
    mid = signup(client).json()["mechanic"]["id"]
    row = next(m for m in client.get("/api/v1/mechanics").json() if m["id"] == mid)
    assert row["email"] == "ravi@example.com" and row["status"] == "active" and row["sandbox"] is False
    assert row["rating_count"] == 0 and row["jobs_done"] == 0 and row["created_at"]


# ---------- ratings ----------

def test_rating_only_after_the_job_card_and_once(client, owner, event_id, job_id):  # noqa: F811
    _, owner_app = device(client, owner["id"])
    rate = {"stars": 4, "tags": ["on_time", "fair_price"], "note": "good"}
    assert owner_app.post(f"/api/v1/jobs/{job_id}/rating", json=rate).status_code == 409  # not done yet
    assert card(client, job_id, mechanic_phone(job_id)).status_code == 200
    assert owner_app.post(f"/api/v1/jobs/{job_id}/rating", json={**rate, "tags": ["rude"]}).status_code == 422
    assert owner_app.post(f"/api/v1/jobs/{job_id}/rating", json={**rate, "stars": 6}).status_code == 422
    r = owner_app.post(f"/api/v1/jobs/{job_id}/rating", json=rate)
    assert r.status_code == 201 and r.json()["stars"] == 4
    assert owner_app.post(f"/api/v1/jobs/{job_id}/rating", json=rate).status_code == 409
    job = client.get(f"/api/v1/events/{event_id}").json()["jobs"][0]
    assert job["rating"] == {"stars": 4, "tags": ["fair_price", "on_time"], "note": "good"}
    with SessionLocal() as db:
        mid = db.get(Job, job_id).mechanic_id
    assert client.get(f"/api/v1/mechanics/{mid}/jobs").json()[0]["rating"]["stars"] == 4
    assert client.get(f"/api/v1/mechanics/{mid}").json()["rating_avg"] == 4.0


# ---------- matching ----------

def _rank(event_id, skill="bearing", budget=None):  # noqa: F811
    with SessionLocal() as db:
        event = db.get(AnomalyEvent, event_id)
        owner = db.scalars(select(Owner)).first()
        return rank(db, event, owner, skill, None, budget, datetime.now(UTC))


def test_matching_hard_filters(client, owner, event_id):  # noqa: F811
    a = signup(client, email="a@example.com", rate_inr=300)
    b = signup(client, email="b@example.com", rate_inr=900, skills=["electrical"])
    aid, bid = a.json()["mechanic"]["id"], b.json()["mechanic"]["id"]
    ids = lambda c: {str(x["mechanic_id"]) for x in c}  # noqa: E731
    assert aid in ids(_rank(event_id)) and bid not in ids(_rank(event_id))  # skill
    assert bid in ids(_rank(event_id, skill=None))  # unclear cause: anyone
    assert bid not in ids(_rank(event_id, skill=None, budget=500))  # rate over budget
    as_mech(a.json()["token"]).patch(f"/api/v1/mechanics/{aid}", json={"available": False})
    assert aid not in ids(_rank(event_id))  # away
    as_mech(a.json()["token"]).patch(f"/api/v1/mechanics/{aid}", json={"available": True})
    assert aid in ids(_rank(event_id))
    client.post(f"/api/v1/mechanics/{aid}/suspend")
    assert aid not in ids(_rank(event_id))  # suspended
    client.post(f"/api/v1/mechanics/{aid}/restore")
    with SessionLocal() as db:  # the mill is in Delhi: outside every Mysuru mechanic's radius
        db.execute(update(Owner).values(lat=28.61, lng=77.21))
        db.commit()
    assert _rank(event_id, skill=None) == []


def test_matching_prefers_the_cheaper_of_equal_mechanics_and_explains(client, event_id):  # noqa: F811
    cheap = signup(client, email="c@example.com", rate_inr=300).json()["mechanic"]["id"]
    dear = signup(client, email="d@example.com", rate_inr=800).json()["mechanic"]["id"]
    ranked = [c for c in _rank(event_id) if str(c["mechanic_id"]) in (cheap, dear)]
    assert [str(c["mechanic_id"]) for c in ranked] == [cheap, dear]
    assert 0 <= ranked[1]["score"] < ranked[0]["score"] <= 100
    assert any("No ratings" in r or "no ratings" in r for r in ranked[0]["reasons"])
    # Bayesian average: one 5-star review does not beat 4.6 from 30 repairs
    assert bayes_stars(5.0, 1) < bayes_stars(4.6, 30)


def test_matches_endpoint_and_plan_carries_the_match(client, owner, event_id, plan_id):  # noqa: F811
    r = client.get(f"/api/v1/events/{event_id}/mechanic-matches")
    assert r.status_code == 200 and r.json() and {"score", "reasons", "slot_id", "distance_km"} <= set(r.json()[0])
    _, owner_app = device(client, owner["id"])
    assert owner_app.get(f"/api/v1/events/{event_id}/mechanic-matches").status_code == 200
    with SessionLocal() as db:
        book = next(a for a in db.get(Plan, plan_id).plan["actions"] if a["type"] == "book_mechanic")
    assert book["match"] is not None and 0 <= book["match"]["score"] <= 100 and book["match"]["reasons"]
