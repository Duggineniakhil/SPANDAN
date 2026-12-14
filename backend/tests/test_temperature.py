"""Motor temperature from the sensor box (DS18B20): stored with each reading, a hint in the diagnosis and for the agent."""
from datetime import UTC, datetime, timedelta

from sqlalchemy import select, update

from app.analytics.temperature import temperature_context, temperature_note
from app.db import SessionLocal
from app.models import Machine, Telemetry
from tests.test_agent import _ctx, call, event_id  # noqa: F401  (event_id is a fixture)
from tests.test_telemetry import URL, batch, make_row
from tests.test_worker import report, upload, win


def _learned_at(machine_id, minutes_ago_start: int, minutes_ago_done: int):
    now = datetime.now(UTC)
    with SessionLocal() as db:
        db.execute(update(Machine).where(Machine.id == machine_id).values(
            state="monitoring", baseline_started_at=now - timedelta(minutes=minutes_ago_start),
            baseline_done_at=now - timedelta(minutes=minutes_ago_done)))
        db.commit()


def _readings(client, machine, temps_by_minutes_ago: dict[float, float]):
    rows = [make_row(minutes_ago=m, temperature_c=t) for m, t in temps_by_minutes_ago.items()]
    r = client.post(URL, json=batch(machine, rows))
    assert r.status_code == 200 and r.json()["accepted"] == len(rows), r.text


def test_readings_keep_the_temperature_and_reject_nonsense(client, machine):
    _readings(client, machine, {1: 41.5})
    with SessionLocal() as db:
        assert db.scalar(select(Telemetry.temperature_c)) == 41.5
    bad = client.post(URL, json=batch(machine, [make_row(temperature_c=400)]))
    assert bad.status_code == 422
    assert client.post(URL, json=batch(machine, [make_row()])).status_code == 200  # no probe: no temperature


def test_hot_compared_with_the_temperature_learned_as_normal(client, machine):
    _readings(client, machine, {m: 40.0 for m in (55, 52, 50, 48, 45)})  # while learning
    _learned_at(machine["id"], 60, 40)
    _readings(client, machine, {4: 57.0, 3: 58.0, 2: 58.5, 1: 59.0})
    with SessionLocal() as db:
        ctx = temperature_context(db, db.get(Machine, machine["id"]))
    assert ctx == {"normal_c": 40.0, "now_c": 58.2, "rise_c": 18.2, "hot": True}
    assert "bearing" in temperature_note(ctx, "bearing_outer")
    assert "cooling" in temperature_note(ctx, "looseness")
    assert temperature_note({**ctx, "rise_c": 5.0, "now_c": 45.0, "hot": False}, "looseness") is None
    assert temperature_note(None, "looseness") is None  # no probe


def test_hot_motor_adds_a_hint_to_the_diagnosis_not_a_fault(client, machine):
    _readings(client, machine, {m: 38.0 for m in (55, 50, 45)})
    _learned_at(machine["id"], 60, 40)
    _readings(client, machine, {3: 61.0, 2: 62.0, 1: 62.5})
    upload(client, machine, "baseline", [win("none", seed=s) for s in (1, 2, 3)])
    upload(client, machine, "alert", [win("bearing_outer", seed=s) for s in (4, 5, 6)])
    d = report(client, machine)["diagnosis"]
    top = d["faults"][0]
    assert top["fault"] == "bearing_outer"  # vibration still names the fault
    assert "BPFO" in top["evidence"] and "hotter than normal" in top["evidence"] and "bearing" in top["evidence"]


def test_normal_temperature_leaves_the_diagnosis_alone(client, machine):
    _readings(client, machine, {m: 38.0 for m in (55, 50, 45)})
    _learned_at(machine["id"], 60, 40)
    _readings(client, machine, {2: 40.0, 1: 40.5})
    upload(client, machine, "baseline", [win("none", seed=s) for s in (1, 2, 3)])
    upload(client, machine, "alert", [win("imbalance", seed=s) for s in (4, 5, 6)])
    assert "°C" not in report(client, machine)["diagnosis"]["faults"][0]["evidence"]


def test_agent_sees_the_motor_temperature(client, machine, event_id):  # noqa: F811
    with SessionLocal() as db:
        out, err = call(_ctx(db, event_id), "get_machine_context")
    assert not err and out["motor_temperature"] is None  # no probe on this box
    _readings(client, machine, {1: 44.0})
    with SessionLocal() as db:
        out, _ = call(_ctx(db, event_id), "get_machine_context")
    assert out["motor_temperature"]["now_c"] == 44.0
