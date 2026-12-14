"""Owner reports, report settings and the Telegram link (device tokens reach their own owner only: app/security.py)."""
import uuid
from datetime import UTC, datetime
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.analytics.runlog import IST
from app.api.owners import _owner
from app.audit import audit
from app.config import get_settings
from app.db import get_db
from app.models import AuditLog, MessageDelivery, Owner
from app.reports import EmailClient, build_report, default_email_client, deliver_report, period_range, render_text
from app.schemas import ReportSettingsIn, ReportSettingsOut, TelegramLinkOut
from app.telegram import TelegramClient, bot_username, default_client, new_link, telegram_enabled

router = APIRouter(prefix="/owners", tags=["reports"])
Period = Literal["daily", "weekly", "monthly"]
SEND_NOW_PER_DAY = 5


def email_client() -> EmailClient | None:
    return default_email_client()  # tests override


def telegram_client() -> TelegramClient | None:
    return default_client()  # tests override


def _settings_out(owner: Owner, tg: TelegramClient | None) -> ReportSettingsOut:
    s = get_settings()
    return ReportSettingsOut(
        email=owner.email, report_frequency=owner.report_frequency, telegram_linked=owner.telegram_chat_id is not None,
        telegram_bot=bot_username(s, tg) if telegram_enabled(s) else None,
        email_enabled=bool(s.resend_api_key), telegram_enabled=telegram_enabled(s))


@router.get("/{owner_id}/report")
def get_report(owner_id: uuid.UUID, period: Period = "weekly", current: bool = False,
               db: Session = Depends(get_db)) -> dict:
    """The numbers for the last finished period (or the running one with current=true), plus the owner's text. Not stored."""
    owner = _owner(db, owner_id)
    _, end = period_range(period, datetime.now(IST).date(), current=current, weekday=get_settings().report_weekday)
    report = build_report(db, owner, period, end)
    return {**report, "text": render_text(report, owner.language)}


@router.post("/{owner_id}/report/send")
def send_report_now(owner_id: uuid.UUID, period: Period = "weekly", db: Session = Depends(get_db),
                    email: EmailClient | None = Depends(email_client)) -> dict:
    """"Send now": the running period so far, to the app, Telegram and email. Max 5 a day. Never stored as a finished report."""
    owner = _owner(db, owner_id)
    today = datetime.now(IST).date()
    since = datetime.combine(today, datetime.min.time(), tzinfo=IST).astimezone(UTC)
    n = db.scalar(select(func.count()).select_from(AuditLog).where(
        AuditLog.action == "report_send_now", AuditLog.entity_id == owner.id, AuditLog.ts >= since))
    if n >= SEND_NOW_PER_DAY:
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, f"At most {SEND_NOW_PER_DAY} reports a day")
    _, end = period_range(period, today, current=True, weekday=get_settings().report_weekday)
    report = build_report(db, owner, period, end)
    msg, channels = deliver_report(db, owner, report, email)
    # Say why a channel the owner may expect was skipped, instead of a bare "Sent: app".
    skipped: dict[str, str] = {}
    if "email" not in channels:
        if not owner.email:
            skipped["email"] = "no email address saved"
        elif email is None:
            skipped["email"] = "email isn't set up on the server (RESEND_API_KEY)"
        else:
            err = db.scalar(select(MessageDelivery.error).where(MessageDelivery.message_id == msg.id,
                                                                MessageDelivery.channel == "email"))
            skipped["email"] = f"the email service refused it ({(err or 'unknown error')[:120]}); it will be retried"
    if "telegram" not in channels:
        skipped["telegram"] = ("not connected" if not owner.telegram_chat_id
                               else "Telegram isn't set up on the server (TELEGRAM_BOT_TOKEN)")
    audit(db, actor="owner", action="report_send_now", entity="owner", entity_id=owner.id,
          details={"period": period, "channels": channels, "skipped": skipped})
    db.commit()
    return {"report": report, "message_id": str(msg.id), "channels": channels, "skipped": skipped}


@router.get("/{owner_id}/report-settings", response_model=ReportSettingsOut)
def get_report_settings(owner_id: uuid.UUID, db: Session = Depends(get_db),
                        tg: TelegramClient | None = Depends(telegram_client)) -> ReportSettingsOut:
    return _settings_out(_owner(db, owner_id), tg)


@router.patch("/{owner_id}/report-settings", response_model=ReportSettingsOut)
def patch_report_settings(owner_id: uuid.UUID, body: ReportSettingsIn, db: Session = Depends(get_db),
                          tg: TelegramClient | None = Depends(telegram_client)) -> ReportSettingsOut:
    owner = _owner(db, owner_id)
    if "email" in body.model_fields_set:
        owner.email = body.email
    if body.report_frequency is not None:
        owner.report_frequency = body.report_frequency
    audit(db, actor="owner", action="report_settings_changed", entity="owner", entity_id=owner.id,
          details={"email_set": owner.email is not None, "report_frequency": owner.report_frequency})
    db.commit()
    return _settings_out(owner, tg)


@router.post("/{owner_id}/telegram/link", response_model=TelegramLinkOut)
def telegram_link(owner_id: uuid.UUID, db: Session = Depends(get_db),
                  tg: TelegramClient | None = Depends(telegram_client)) -> TelegramLinkOut:
    """A one-time link (15 min; a new one cancels older unused ones) the owner opens in Telegram to connect their chat."""
    owner = _owner(db, owner_id)
    bot = bot_username(get_settings(), tg) if telegram_enabled() else None
    if not bot:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "Telegram is not configured")
    link = new_link(db, owner)
    db.commit()
    return TelegramLinkOut(code=link.code, url=f"https://t.me/{bot}?start={link.code}", expires_at=link.expires_at)


@router.delete("/{owner_id}/telegram", response_model=ReportSettingsOut)
def telegram_unlink(owner_id: uuid.UUID, db: Session = Depends(get_db),
                    tg: TelegramClient | None = Depends(telegram_client)) -> ReportSettingsOut:
    owner = _owner(db, owner_id)
    if owner.telegram_chat_id is not None:
        owner.telegram_chat_id = None
        audit(db, actor="owner", action="telegram_unlinked", entity="owner", entity_id=owner.id, details={})
        db.commit()
    return _settings_out(owner, tg)
