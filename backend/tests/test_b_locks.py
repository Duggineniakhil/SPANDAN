"""Lock behaviour with REAL concurrent DB sessions (not mocks):
A. open_event / book_visit must not wait for the planner's FK lock on the event (a quote insert, held for a whole LLM run).
D. the 48 h sweep and a decision must lock in the same order (event, plan), so they never deadlock."""
import threading
import time
import uuid
from datetime import timedelta

import pytest
from sqlalchemy import select, text

from app.approval.decision import DecisionError, decide
from app.approval.state import now_utc
from app.approval.sweep import sweep
from app.approval.visit import book_visit
from app.db import SessionLocal
from app.events import open_event
from app.models import AnomalyEvent, Machine, Mechanic, MechanicSlot, Message, Plan
from tests.test_agent import FakeProvider, event_id, good_script  # noqa: F401  (event_id is a fixture)
from tests.test_approval import OWNER_PHONE, plan_id  # noqa: F401  (plan_id is a fixture)


def _hold_fk_lock(event_id: uuid.UUID):
    """Like the planner's quote insert: a new row that references the event, never committed (-> KEY SHARE on it)."""
    db = SessionLocal()
    db.add(Message(id=uuid.uuid4(), to_kind="owner", to_id=uuid.uuid4(), kind="x", lang="en", text="x",
                   event_id=event_id))
    db.flush()
    return db


def _in_thread(fn) -> dict:
    out: dict = {}

    def run():
        try:
            out["value"] = fn()
        except Exception as e:  # noqa: BLE001
            out["error"] = e
    t = threading.Thread(target=run)
    t.start()
    t.join(30)
    assert not t.is_alive(), "second session is stuck on a lock"
    return out


def test_open_event_does_not_wait_for_the_planner_fk_lock(event_id):  # noqa: F811
    planner = _hold_fk_lock(event_id)

    def second():
        with SessionLocal() as db:
            db.execute(text("SET LOCAL lock_timeout = '2s'"))
            event = db.get(AnomalyEvent, event_id)
            machine = db.get(Machine, event.machine_id)
            ev, created = open_event(db, machine, now_utc(), 99.0, "phone")
            db.commit()
            return ev.id, created, ev.peak_score
    try:
        out = _in_thread(second)
    finally:
        planner.rollback()
        planner.close()
    assert "error" not in out, out.get("error")
    assert out["value"] == (event_id, False, 99.0)


def test_book_visit_does_not_wait_for_the_planner_fk_lock(event_id):  # noqa: F811
    with SessionLocal() as db:
        mech = db.scalars(select(Mechanic).where(Mechanic.status == "active")).first()
        assert db.scalar(select(MechanicSlot.id).where(MechanicSlot.mechanic_id == mech.id,
                                                       MechanicSlot.status == "free"))
        mech_id = mech.id
    planner = _hold_fk_lock(event_id)

    def second():
        with SessionLocal() as db:
            db.execute(text("SET LOCAL lock_timeout = '2s'"))
            plan, ex = book_visit(db, event_id, mech_id, from_phone=OWNER_PHONE)
            return ex.executed
    try:
        out = _in_thread(second)
    finally:
        planner.rollback()
        planner.close()
    assert "error" not in out, out.get("error")
    assert out["value"] is True


# ---------- D: sweep vs decide ----------

def _reset_expired(plan_id: uuid.UUID) -> None:
    """Put the plan back to pending with its 48 h passed, slot held, event planned."""
    with SessionLocal() as db:
        plan = db.get(Plan, plan_id)
        sid = next(a["slot_id"] for a in plan.plan["actions"] if a["type"] == "book_mechanic")
        db.execute(text("UPDATE plans SET state='pending', expires_at=:t, decided_at=NULL WHERE id=:p"),
                   {"t": now_utc() - timedelta(minutes=1), "p": plan_id})
        db.execute(text("UPDATE mechanic_slots SET status='held', held_for_event_id=:e WHERE id=:s"),
                   {"e": plan.event_id, "s": uuid.UUID(sid)})
        db.execute(text("UPDATE anomaly_events SET status='planned' WHERE id=:e"), {"e": plan.event_id})
        db.commit()


@pytest.mark.parametrize("run", range(20))
def test_sweep_and_decision_never_deadlock(run, plan_id, monkeypatch, caplog):  # noqa: F811
    import app.approval.decision as decision_mod

    real_release = decision_mod.release_slot

    def slow_release(db, plan):  # widen the window between the plan lock and the event write
        time.sleep(0.15)
        return real_release(db, plan)
    monkeypatch.setattr(decision_mod, "release_slot", slow_release)
    monkeypatch.setattr("app.approval.sweep.log.disabled", False)  # alembic's logging setup disables loggers
    _reset_expired(plan_id)
    errors: list = []

    def do_sweep():
        with SessionLocal() as db:
            sweep(db)

    def do_decide():
        time.sleep(0.05)
        with SessionLocal() as db:
            try:
                decide(db, plan_id, decision="approve", channel="tap", from_phone=OWNER_PHONE)
            except DecisionError:
                pass  # refused because the plan expired: fine
            except Exception as e:  # noqa: BLE001  (a deadlock would land here)
                errors.append(e)
    ts = [threading.Thread(target=do_sweep), threading.Thread(target=do_decide)]
    with caplog.at_level("ERROR"):
        for t in ts:
            t.start()
        for t in ts:
            t.join(30)
    assert not any(t.is_alive() for t in ts)
    assert not errors, errors
    assert not [r for r in caplog.records if r.levelname == "ERROR"], [r.getMessage() for r in caplog.records]
    with SessionLocal() as db:
        assert db.get(Plan, plan_id).state == "expired"
