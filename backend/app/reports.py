"""Owner reports (daily / weekly / monthly): build the numbers, write them in the owner's language, send.

Dates are IST. "Money saved" is an estimate and is always labelled so. The text is a fixed template
(app/locales/*.json, section "owner"), never LLM text. Reports go to the app (a Message, which Telegram and
WhatsApp/SMS copy through their own loops) and, if the owner gave an email and Resend is set, by email.
"""
import asyncio
import html
import logging
import uuid
from datetime import UTC, date, datetime, time, timedelta
from typing import Protocol

import httpx
from sqlalchemy import or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.analytics.runlog import IST, summarize
from app.approval.messages import send
from app.audit import audit
from app.config import Settings, get_settings
from app.locales import fmt_day
from app.locales import text as locale_text
from app.models import AnomalyEvent, Machine, MaintenanceRecord, Message, MessageDelivery, Owner, Report, RunLogRecord, Telemetry

log = logging.getLogger(__name__)
CATCH_UP = {"daily": 7, "weekly": 4, "monthly": 2}  # how many finished periods back a late server still sends
EMAIL_ATTEMPTS, EMAIL_GAP, EMAIL_MAX_AGE = 3, timedelta(minutes=5), timedelta(hours=24)
NOT_A_FAULT = ("no_fault_found", "other")  # a repair for these did not stop a breakdown
EMAIL_REFUSED = "Email service refused the address (in test mode it only sends to the account's own email)"
HEALTH_STEP = 5  # health moves by this many points or more = better / worse


# ---------- periods ----------

def period_range(period: str, today: date, *, current: bool = False, weekday: int = 0) -> tuple[date, date]:
    """(start, end) inclusive. Finished period: yesterday | the 7 days before the last `weekday` | last month.
    current=True: the running period up to today."""
    if period == "daily":
        d = today if current else today - timedelta(days=1)
        return d, d
    if period == "weekly":
        start_this = today - timedelta(days=(today.weekday() - weekday) % 7)
        return (start_this, today) if current else (start_this - timedelta(days=7), start_this - timedelta(days=1))
    first = today.replace(day=1)
    if current:
        return first, today
    last = first - timedelta(days=1)
    return last.replace(day=1), last


def _start_for(period: str, end: date) -> date:
    return end if period == "daily" else end - timedelta(days=6) if period == "weekly" else end.replace(day=1)


def _utc(d: date) -> datetime:
    return datetime.combine(d, datetime.min.time(), tzinfo=IST).astimezone(UTC)


# ---------- numbers ----------

def _machine_report(db: Session, machine: Machine, start: date, end: date, s: Settings) -> dict:
    lo, hi = _utc(start), _utc(end + timedelta(days=1))
    days = (end - start).days + 1
    logs = db.scalars(select(RunLogRecord).where(
        RunLogRecord.machine_id == machine.id,
        ((RunLogRecord.ts >= lo - timedelta(days=1)) & (RunLogRecord.ts < hi))
        | (RunLogRecord.ts.is_(None) & (RunLogRecord.received_at >= lo) & (RunLogRecord.received_at < hi)))).all()
    summary = summarize(logs, days, datetime.combine(end, datetime.min.time(), tzinfo=IST) + timedelta(hours=12))
    logged = [d for d in summary["days"] if d["logged_minutes"]]
    run_min = sum(d["run_minutes"] for d in summary["days"])
    cuts = [c for d in summary["days"] for c in d["power_cuts"]]

    hs = db.scalars(select(Telemetry.health_index).where(
        Telemetry.machine_id == machine.id, Telemetry.ts >= lo, Telemetry.ts < hi,
        Telemetry.health_index.is_not(None)).order_by(Telemetry.ts)).all()
    health = {"first": None, "last": None, "min": None, "direction": None}
    if hs:
        delta = hs[-1] - hs[0]
        health = {"first": round(hs[0]), "last": round(hs[-1]), "min": round(min(hs)),
                  "direction": "better" if delta >= HEALTH_STEP else "worse" if delta <= -HEALTH_STEP else "same"}

    events = db.scalars(select(AnomalyEvent).where(AnomalyEvent.machine_id == machine.id,
                                                   AnomalyEvent.started_at >= lo, AnomalyEvent.started_at < hi)).all()
    alerts = {"count": len(events), "resolved": 0, "false_alarm": 0, "open": 0}
    for e in events:
        alerts[e.status if e.status in ("resolved", "false_alarm") else "open"] += 1

    recs = db.scalars(select(MaintenanceRecord).where(
        MaintenanceRecord.machine_id == machine.id, MaintenanceRecord.done_at >= lo,
        MaintenanceRecord.done_at < hi).order_by(MaintenanceRecord.done_at)).all()
    saved = sum(max(0, s.breakdown_cost_inr + s.breakdown_days_lost * s.mill_daily_income_inr - (r.cost_inr or 0))
                for r in recs if r.event_id and r.problem not in NOT_A_FAULT)
    return {
        "machine_id": str(machine.id), "machine": machine.name,
        "run": {"minutes": run_min, "days_logged": len(logged),
                "avg_minutes_per_logged_day": round(run_min / len(logged)) if logged else None},
        "power_cuts": {"count": len(cuts), "known_minutes": sum(c["minutes"] or 0 for c in cuts),
                       "undated": summary["undated_power_cuts"]},
        "health": health,
        "alerts": alerts,
        "repairs": [{"done_by": r.done_by, "problem": r.problem, "cost_inr": r.cost_inr} for r in recs],
        "money_saved_inr": saved,
    }


def build_report(db: Session, owner: Owner, period: str, end_date: date, settings: Settings | None = None) -> dict:
    s = settings or get_settings()
    start = _start_for(period, end_date)
    machines = db.scalars(select(Machine).where(Machine.owner_id == owner.id, Machine.removed_at.is_(None)).order_by(Machine.created_at)).all()
    ms = [_machine_report(db, m, start, end_date, s) for m in machines]
    firsts = [m["health"]["first"] for m in ms if m["health"]["first"] is not None]
    lasts = [m["health"]["last"] for m in ms if m["health"]["last"] is not None]
    health = {"first": None, "last": None, "direction": None}
    if firsts:
        f, last = round(sum(firsts) / len(firsts)), round(sum(lasts) / len(lasts))
        health = {"first": f, "last": last,
                  "direction": "better" if last - f >= HEALTH_STEP else "worse" if f - last >= HEALTH_STEP else "same"}
    repairs = [r for m in ms for r in m["repairs"]]
    totals = {
        "run_minutes": sum(m["run"]["minutes"] for m in ms),
        "power_cuts": sum(m["power_cuts"]["count"] for m in ms),
        "power_cut_minutes": sum(m["power_cuts"]["known_minutes"] for m in ms),
        "undated_power_cuts": sum(m["power_cuts"]["undated"] for m in ms),
        "health": health,
        "alerts": {k: sum(m["alerts"][k] for m in ms) for k in ("count", "resolved", "false_alarm", "open")},
        "repairs": len(repairs),
        "repairs_by_owner": sum(r["done_by"] == "owner" for r in repairs),
        "repair_cost_inr": sum(r["cost_inr"] or 0 for r in repairs),
        "money_saved_inr": sum(m["money_saved_inr"] for m in ms),
    }
    return {"period": period, "start_date": start.isoformat(), "end_date": end_date.isoformat(),
            "current": end_date >= datetime.now(IST).date(), "estimated": True, "machines": ms, "totals": totals}


# ---------- words ----------

def _hm(minutes: int, lang: str) -> str:
    return locale_text("owner", "report_hm", lang).format(h=minutes // 60, m=minutes % 60)


def _lines(report: dict, lang: str) -> list[tuple[str, str]]:
    t, L = report["totals"], lambda k: locale_text("owner", k, lang)  # noqa: E731
    h = t["health"]
    health = f"{h['first']}% → {h['last']}%" if h["first"] is not None else L("report_health_none")
    cuts = f"{t['power_cuts']}" + (f" ({_hm(t['power_cut_minutes'], lang)})" if t["power_cuts"] else "")
    repairs = f"{t['repairs']}" + (f" (₹{t['repair_cost_inr']})" if t["repairs"] else "")
    return [(L("report_l_run"), _hm(t["run_minutes"], lang)), (L("report_l_cuts"), cuts),
            (L("report_l_health"), health), (L("report_l_alerts"), str(t["alerts"]["count"])),
            (L("report_l_repairs"), repairs), (L("report_l_saved"), f"₹{t['money_saved_inr']}")]


def _title(report: dict, lang: str) -> str:
    return locale_text("owner", f"report_{'now' if report['current'] else 'period'}_{report['period']}", lang)


def _span(report: dict, lang: str) -> str:
    """'7 Dec – 13 Dec 2026' (one day: '12 Dec 2026'), month names in the owner's language."""
    a, b = date.fromisoformat(report["start_date"]), date.fromisoformat(report["end_date"])
    if a == b:
        return fmt_day(b, lang, year=True)
    return f"{fmt_day(a, lang, year=a.year != b.year)} – {fmt_day(b, lang, year=True)}"


def render_text(report: dict, lang: str) -> str:
    late = "\n" + locale_text("owner", "report_late", lang) if report.get("late") else ""
    return f"{_title(report, lang)} ({_span(report, lang)})\n" + \
        "\n".join(f"{k}: {v}" for k, v in _lines(report, lang)) + late


def render_email(report: dict, lang: str) -> tuple[str, str, str]:
    """(subject, html, text): one small inline-styled table, no images."""
    subject = locale_text("owner", "report_subject", lang).format(period=_title(report, lang))
    rows = "".join(f'<tr><td style="padding:6px 12px;border-bottom:1px solid #ddd">{html.escape(k)}</td>'
                   f'<td style="padding:6px 12px;border-bottom:1px solid #ddd"><b>{html.escape(v)}</b></td></tr>'
                   for k, v in _lines(report, lang))
    body = (f'<div style="font-family:Arial,sans-serif;font-size:15px;color:#222"><h3>{html.escape(subject)}</h3>'
            f'<p>{html.escape(_span(report, lang))}</p>'
            + (f'<p>{html.escape(locale_text("owner", "report_late", lang))}</p>' if report.get("late") else "")
            + f'<table style="border-collapse:collapse">{rows}</table></div>')
    return subject, body, render_text(report, lang)


# ---------- email ----------

class EmailClient(Protocol):
    def send(self, to: str, subject: str, html: str, text: str) -> str:
        """Send one email; returns the provider's id. Raises on failure."""


class ResendClient:
    def __init__(self, settings: Settings):
        self.key, self.sender = settings.resend_api_key, settings.report_from_email

    def send(self, to: str, subject: str, html: str, text: str) -> str:
        r = httpx.post("https://api.resend.com/emails", headers={"Authorization": f"Bearer {self.key}"},
                       json={"from": self.sender, "to": [to], "subject": subject, "html": html, "text": text},
                       timeout=15)
        if r.status_code >= 400:
            # Resend's error text can contain the account's own email address: log the status only
            log.warning("Resend refused an email: HTTP %s", r.status_code)
            raise RuntimeError(EMAIL_REFUSED if r.status_code < 500 else f"Email service error (HTTP {r.status_code})")
        return r.json().get("id", "")


def default_email_client(settings: Settings | None = None) -> EmailClient | None:
    s = settings or get_settings()
    return ResendClient(s) if s.resend_api_key else None


# ---------- sending ----------

def deliver_report(db: Session, owner: Owner, report: dict, email: EmailClient | None) -> tuple[Message, list[str]]:
    """Owner Message (app; Telegram/WhatsApp copy it from the outbox) and, if possible, the email.
    Returns the message and the channels used. Adds to the session; the caller commits."""
    msg = send(db, to_kind="owner", to_id=owner.id, kind="report", lang=owner.language,
               text=render_text(report, owner.language))
    from app.telegram import telegram_enabled  # here: app.telegram imports this module

    # Telegram only when the bot is configured: a linked chat alone would just sit in the outbox
    channels = ["app"] + (["telegram"] if owner.telegram_chat_id and telegram_enabled() else [])
    if email and owner.email:
        subject, body, text = render_email(report, owner.language)
        row = MessageDelivery(id=uuid.uuid4(), message_id=msg.id, channel="email", attempts=0,
                              payload={"to": owner.email, "subject": subject, "html": body, "text": text})
        db.flush()  # the message row must exist before its delivery row
        db.add(row)
        if _try_email(db, row, email, datetime.now(UTC), owner.id):
            channels.append("email")
    return msg, channels


def _try_email(db: Session, row: MessageDelivery, email: EmailClient, now: datetime, owner_id: uuid.UUID) -> bool:
    """One send attempt for an email delivery row. Records the error; audits the final give-up."""
    p = row.payload
    row.attempts, row.last_attempt_at = row.attempts + 1, now
    try:
        row.external_id = email.send(p["to"], p["subject"], p["html"], p["text"])
    except Exception as e:
        row.error = str(e)[:300]
        audit(db, actor="system", action="report_email_failed", entity="owner", entity_id=owner_id,
              details={"attempt": row.attempts, "error": row.error})
        if row.attempts >= EMAIL_ATTEMPTS:
            audit(db, actor="system", action="report_email_gave_up", entity="owner", entity_id=owner_id,
                  details={"attempts": row.attempts, "error": row.error})
        return False
    row.sent_at, row.error = now, None
    return True


def retry_emails(db: Session, email: EmailClient, now: datetime | None = None) -> int:
    """Resend unsent report emails: up to EMAIL_ATTEMPTS tries, EMAIL_GAP apart, nothing older than EMAIL_MAX_AGE.
    Returns how many went out. Commits."""
    now = now or datetime.now(UTC)
    rows = db.execute(select(MessageDelivery.id, Message.to_id).join(Message, Message.id == MessageDelivery.message_id).where(
        MessageDelivery.channel == "email", MessageDelivery.sent_at.is_(None), MessageDelivery.payload.is_not(None),
        MessageDelivery.attempts < EMAIL_ATTEMPTS, Message.created_at >= now - EMAIL_MAX_AGE,
        or_(MessageDelivery.last_attempt_at.is_(None), MessageDelivery.last_attempt_at <= now - EMAIL_GAP))
        .order_by(Message.created_at)).all()
    sent = 0
    for row_id, owner_id in rows:
        # one email at a time: lock it, send, mark sent, commit
        row = db.scalar(select(MessageDelivery).where(
            MessageDelivery.id == row_id, MessageDelivery.sent_at.is_(None), MessageDelivery.attempts < EMAIL_ATTEMPTS)
            .with_for_update(skip_locked=True))
        if row is None:
            db.rollback()
            continue
        sent += _try_email(db, row, email, now, owner_id)
        db.commit()
    return sent


def due_periods(owner: Owner, now: datetime, s: Settings) -> list[tuple[str, date, date, bool]]:
    """Finished periods (period, start, end, late) this owner may get now, oldest first, within the catch-up window.
    A period is due from REPORT_HOUR_IST on the first day after it; late = that day has passed. A late one is never
    older than the owner's account."""
    freq, ist = owner.report_frequency, now.astimezone(IST)
    if freq == "off":
        return []
    out, ref = [], ist.date()
    for _ in range(CATCH_UP[freq]):
        start, end = period_range(freq, ref, weekday=s.report_weekday)
        ref = start
        if ist < datetime.combine(end + timedelta(days=1), time(s.report_hour_ist), tzinfo=IST):
            continue
        late = ist.date() > end + timedelta(days=1)
        if late and end < owner.created_at.astimezone(IST).date():
            continue
        out.append((freq, start, end, late))
    return out[::-1]


def run_reports(db: Session, now: datetime | None = None, email: EmailClient | None = None,
                settings: Settings | None = None) -> int:
    """One scheduler tick. Every finished period that is due and has no report yet is made, oldest first (so a
    server that was off catches up). Idempotent: the reports table has one row per owner, period and start date.
    One owner's failure never stops the others. Also retries failed emails. Returns how many reports were made."""
    s, now = settings or get_settings(), now or datetime.now(UTC)
    made = 0
    for owner_id in db.scalars(select(Owner.id).where(Owner.report_frequency != "off")).all():
        try:
            owner = db.get(Owner, owner_id)
            if not db.scalar(select(Machine.id).where(Machine.owner_id == owner.id).limit(1)):
                continue
            for period, start, end, late in due_periods(owner, now, s):
                if db.scalar(select(Report.id).where(Report.owner_id == owner.id, Report.period == period,
                                                     Report.start_date == start)):
                    continue
                report = build_report(db, owner, period, end, s)
                if late:
                    report["late"] = True
                msg, channels = deliver_report(db, owner, report, email)
                db.flush()
                db.add(Report(owner_id=owner.id, period=period, start_date=start, end_date=end, data=report,
                              message_id=msg.id))
                audit(db, actor="system", action="report_sent", entity="owner", entity_id=owner.id,
                      details={"period": period, "start": start.isoformat(), "channels": channels, "late": late})
                db.commit()
                made += 1
        except IntegrityError:  # another worker made it first
            db.rollback()
        except Exception:
            log.exception("report failed for owner %s", owner_id)
            db.rollback()
    if email:
        try:
            retry_emails(db, email, now)
        except Exception:
            log.exception("email retry failed")
            db.rollback()
    return made


async def email_loop(interval_s: float) -> None:
    """Sends queued owner emails (alerts, plans, bookings) within seconds, like Telegram. Reports' own emails go
    through the same queue. Started when RESEND_API_KEY is set."""
    from app.db import SessionLocal

    email = default_email_client()
    while email:
        try:
            def _run() -> int:
                with SessionLocal() as db:
                    return retry_emails(db, email)
            n = await asyncio.to_thread(_run)
            if n:
                log.info("sent %s owner email(s)", n)
        except Exception:
            log.exception("email loop failed")
        await asyncio.sleep(interval_s)


async def report_loop(interval_s: float) -> None:
    """Background loop started by the app (see app.main lifespan)."""
    from app.db import SessionLocal

    email = default_email_client()
    while True:
        try:
            def _run() -> int:
                with SessionLocal() as db:
                    return run_reports(db, email=email)
            n = await asyncio.to_thread(_run)
            if n:
                log.info("made %s owner report(s)", n)
        except Exception:
            log.exception("report loop failed")
        await asyncio.sleep(interval_s)
