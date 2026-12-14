"""Silent-sensor and power-cut messages to the owner: sent once, in the owner's language."""
import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy import select

from app.alerts import alert_power_cuts, run_alerts
from app.db import SessionLocal
from app.models import Machine, Message, RunLogRecord
from tests.test_runlog import row, up

NOW = datetime.now(UTC)


def msgs(kind: str) -> list[Message]:
    with SessionLocal() as db:
        return list(db.scalars(select(Message).where(Message.kind == kind).order_by(Message.created_at)))


def set_state(machine, state="monitoring"):
    with SessionLocal() as db:
        db.get(Machine, uuid.UUID(machine["id"])).state = state
        db.commit()


def heard(client, machine, seq, at):
    """Upload a record and pretend the server got it at `at` (received_at is the server's clock)."""
    up(client, machine, [row(seq, min(at, NOW))])
    with SessionLocal() as db:
        for r in db.scalars(select(RunLogRecord).where(RunLogRecord.seq == seq)):
            r.received_at = at
        db.commit()


def tick(now):
    with SessionLocal() as db:
        return run_alerts(db, now)


def test_silent_sensor_alerts_once_then_says_when_back(client, machine):
    set_state(machine)
    assert tick(NOW + timedelta(hours=5)) == 0  # never sent anything: not a silence
    heard(client, machine, 0, NOW - timedelta(minutes=2))
    assert tick(NOW + timedelta(minutes=20)) == 0  # under 30 minutes
    assert tick(NOW + timedelta(minutes=40)) == 1
    assert tick(NOW + timedelta(minutes=70)) == 0  # same silence: not repeated
    [m] = msgs("sensor_silent")
    assert "Main grinder motor" in m.text and "ಸೆನ್ಸರ್" in m.text  # owner's language (kn)
    heard(client, machine, 1, NOW + timedelta(minutes=75))  # data is back
    assert tick(NOW + timedelta(minutes=76)) == 1 and len(msgs("sensor_back")) == 1
    assert tick(NOW + timedelta(minutes=77)) == 0
    assert tick(NOW + timedelta(hours=3)) == 1 and len(msgs("sensor_silent")) == 2  # a new silence


def test_machine_not_in_monitoring_is_not_checked(client, machine):
    up(client, machine, [row(0)])
    assert tick(NOW + timedelta(hours=5)) == 0  # state is setup


def test_power_cut_alerted_once_per_cut(client, machine):
    t = NOW - timedelta(hours=2)
    rows = [row(0, t), row(1, t + timedelta(minutes=1)),
            row(2, t + timedelta(minutes=31), boot=2, boot_start=True)]  # off ~30 minutes
    up(client, machine, rows)
    [m] = msgs("power_cut")
    assert "29" in m.text and "Main grinder motor" in m.text
    up(client, machine, rows + [row(3, t + timedelta(minutes=32), boot=2)])
    assert len(msgs("power_cut")) == 1
    with SessionLocal() as db:  # and a direct call finds nothing new
        assert alert_power_cuts(db, db.get(Machine, uuid.UUID(machine["id"]))) == 0


def test_short_power_cut_is_not_alerted(client, machine):
    t = NOW - timedelta(hours=2)
    up(client, machine, [row(0, t), row(1, t + timedelta(minutes=3), boot=2, boot_start=True)])
    assert msgs("power_cut") == []


def test_quiet_after_the_motor_stopped_is_not_alerted(client, machine):
    """The mill closes for the night: the last minute said 'stopped', so silence is normal."""
    set_state(machine)
    heard(client, machine, 0, NOW - timedelta(minutes=2))
    with SessionLocal() as db:
        for r in db.scalars(select(RunLogRecord)):
            r.running = False
        db.commit()
    assert tick(NOW + timedelta(hours=8)) == 0
