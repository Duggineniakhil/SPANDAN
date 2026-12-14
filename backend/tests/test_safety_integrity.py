"""Integrity fixes: stale plan objects, open-alert and live-plan uniqueness, phone match, sweep isolation,
in-flight agent runs, and plan text pinned to the stored total."""
import copy
import uuid
from datetime import timedelta

import pytest
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from app.agent.llm import Turn
from app.agent.planner import run_planner
from app.approval import sweep as sweep_mod
from app.approval.messages import fmt_when
from app.approval.decision import DecisionError, check_decidable, decide, same_number
from app.approval.state import now_utc
from app.db import SessionLocal
from app.events import PLAN_RUNS_MAX, too_many_agent_runs
from app.models import AnomalyEvent, Job, Plan
from tests.test_agent import KANNADA_SCRIPT, FakeProvider, event_id, good_script, tc  # noqa: F401
from tests.test_approval import OWNER_PHONE, decide as tap, plan_id  # noqa: F401


def test_stale_plan_object_cannot_double_book(client, plan_id):
    with SessionLocal() as stale:
        plan, _ = check_decidable(stale, plan_id, decision="voice", channel="voice", from_phone=OWNER_PHONE)
        stale.commit()  # like voice/reply.py: lock released, the plan object stays loaded as "pending"
        assert plan.state == "pending"
        assert tap(client, plan_id).status_code == 200  # a tap approves it meanwhile
        with pytest.raises(DecisionError) as e:
            decide(stale, plan_id, decision="approve", channel="voice", from_phone=OWNER_PHONE)
        assert e.value.status == 409
    with SessionLocal() as db:
        assert db.scalar(select(func.count()).select_from(Job).where(Job.plan_id == plan_id)) == 1


def test_db_refuses_second_job_second_open_event_second_live_plan(plan_id):
    with SessionLocal() as db:
        plan = db.get(Plan, plan_id)
        event = db.get(AnomalyEvent, plan.event_id)
        # a second live plan for the same alert
        db.add(Plan(id=uuid.uuid4(), event_id=plan.event_id, owner_id=plan.owner_id, plan=plan.plan,
                    total_cost_inr=1, state="pending"))
        with pytest.raises(IntegrityError):
            db.flush()
        db.rollback()
        # a second open alert for the same machine
        db.add(AnomalyEvent(id=uuid.uuid4(), machine_id=event.machine_id, started_at=now_utc(), source="server"))
        with pytest.raises(IntegrityError):
            db.flush()
        db.rollback()
        # a second job for one plan
        plan = db.get(Plan, plan_id)
        db.add(Job(id=uuid.uuid4(), plan_id=plan_id, mechanic_id=uuid.uuid4(), slot_id=uuid.uuid4()))
        with pytest.raises(IntegrityError):
            db.flush()


def test_same_number_uses_country_code():
    assert same_number("+919876543210", "09876543210") and same_number("9876543210", "+91 98765 43210")
    assert not same_number("+19876543210", "9876543210")
    assert not same_number("", "") and not same_number("12345", "12345")


def test_sweep_continues_after_a_bad_plan(client, plan_id, monkeypatch):
    with SessionLocal() as db:
        first = db.get(Plan, plan_id)
        ev = db.get(AnomalyEvent, first.event_id)
        ev2 = AnomalyEvent(id=uuid.uuid4(), machine_id=ev.machine_id, started_at=now_utc(), source="server",
                           status="resolved")
        db.add(ev2)
        db.flush()
        second = Plan(id=uuid.uuid4(), event_id=ev2.id, owner_id=first.owner_id, plan=copy.deepcopy(first.plan),
                      total_cost_inr=first.total_cost_inr, state="pending", voice_script=first.voice_script,
                      expires_at=now_utc() - timedelta(hours=1))
        first.expires_at = now_utc() - timedelta(hours=1)
        db.add(second)
        db.commit()
        second_id = second.id
    real = sweep_mod.expire

    def flaky(db, plan, owner, **kw):
        if plan.id == plan_id:
            raise RuntimeError("boom")
        return real(db, plan, owner, **kw)

    monkeypatch.setattr(sweep_mod, "expire", flaky)
    with SessionLocal() as db:
        res = sweep_mod.sweep(db)
    assert res.expired == 1
    with SessionLocal() as db:
        assert db.get(Plan, plan_id).state == "pending" and db.get(Plan, second_id).state == "expired"


def test_run_in_progress_counts_towards_the_cap(event_id, monkeypatch):
    monkeypatch.setattr("app.events.PLAN_RUNS_MAX", 1)
    seen = []

    def script():
        with SessionLocal() as other:  # another request, while the model is "thinking"
            seen.append(too_many_agent_runs(other, event_id))
        yield Turn(text="I give up")

    with SessionLocal() as db:
        run_planner(db, event_id, providers=[FakeProvider("fake", script)])
    assert seen == [True]


def test_plan_text_states_the_stored_total_and_slot(event_id):
    def script():
        yield Turn(tool_calls=[tc("get_machine_context")])
        res = yield Turn(tool_calls=[tc("search_parts", part_code="6205-2RS")])
        best = res[0].content["options"][0]
        res = yield Turn(tool_calls=[tc("request_quote", dealer_id=best["dealer_id"], part_code="6205-2RS", qty=1),
                                     tc("find_repair_slots", skill="bearing")])
        yield Turn(tool_calls=[tc("submit_plan", quote_id=res[0].content["quote_id"],
                                  slot_id=res[1].content["slots"][0]["slot_id"], fault_code="bearing_outer",
                                  summary_en="x", voice_script=KANNADA_SCRIPT.replace("₹1,950", "₹1"))])

    with SessionLocal() as db:
        res = run_planner(db, event_id, providers=[FakeProvider("fake", script)])
        plan = db.get(Plan, res.plan_id)
        text = plan.voice_script["text"]
        slot = next(a for a in plan.plan["actions"] if a["type"] == "book_mechanic")
    assert "₹1." not in text and "₹1630." in text.replace(str(plan.total_cost_inr), "1630")
    assert text.splitlines()[-1] == f"₹{plan.total_cost_inr}, {fmt_when(slot['start'], 'kn')}"
