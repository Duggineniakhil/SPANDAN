"""Run log: idempotent upload, ts back-fill, validation, owner scope, run-hours summary."""
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app.analytics.runlog import summarize
from app.main import app

NOW = datetime(2026, 12, 13, 12, 0, tzinfo=UTC)  # 17:30 IST on 2026-12-13


def url(m) -> str:
    return f"/api/v1/machines/{m['id']}/run-log"


def row(seq: int, ts: datetime | None = None, **kw) -> dict:
    d = {"seq": seq, "boot": 1, "uptime_s": seq * 60, "ts": ts.isoformat() if ts else None,
         "rms_mg": 40, "peak_mg": 150, "running": True, "boot_start": False}
    return d | kw


def up(client, m, rows, sensor="SPANDAN-1A2B"):
    return client.post(url(m), json={"sensor_id": sensor, "records": rows})


def test_upload_is_idempotent(client, machine):
    rows = [row(i) for i in range(3)]
    assert up(client, machine, rows).json() == {"accepted": 3, "duplicates": 0}
    assert up(client, machine, rows).json() == {"accepted": 0, "duplicates": 3}
    assert up(client, machine, [row(1), row(1), row(9)]).json() == {"accepted": 1, "duplicates": 2}


def test_ts_is_backfilled_once(client, machine):
    ts = datetime.now(UTC) - timedelta(hours=1)
    up(client, machine, [row(0)])
    assert up(client, machine, [row(0, ts)]).json() == {"accepted": 0, "duplicates": 1}
    later = ts + timedelta(hours=1)
    up(client, machine, [row(0, later - timedelta(minutes=5))])  # ts already set: not changed
    last = client.get(f"/api/v1/machines/{machine['id']}/run-hours").json()["last_record_at"]
    assert last == ts.isoformat().replace("+00:00", "Z")


@pytest.mark.parametrize("bad", [
    row(-1), row(1, rms_mg=65536), row(1, peak_mg=-1), row(1, uptime_s=-5),
    row(1, ts=datetime.now(UTC) + timedelta(days=2)),
])
def test_validation_errors(client, machine, bad):
    assert up(client, machine, [bad]).status_code == 422


def test_limits_and_unknown_machine(client, machine):
    assert up(client, machine, [row(i) for i in range(5001)]).status_code == 422
    assert up(client, machine, []).status_code == 422
    assert up(client, {"id": "00000000-0000-0000-0000-000000000000"}, [row(1)]).status_code == 404
    assert client.get(f"/api/v1/machines/{machine['id']}/run-hours", params={"days": 32}).status_code == 422


def test_other_owners_device_gets_403(client, machine):
    o = client.post("/api/v1/owners", json={"name": "Suresh", "phone": "+919811112222", "language": "hi"}).json()
    tok = client.post(f"/api/v1/owners/{o['id']}/devices", json={"name": "p"}).json()["token"]
    phone = TestClient(app, headers={"Authorization": f"Bearer {tok}"})
    assert phone.post(url(machine), json={"sensor_id": "s", "records": [row(1)]}).status_code == 403
    assert phone.get(f"/api/v1/machines/{machine['id']}/run-hours").status_code == 403


def rec(seq, ts, boot=1, running=True, boot_start=False, sensor="S"):
    return SimpleNamespace(sensor_id=sensor, seq=seq, boot=boot, ts=ts, running=running, boot_start=boot_start)


def test_run_minutes_per_ist_day_and_empty_days():
    recs = [rec(0, datetime(2026, 12, 12, 20, 0, tzinfo=UTC)),   # 01:30 IST on the 13th
            rec(1, datetime(2026, 12, 13, 5, 0, tzinfo=UTC)),
            rec(2, datetime(2026, 12, 13, 5, 1, tzinfo=UTC), running=False)]
    out = summarize(recs, 3, NOW)
    assert [d["date"] for d in out["days"]] == ["2026-12-13", "2026-12-12", "2026-12-11"]
    assert (out["days"][0]["run_minutes"], out["days"][0]["logged_minutes"]) == (2, 3)
    assert out["days"][1] == {"date": "2026-12-12", "run_minutes": 0, "logged_minutes": 0, "power_cuts": [],
                              "timeline": "-" * 96}
    tl = out["days"][0]["timeline"]
    # 01:30 IST ran -> slot 6; 10:30 IST: one running + one stopped minute -> counts as ran (half) -> slot 42
    assert len(tl) == 96 and tl[6] == "R" and tl[42] == "R" and tl.count("-") == 94
    assert out["last_record_at"] == "2026-12-13T05:01:00Z"


def test_power_cut_both_ends_known():
    recs = [rec(5, datetime(2026, 12, 13, 4, 0, tzinfo=UTC)),
            rec(6, datetime(2026, 12, 13, 4, 31, tzinfo=UTC), boot=2, boot_start=True, running=False)]
    cut = summarize(recs, 1, NOW)["days"][0]["power_cuts"]
    assert cut == [{"from": "2026-12-13T04:01:00Z", "to": "2026-12-13T04:31:00Z", "minutes": 30}]


def test_power_cut_unknown_start_and_fully_undated():
    recs = [rec(1, None), rec(2, datetime(2026, 12, 13, 6, 0, tzinfo=UTC), boot=2, boot_start=True),
            rec(3, None, boot=2), rec(4, None, boot=3, boot_start=True)]
    out = summarize(recs, 1, NOW)
    assert out["days"][0]["power_cuts"] == [{"from": None, "to": "2026-12-13T06:00:00Z", "minutes": None}]
    assert out["undated_power_cuts"] == 1


def test_run_hours_endpoint(client, machine):
    t = datetime.now(UTC) - timedelta(minutes=2)
    up(client, machine, [row(0, t), row(1, t + timedelta(minutes=1), running=False)])
    r = client.get(f"/api/v1/machines/{machine['id']}/run-hours", params={"days": 2})
    assert r.status_code == 200
    body = r.json()
    assert len(body["days"]) == 2 and sum(d["logged_minutes"] for d in body["days"]) == 2
    assert sum(d["run_minutes"] for d in body["days"]) == 1
