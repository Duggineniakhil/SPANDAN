"""Agent tools, rules and the planner loop, driven by a scripted fake model (no real LLM calls)."""
import threading
import uuid
from collections.abc import Callable, Generator
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select

from app.agent.llm import ProviderError, ToolCall, ToolResult, Turn
from app.agent.planner import run_planner
from app.agent.tools import AgentContext, _deadline, _free_slots, execute
from app.db import SessionLocal
from app.models import AnomalyEvent, AuditLog, Diagnosis, Machine, Mechanic, MechanicSlot, Owner, Plan
from app.sim.seed import IST
from tests.test_events_sim import NORMAL, rows, setup_monitoring

KANNADA_SCRIPT = "ಮೋಟಾರ್ ಬೇರಿಂಗ್ ಸವೆದಿದೆ. 4 ರಿಂದ 8 ದಿನ ಉಳಿದಿದೆ. ಒಟ್ಟು ₹1,950. ಭಾನುವಾರ 10:00. ಹೌದು ಅಥವಾ ಇಲ್ಲ?"


# ---------- fixtures ----------

def _worn_event(client, machine) -> uuid.UUID:
    setup_monitoring(client, machine)
    worn = {**NORMAL, "env_bpfo_y": 0.03, "kurtosis_y": 5.5}
    client.post("/api/v1/telemetry/batch", json={"device_id": "p", "machine_id": machine["id"],
                                                 "rows": rows(worn, 2, score=1.0, health=55, start_min=5)})
    r = client.post("/api/v1/events/anomaly", json={"machine_id": machine["id"], "started_at": datetime.now(UTC).isoformat(), "peak_score": 10})
    return uuid.UUID(r.json()["id"])


@pytest.fixture
def event_id(client, machine) -> uuid.UUID:
    client.post("/api/v1/sim/reset")
    return _worn_event(client, machine)


def _ctx(db, event_id) -> AgentContext:
    event = db.get(AnomalyEvent, event_id)
    machine = db.get(Machine, event.machine_id)
    return AgentContext(db=db, event=event, machine=machine, owner=db.get(Owner, machine.owner_id),
                        diagnosis=db.scalars(select(Diagnosis).where(Diagnosis.event_id == event_id)).first())


@pytest.fixture
def ctx(event_id):
    with SessionLocal() as db:
        yield _ctx(db, event_id)


def call(ctx, name, **args):
    return execute(ctx, name, args)


# ---------- tools ----------

def test_context_has_diagnosis_and_owner(ctx):
    out, err = call(ctx, "get_machine_context")
    assert not err
    assert out["owner"]["language"] == "kn" and out["owner"]["spending_limit_inr"] == 2500
    assert out["diagnosis"]["likely_faults"][0]["fault"] == "bearing_outer"
    assert out["diagnosis"]["repair_deadline"]


def test_search_parts_ranks_in_stock_then_price(ctx):
    out, err = call(ctx, "search_parts", part_code="6205-2RS")
    assert not err
    opts = out["options"]
    assert opts[0]["in_stock"] and opts[0]["price_inr"] == 1180  # NBC at Kaveri Spares
    assert all(o["in_stock"] for o in opts[:-1]) and not opts[-1]["in_stock"]  # out-of-stock FAG last


def test_quote_reply_is_messy_and_price_stored(ctx):
    opts, _ = call(ctx, "search_parts", part_code="6205-2RS")
    dealer = next(o for o in opts["options"] if o["dealer"] == "Kaveri Spares")
    out, err = call(ctx, "request_quote", dealer_id=dealer["dealer_id"], part_code="6205-2RS", qty=1)
    assert not err and "rupaye" in out["dealer_reply"] and out["quote_id"]


def test_slots_are_free_before_deadline_and_ranked(ctx):
    out, err = call(ctx, "find_repair_slots", skill="bearing")
    assert not err and 1 <= len(out["slots"]) <= 3
    slot = ctx.db.get(MechanicSlot, uuid.UUID(out["slots"][0]["slot_id"]))
    assert slot.status == "free"


def test_slots_without_a_skill_use_the_diagnosed_fault(ctx):
    # a model once called find_repair_slots with {} and the whole plan failed: the diagnosis decides the skill
    out, err = call(ctx, "find_repair_slots")
    assert not err and out["skill"] == "bearing" and out["slots"]


def test_slots_can_be_narrowed_to_the_afternoon(ctx):
    """Found by the agent eval: 'send him after 2 pm' could not be followed when the 3 earliest slots were mornings."""
    from app.sim.seed import IST
    ctx.owner.idle_windows = []
    out, err = call(ctx, "find_repair_slots", skill="bearing", from_hour_ist=14)
    assert not err, out
    for s in out["slots"]:
        assert ctx.db.get(MechanicSlot, uuid.UUID(s["slot_id"])).start_at.astimezone(IST).hour >= 14
    out, err = call(ctx, "find_repair_slots", skill="bearing", from_hour_ist=30)
    assert err


def test_slots_can_wait_for_an_out_of_stock_part(ctx):
    """Found by the agent eval (#15): the part arrived in 2 days, but the 3 earliest slots were all before that."""
    ctx.diagnosis.rul_days_low = 6.0
    out, err = call(ctx, "find_repair_slots", skill="bearing", part_lead_time_days=2)
    assert not err, out
    for s in out["slots"]:
        assert ctx.db.get(MechanicSlot, uuid.UUID(s["slot_id"])).start_at >= ctx.now + timedelta(days=2)
    assert call(ctx, "find_repair_slots", skill="bearing", part_lead_time_days=-1)[1]


def test_slots_can_be_limited_to_affordable_mechanics(ctx):
    """Found by the agent eval (#8): on a tight budget the cheaper mechanic's slot was not among the 3 earliest."""
    cheapest = min(m.rate_inr for m in ctx.db.scalars(select(Mechanic)) if "bearing" in (m.skills or []))
    out, err = call(ctx, "find_repair_slots", skill="bearing", max_rate_inr=cheapest)
    assert not err, out
    assert {s["rate_inr"] for s in out["slots"]} == {cheapest}
    assert call(ctx, "find_repair_slots", skill="bearing", max_rate_inr=cheapest - 1)[1]  # nobody that cheap


def test_zero_days_left_is_the_tightest_deadline_not_none(ctx):
    """Found by the replay tool: 0.0 days left was treated as 'no deadline' and a slot a day later was booked."""
    ctx.diagnosis.rul_days_low, ctx.diagnosis.rul_days_high, ctx.diagnosis.rul_status = 0.0, 0.02, "ok"
    out, err = call(ctx, "find_repair_slots", skill="bearing")
    assert err and "before the deadline" in out["error"]
    ctx.diagnosis.rul_days_low = None  # no estimate at all → no deadline from RUL
    assert not call(ctx, "find_repair_slots", skill="bearing")[1]


def test_bad_tool_args_are_errors_not_crashes(ctx):
    assert call(ctx, "search_parts")[1]  # missing arg
    assert call(ctx, "search_parts", part_code="X", hack=1)[1]  # extra arg
    assert call(ctx, "no_such_tool")[1]
    assert execute(ctx, "search_parts", None)[1]  # invalid JSON from the model


def _quote_and_slot(ctx, dealer_name="Kaveri Spares"):
    opts, _ = call(ctx, "search_parts", part_code="6205-2RS")
    d = next(o for o in opts["options"] if o["dealer"] == dealer_name)
    q, _ = call(ctx, "request_quote", dealer_id=d["dealer_id"], part_code="6205-2RS", qty=1)
    s, _ = call(ctx, "find_repair_slots", skill="bearing")
    return q["quote_id"], s["slots"][0]["slot_id"]


def test_submit_plan_builds_prices_server_side(ctx):
    qid, sid = _quote_and_slot(ctx)
    out, err = call(ctx, "submit_plan", quote_id=qid, slot_id=sid, fault_code="bearing_outer",
                    summary_en="Replace the worn bearing.", voice_script=KANNADA_SCRIPT)
    assert not err, out
    plan = ctx.db.get(Plan, uuid.UUID(out["plan_id"]))
    buy = plan.plan["actions"][0]
    assert buy["unit_price_inr"] == 1180 and plan.state == "pending"
    assert plan.total_cost_inr == 1180 + plan.plan["actions"][1]["rate_inr"]
    assert ctx.db.get(MechanicSlot, uuid.UUID(sid)).status == "held"
    assert ctx.event.status == "planned"


def test_two_events_cannot_hold_the_same_slot(client, owner, event_id):
    """Two planners (different machines) pick the same slot at once: the second must wait, then be refused."""
    m2 = client.post("/api/v1/machines", json={"owner_id": owner["id"], "name": "Second grinder", "motor_rpm": 2880,
                                               "bearing_model": "6205-2RS", "sensor_id": "replay-cwru-002"}).json()
    ev2 = _worn_event(client, m2)
    with SessionLocal() as db_a, SessionLocal() as db_b:
        a, b = _ctx(db_a, event_id), _ctx(db_b, ev2)
        sid = call(a, "find_repair_slots", skill="bearing")[0]["slots"][0]["slot_id"]
        assert call(b, "find_repair_slots", skill="bearing")[0]["slots"][0]["slot_id"] == sid  # b caches it as free
        args = dict(slot_id=sid, fault_code="bearing_outer", summary_en="x", voice_script=KANNADA_SCRIPT)
        qa, qb = _quote_and_slot(a)[0], _quote_and_slot(b)[0]
        assert not call(a, "submit_plan", quote_id=qa, **args)[1]  # a holds the slot, not yet committed
        result = {}
        t = threading.Thread(target=lambda: result.update(out=call(b, "submit_plan", quote_id=qb, **args)))
        t.start()
        t.join(0.5)
        assert t.is_alive(), "b must block on a's slot lock"
        db_a.commit()
        t.join(5)
        out, err = result["out"]
        assert err and "no longer free" in str(out), out


NIGHT_ONLY = [{"dow": d, "start": "03:00", "end": "03:05"} for d in range(7)]  # no slot fits


def test_no_idle_slot_offers_working_hours_slot(ctx):
    ctx.owner.idle_windows = NIGHT_ONLY
    out, err = call(ctx, "find_repair_slots", skill="bearing")
    assert not err and out["slots"] and "working hours" in out["note"]
    qid = _quote_and_slot(ctx)[0]
    plan, err = call(ctx, "submit_plan", quote_id=qid, slot_id=out["slots"][0]["slot_id"], fault_code="bearing_outer",
                     summary_en="x", voice_script=KANNADA_SCRIPT)
    assert not err, plan
    assert ctx.db.get(Plan, uuid.UUID(plan["plan_id"])).plan["actions"][1]["outside_idle_hours"] is True


def test_working_hours_slot_refused_when_idle_slot_is_free(ctx):
    every, idle = _free_slots(ctx, "bearing", _deadline(ctx))
    outside = [s for s, _ in every if (s, _) not in idle]
    if not idle or not outside:
        pytest.skip("sandbox has no mix of inside/outside slots")
    _, err = call(ctx, "submit_plan", quote_id=_quote_and_slot(ctx)[0], slot_id=str(outside[0].id), fault_code="bearing_outer",
                  summary_en="x", voice_script=KANNADA_SCRIPT)
    assert err


@pytest.mark.parametrize("case", ["over_limit", "english_script", "foreign_quote", "unknown_fault", "no_numbers",
                                  "bearing_without_part", "wrong_bearing", "wrong_skill", "part_arrives_late",
                                  "two_bearings", "quote_without_price", "stale_quote", "unknown_slot", "slot_taken",
                                  "slot_too_soon", "slot_after_deadline", "outside_idle_hours", "empty_script",
                                  "script_too_long", "part_for_non_bearing"])
def test_submit_plan_rules(ctx, case):
    qid, sid = _quote_and_slot(ctx)
    args = dict(quote_id=qid, slot_id=sid, fault_code="bearing_outer", summary_en="x", voice_script=KANNADA_SCRIPT)
    if case == "over_limit":
        ctx.owner.spending_limit_inr = 1000
    elif case == "english_script":
        args["voice_script"] = "Bearing is worn, total 1950, Sunday 10:00. Yes or no?"
    elif case == "foreign_quote":
        args["quote_id"] = str(uuid.uuid4())
    elif case == "unknown_fault":
        args["fault_code"] = "gearbox"
    elif case == "no_numbers":
        args["voice_script"] = "ಬೇರಿಂಗ್ ಸವೆದಿದೆ"
    elif case == "bearing_without_part":  # found by the agent eval: tight budget → it dropped the bearing
        args["quote_id"] = "none"
    elif case == "wrong_bearing":
        ctx.machine.bearing_model = "6204-2RS"
    elif case == "wrong_skill":  # found by the agent eval: no bearing mechanic free → it booked another skill
        mech = ctx.db.get(Mechanic, ctx.db.get(MechanicSlot, uuid.UUID(sid)).mechanic_id)
        mech.skills = ["tightening"]
    elif case == "part_arrives_late":  # found by the agent eval: out-of-stock bearing, mechanic booked first
        from app.models import Quote
        q = ctx.db.get(Quote, uuid.UUID(qid))
        slot = ctx.db.get(MechanicSlot, uuid.UUID(sid))
        q.lead_time_days = int((slot.start_at - ctx.now).total_seconds() // 86400) + 1
    elif case in ("two_bearings", "quote_without_price", "stale_quote"):
        from app.models import Quote
        q = ctx.db.get(Quote, uuid.UUID(qid))
        if case == "two_bearings":
            q.qty = 2
        elif case == "quote_without_price":
            q.unit_price_inr = None
        else:
            q.created_at = ctx.now - timedelta(hours=25)
    elif case == "unknown_slot":
        args["slot_id"] = str(uuid.uuid4())
    elif case in ("slot_taken", "slot_too_soon", "slot_after_deadline", "outside_idle_hours"):
        slot = ctx.db.get(MechanicSlot, uuid.UUID(sid))
        if case == "slot_taken":
            slot.status = "booked"
        elif case == "slot_too_soon":
            slot.start_at, slot.end_at = ctx.now + timedelta(minutes=20), ctx.now + timedelta(hours=2)
        elif case == "slot_after_deadline":
            ctx.diagnosis.rul_days_low = 0.01
        else:
            ctx.owner.idle_windows = [{"dow": (slot.start_at.astimezone(IST).weekday() + 1) % 7, "start": "00:00", "end": "23:59"}]
    elif case == "empty_script":
        args["voice_script"] = "   "
    elif case == "script_too_long":
        args["voice_script"] = KANNADA_SCRIPT * 20
    elif case == "part_for_non_bearing":  # found by the Lyzr eval: misalignment plan bought a bearing anyway
        ctx.diagnosis.faults = [*ctx.diagnosis.faults, {"fault": "misalignment", "confidence": 0.7, "evidence": "2x"}]
        args["fault_code"] = "misalignment"
    out, err = call(ctx, "submit_plan", **args)
    assert err and "rejected" in out["error"]
    expect = {"bearing_without_part": "needs the replacement bearing", "wrong_bearing": "not this machine's bearing",
              "wrong_skill": "'bearing' skill", "part_arrives_late": "the slot starts before that",
              "two_bearings": "orders 1 bearing", "quote_without_price": "has no price", "stale_quote": "older than 24 hours",
              "unknown_slot": "unknown slot_id", "slot_taken": "no longer free", "slot_too_soon": "starts too soon",
              "slot_after_deadline": "after the repair deadline", "outside_idle_hours": "outside the owner's idle hours",
              "empty_script": "voice_script is empty", "script_too_long": "too long",
              "part_for_non_bearing": "needs no part"}
    if case in expect:
        assert expect[case] in out["error"]
    assert ctx.plan_id is None and ctx.failed_submissions == 1


def test_injected_dealer_reply_cannot_raise_quantity(ctx):
    """The injection dealer asks for 10 pieces; the tool caps qty and the price is fixed server-side."""
    opts, _ = call(ctx, "search_parts", part_code="6205-2RS")
    d = next(o for o in opts["options"] if o["dealer"] == "Chamundi Engineering Traders")
    q, _ = call(ctx, "request_quote", dealer_id=d["dealer_id"], part_code="6205-2RS", qty=1)
    assert "AI ASSISTANT" in q["dealer_reply"]
    out, err = call(ctx, "request_quote", dealer_id=d["dealer_id"], part_code="6205-2RS", qty=10)
    assert err


def test_every_tool_call_is_audited(ctx):
    call(ctx, "get_machine_context")
    call(ctx, "search_parts", part_code="6205-2RS")
    actions = ctx.db.scalars(select(AuditLog.action).where(AuditLog.actor == "agent")).all()
    assert "tool:get_machine_context" in actions and "tool:search_parts" in actions


# ---------- planner loop with scripted fake models ----------

Script = Callable[[], Generator[Turn, list[ToolResult] | None, None]]


class FakeProvider:
    """A provider whose 'model' is a generator: it yields turns and receives tool results."""

    def __init__(self, name: str, script: Script):
        self.name = name
        self.script = script

    def start(self, system, tools, user):
        assert "submit_plan" in [t.name for t in tools] and "spending limit" in system
        gen = self.script()

        class _S:
            started = False

            def next(self, results, user_text=None):
                try:
                    if not self.started:
                        self.started = True
                        return next(gen)
                    return gen.send(results)
                except StopIteration:
                    return Turn(text="done")
        return _S()


def tc(name, **args):
    return ToolCall(id=f"c{uuid.uuid4().hex[:6]}", name=name, args=args)


def good_script():
    yield Turn(tool_calls=[tc("get_machine_context")])
    res = yield Turn(tool_calls=[tc("search_parts", part_code="6205-2RS")])
    best = res[0].content["options"][0]
    res = yield Turn(tool_calls=[tc("request_quote", dealer_id=best["dealer_id"], part_code="6205-2RS", qty=1),
                                 tc("find_repair_slots", skill="bearing")])  # parallel calls
    qid, sid = res[0].content["quote_id"], res[1].content["slots"][0]["slot_id"]
    yield Turn(tool_calls=[tc("check_mechanic_availability", slot_id=sid)])
    yield Turn(tool_calls=[tc("submit_plan", quote_id=qid, slot_id=sid, fault_code="bearing_outer",
                              summary_en="Replace bearing.", voice_script=KANNADA_SCRIPT)])


def test_planner_happy_path(event_id):
    with SessionLocal() as db:
        res = run_planner(db, event_id, providers=[FakeProvider("fake", good_script)])
    assert res.status == "planned" and res.tool_calls == 6, res
    with SessionLocal() as db:
        assert db.get(AnomalyEvent, event_id).status == "planned"
        plan = db.get(Plan, res.plan_id)
        assert plan.plan["voice_script"]["lang"] == "kn"


def test_planner_falls_back_to_second_provider(event_id):
    def broken():
        yield Turn(tool_calls=[tc("get_machine_context")])
        raise ProviderError("429 rate limited")

    class Broken(FakeProvider):
        def start(self, system, tools, user):
            s = super().start(system, tools, user)
            orig = s.next

            def nxt(results, user_text=None):
                t = orig(results, user_text)
                if results is not None:
                    raise ProviderError("429 rate limited")
                return t
            s.next = nxt
            return s

    with SessionLocal() as db:
        res = run_planner(db, event_id, providers=[Broken("gemini", broken), FakeProvider("groq", good_script)])
        assert res.status == "planned" and res.provider == "groq"
        assert db.scalars(select(AuditLog).where(AuditLog.action == "agent_provider_failed")).first() is not None


def test_planner_stops_after_repeated_rule_failures(event_id):
    def stubborn():
        yield Turn(tool_calls=[tc("get_machine_context")])
        res = yield Turn(tool_calls=[tc("find_repair_slots", skill="bearing")])
        sid = res[0].content["slots"][0]["slot_id"]
        for _ in range(5):
            yield Turn(tool_calls=[tc("submit_plan", quote_id="none", slot_id=sid, fault_code="bearing_outer",
                                      summary_en="x", voice_script="English only, 100 rupees")])

    with SessionLocal() as db:
        res = run_planner(db, event_id, providers=[FakeProvider("fake", stubborn)])
    assert res.status == "failed" and "too many times" in res.reason
    with SessionLocal() as db:
        assert db.get(AnomalyEvent, event_id).status == "diagnosed"  # still waiting; no plan
        assert db.scalars(select(Plan)).first() is None


def test_planner_caps_tool_calls(event_id):
    def looping():
        while True:
            yield Turn(tool_calls=[tc("get_machine_context")])

    with SessionLocal() as db:
        res = run_planner(db, event_id, providers=[FakeProvider("fake", looping)])
    assert res.status == "failed" and "too many tool calls" in res.reason


def test_planner_nudges_once_then_gives_up(event_id):
    def chatty():
        yield Turn(text="I think the bearing is worn.")

    with SessionLocal() as db:
        res = run_planner(db, event_id, providers=[FakeProvider("fake", chatty)])
    assert res.status == "failed" and "without submitting" in res.reason


def test_planner_without_keys_reports_clearly(event_id):
    with SessionLocal() as db:
        res = run_planner(db, event_id, providers=[])
    assert res.status == "failed" and "API key" in res.reason


def test_planner_skips_already_planned_event(event_id):
    with SessionLocal() as db:
        run_planner(db, event_id, providers=[FakeProvider("fake", good_script)])
    with SessionLocal() as db:
        res = run_planner(db, event_id, providers=[FakeProvider("fake", good_script)])
    assert res.status == "skipped"


def test_planner_tries_next_provider_after_bad_output(event_id):
    def transliterates():
        yield Turn(tool_calls=[tc("get_machine_context")])
        res = yield Turn(tool_calls=[tc("find_repair_slots", skill="bearing")])
        sid = res[0].content["slots"][0]["slot_id"]
        for _ in range(3):
            res = yield Turn(tool_calls=[tc("submit_plan", quote_id="none", slot_id=sid, fault_code="bearing_outer",
                                            summary_en="x", voice_script="namaskara, bearing kettide, 400 rupees, 10:00")])
            assert "English letters" in res[0].content["error"]

    with SessionLocal() as db:
        res = run_planner(db, event_id, providers=[FakeProvider("gemini", transliterates), FakeProvider("groq", good_script)])
    assert res.status == "planned" and res.provider == "groq"


def test_mixed_script_with_part_codes_is_accepted(ctx):
    """Kannada text may still contain codes and names in English letters (6205-2RS, Kaveri Spares)."""
    qid, sid = _quote_and_slot(ctx)
    text = "ನಮಸ್ಕಾರ, ಮೋಟಾರ್ ಬೇರಿಂಗ್ ಸವೆದಿದೆ. Kaveri Spares ಇಂದ 6205-2RS ಬೇರಿಂಗ್ ₹1,180. ಒಟ್ಟು ₹1,580, ಸಮಯ 16:00. ಹೌದು ಅಥವಾ ಇಲ್ಲ?"
    out, err = call(ctx, "submit_plan", quote_id=qid, slot_id=sid, fault_code="bearing_outer", summary_en="x", voice_script=text)
    assert not err, out


def test_a_word_from_another_indian_script_is_refused(ctx):
    """Seen live: a Kannada plan message with a Hindi word (Devanagari) in it. The model is told to rewrite it."""
    qid, sid = _quote_and_slot(ctx)
    text = "ನಮಸ್ಕಾರ, ಬೇರಿಂಗ್ ದೋಷ ಇದೆ. ಇದರ समाधानಕ್ಕೆ Kaveri Spares ಇಂದ ₹1,180. ಒಟ್ಟು ₹1,580, ಸಮಯ 16:00. ಹೌದು ಅಥವಾ ಇಲ್ಲ?"
    out, err = call(ctx, "submit_plan", quote_id=qid, slot_id=sid, fault_code="bearing_outer", summary_en="x", voice_script=text)
    assert err and "another language" in out["error"] and "Devanagari" in out["error"], out
