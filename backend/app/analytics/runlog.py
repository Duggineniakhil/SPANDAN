"""Run log -> daily run-hours and power cuts (pure; no database)."""
from datetime import UTC, datetime, timedelta, timezone

IST = timezone(timedelta(hours=5, minutes=30))


def _iso(t: datetime | None) -> str | None:
    return t.astimezone(UTC).isoformat().replace("+00:00", "Z") if t else None


SLOT_MIN = 15
SLOTS = 24 * 60 // SLOT_MIN


def _timeline(slots: list[list[int]]) -> str:
    """One character per 15 minutes: R ran (at least half the logged minutes), S stopped, - no log."""
    return "".join("-" if logged == 0 else "R" if run * 2 >= logged else "S" for run, logged in slots)


def summarize(records, days: int, now: datetime, last_record_at: datetime | None = None) -> dict:
    """`records`: objects with sensor_id, seq, boot, ts (aware or None), running, boot_start.

    Power cut = a BOOT record whose previous record (same sensor, by seq) has a lower boot number.
    """
    today = now.astimezone(IST).date()
    out = {(today - timedelta(days=i)): {"run_minutes": 0, "logged_minutes": 0, "power_cuts": []} for i in range(days)}
    # When it ran, per 15 minutes of the IST day: [running minutes, logged minutes] for each of 96 slots
    slots = {d: [[0, 0] for _ in range(SLOTS)] for d in out}
    undated = 0
    by_sensor: dict[str, list] = {}
    for r in records:
        by_sensor.setdefault(r.sensor_id, []).append(r)
        if r.ts is None:
            continue
        local = r.ts.astimezone(IST)
        day = out.get(local.date())
        if day is not None and not r.boot_start:
            day["logged_minutes"] += 1
            day["run_minutes"] += bool(r.running)
            slot = slots[local.date()][(local.hour * 60 + local.minute) // SLOT_MIN]
            slot[0] += bool(r.running)
            slot[1] += 1
    for recs in by_sensor.values():
        recs.sort(key=lambda r: r.seq)
        for prev, cur in zip(recs, recs[1:]):
            if not (cur.boot_start and prev.boot < cur.boot):
                continue
            start = prev.ts + timedelta(seconds=60) if prev.ts else None
            end = cur.ts
            minutes = max(0, round((end - start).total_seconds() / 60)) if start and end else None
            anchor = start or end
            if anchor is None:
                undated += 1
            elif (day := out.get(anchor.astimezone(IST).date())) is not None:
                day["power_cuts"].append({"from": _iso(start), "to": _iso(end), "minutes": minutes})
    if last_record_at is None:
        last_record_at = max((r.ts for r in records if r.ts), default=None)
    return {
        "days": [{"date": d.isoformat(), **v, "timeline": _timeline(slots[d])} for d, v in out.items()],
        "undated_power_cuts": undated,
        "last_record_at": _iso(last_record_at),
    }
