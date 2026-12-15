"""All database tables (doc 07 §2).

Location is stored as lat/lng floats instead of PostGIS GEOGRAPHY to keep the
prototype free of the PostGIS extension.
"""
import uuid
from datetime import date, datetime

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import ARRAY, JSONB, UUID
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

from app.locales import LANGUAGES  # noqa: E402  (one JSON file per language)
MACHINE_STATES = ("setup", "baseline", "monitoring", "alert", "maintenance")
EVENT_STATUSES = ("open", "diagnosed", "planned", "resolved", "false_alarm")
PLAN_STATES = ("draft", "pending", "approved", "rejected", "expired", "executed", "cancelled")
SLOT_STATUSES = ("free", "held", "booked")
# declined: the mechanic said no before inspecting; no_show: the visit time passed and they did not come;
# cancelled: the owner cancelled the visit before it happened
JOB_STATUSES = ("scheduled", "done", "no_show", "declined", "cancelled")
PART_STATUSES = ("on_hold", "ordered", "cancelled")  # the plan's part: held until the mechanic confirms the fault
AUDIT_ACTORS = ("system", "agent", "owner", "mechanic", "operator", "device")
MESSAGE_RECIPIENTS = ("owner", "dealer", "mechanic")
RAW_WINDOW_KINDS = ("baseline", "alert")
REPORT_FREQUENCIES = ("off", "daily", "weekly", "monthly")
REPORT_PERIODS = ("daily", "weekly", "monthly")
DELIVERY_CHANNELS = ("telegram", "email")
DEVICE_ROLES = ("main", "member", "mechanic")  # main: the Setup phone; member: watches and runs the sensor;
# mechanic: a signed-in mechanic (no owner)
MECHANIC_STATUSES = ("active", "suspended", "removed")
RATING_TAGS = ("on_time", "fair_price", "explained_well", "clean_work", "late", "overcharged")


def _in(column: str, values: tuple[str, ...]) -> str:
    return f"{column} IN ({', '.join(repr(v) for v in values)})"


def _uuid_pk() -> Mapped[uuid.UUID]:
    return mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)


def _created_at() -> Mapped[datetime]:
    return mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class Base(DeclarativeBase):
    pass


class Owner(Base):
    __tablename__ = "owners"
    __table_args__ = (CheckConstraint(_in("language", LANGUAGES), name="language_valid"),
                      CheckConstraint(_in("report_frequency", REPORT_FREQUENCIES), name="report_frequency_valid"))

    id: Mapped[uuid.UUID] = _uuid_pk()
    name: Mapped[str] = mapped_column(String(120))
    phone: Mapped[str] = mapped_column(String(20), unique=True)
    language: Mapped[str] = mapped_column(String(2))
    spending_limit_inr: Mapped[int] = mapped_column(Integer, default=2000)
    idle_windows: Mapped[list] = mapped_column(JSONB, default=list)
    lat: Mapped[float | None] = mapped_column(Float)
    lng: Mapped[float | None] = mapped_column(Float)
    email: Mapped[str | None] = mapped_column(String(254))
    telegram_chat_id: Mapped[int | None] = mapped_column(BigInteger, unique=True)
    report_frequency: Mapped[str] = mapped_column(String(8), default="weekly", server_default="weekly")
    created_at: Mapped[datetime] = _created_at()


class Device(Base):
    """A phone or browser acting for one owner, or a mechanic's login (role 'mechanic', mechanic_id set).
    Only the SHA-256 of its token is stored (doc 07)."""
    __tablename__ = "devices"
    __table_args__ = (CheckConstraint(_in("role", DEVICE_ROLES), name="role_valid"),
                      CheckConstraint("(owner_id IS NULL) <> (mechanic_id IS NULL) "
                                      "AND (mechanic_id IS NULL) = (role <> 'mechanic')", name="one_holder"))

    id: Mapped[uuid.UUID] = _uuid_pk()
    owner_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("owners.id"), index=True)
    mechanic_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("mechanics.id"), index=True)
    name: Mapped[str] = mapped_column(String(60))
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    role: Mapped[str] = mapped_column(String(10), default="main", server_default="main")
    created_at: Mapped[datetime] = _created_at()
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Machine(Base):
    __tablename__ = "machines"
    __table_args__ = (CheckConstraint(_in("state", MACHINE_STATES), name="state_valid"),)

    id: Mapped[uuid.UUID] = _uuid_pk()
    owner_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("owners.id"), index=True)
    name: Mapped[str] = mapped_column(String(120))
    machine_type: Mapped[str] = mapped_column(String(60))
    motor_rpm: Mapped[int | None] = mapped_column(Integer)
    bearing_model: Mapped[str | None] = mapped_column(String(40))
    # Sensor MAC, or a replay source ID while running on datasets
    sensor_id: Mapped[str | None] = mapped_column(String(64), unique=True)
    # 16-byte key (32 hex) that locks the sensor box's Bluetooth to this owner's phones. Never in MachineOut or audit.
    sensor_key: Mapped[str | None] = mapped_column(String(32))
    state: Mapped[str] = mapped_column(String(20), default="setup")
    anomaly_threshold: Mapped[float | None] = mapped_column(Float)
    # threshold set by the last baseline; false alarms raise anomaly_threshold from this (max +30 %)
    threshold_base: Mapped[float | None] = mapped_column(Float)
    model_version: Mapped[str | None] = mapped_column(String(60))
    baseline_started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    baseline_done_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # the phone's learned normal (opaque JSON, <= 64 KB), kept here so any of the owner's phones has it
    baseline_model: Mapped[dict | None] = mapped_column(JSONB)
    removed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))  # soft remove; data is kept
    created_at: Mapped[datetime] = _created_at()


class Telemetry(Base):
    __tablename__ = "telemetry"
    __table_args__ = (Index("ix_telemetry_machine_ts", "machine_id", "ts"),)

    row_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True)
    machine_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("machines.id"))
    device_id: Mapped[str] = mapped_column(String(64))
    ts: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    features: Mapped[dict] = mapped_column(JSONB)
    anomaly_score: Mapped[float | None] = mapped_column(Float)
    health_index: Mapped[float | None] = mapped_column(Float)
    rpm_estimate: Mapped[float | None] = mapped_column(Float)
    model_version: Mapped[str | None] = mapped_column(String(60))
    temperature_c: Mapped[float | None] = mapped_column(Float)  # motor body (DS18B20 on the sensor box), if fitted
    received_at: Mapped[datetime] = _created_at()


class RunLogRecord(Base):
    """One minute logged by the sensor itself (motor running or not). Uploaded when the phone reconnects."""
    __tablename__ = "run_log"
    __table_args__ = (
        UniqueConstraint("machine_id", "sensor_id", "seq", name="uq_run_log_seq"),
        Index("ix_run_log_machine_ts", "machine_id", "ts"),
    )

    id: Mapped[uuid.UUID] = _uuid_pk()
    machine_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("machines.id"))
    sensor_id: Mapped[str] = mapped_column(String(64))
    seq: Mapped[int] = mapped_column(BigInteger)
    boot: Mapped[int] = mapped_column(Integer)
    uptime_s: Mapped[int] = mapped_column(BigInteger)
    ts: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))  # null = sensor had no clock yet
    rms_mg: Mapped[int] = mapped_column(Integer)
    peak_mg: Mapped[int] = mapped_column(Integer)
    running: Mapped[bool] = mapped_column(Boolean)
    boot_start: Mapped[bool] = mapped_column(Boolean)
    received_at: Mapped[datetime] = _created_at()


class AnomalyEvent(Base):
    __tablename__ = "anomaly_events"
    __table_args__ = (CheckConstraint(_in("status", EVENT_STATUSES), name="status_valid"),
                      Index("uq_events_one_open_per_machine", "machine_id", unique=True,
                            postgresql_where=text("status IN ('open', 'diagnosed', 'planned')")))

    id: Mapped[uuid.UUID] = _uuid_pk()
    machine_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("machines.id"), index=True)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    peak_score: Mapped[float | None] = mapped_column(Float)
    status: Mapped[str] = mapped_column(String(20), default="open")
    source: Mapped[str] = mapped_column(String(10))  # phone | server
    created_at: Mapped[datetime] = _created_at()


class Diagnosis(Base):
    __tablename__ = "diagnoses"

    id: Mapped[uuid.UUID] = _uuid_pk()
    event_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("anomaly_events.id"), index=True)
    faults: Mapped[list] = mapped_column(JSONB)
    rul_days_low: Mapped[float | None] = mapped_column(Float)
    rul_days_high: Mapped[float | None] = mapped_column(Float)
    rul_status: Mapped[str] = mapped_column(String(30))
    model_versions: Mapped[dict] = mapped_column(JSONB, default=dict)
    created_at: Mapped[datetime] = _created_at()


class Dealer(Base):
    __tablename__ = "dealers"

    id: Mapped[uuid.UUID] = _uuid_pk()
    name: Mapped[str] = mapped_column(String(120))
    # Sandbox: how this simulated dealer writes replies (see app/sim)
    reply_style: Mapped[str] = mapped_column(String(20), default="kn_en")
    phone: Mapped[str] = mapped_column(String(20))
    lat: Mapped[float | None] = mapped_column(Float)
    lng: Mapped[float | None] = mapped_column(Float)
    sandbox: Mapped[bool] = mapped_column(Boolean, default=True)


class Part(Base):
    __tablename__ = "parts_catalog"

    id: Mapped[uuid.UUID] = _uuid_pk()
    dealer_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("dealers.id"), index=True)
    part_code: Mapped[str] = mapped_column(String(40), index=True)
    description: Mapped[str] = mapped_column(Text)
    price_inr: Mapped[int] = mapped_column(Integer)
    in_stock: Mapped[bool] = mapped_column(Boolean, default=True)
    lead_time_days: Mapped[int] = mapped_column(Integer, default=0)


class Mechanic(Base):
    """Sandbox mechanics (seeded, no login) or self-registered ones (email + password)."""
    __tablename__ = "mechanics"
    __table_args__ = (CheckConstraint(_in("status", MECHANIC_STATUSES), name="status_valid"),)

    id: Mapped[uuid.UUID] = _uuid_pk()
    name: Mapped[str] = mapped_column(String(120))
    phone: Mapped[str] = mapped_column(String(20))  # contact only, never a login
    skills: Mapped[list[str]] = mapped_column(ARRAY(String(40)), default=list)
    rate_inr: Mapped[int] = mapped_column(Integer)
    lat: Mapped[float | None] = mapped_column(Float)
    lng: Mapped[float | None] = mapped_column(Float)
    sandbox: Mapped[bool] = mapped_column(Boolean, default=True)
    email: Mapped[str | None] = mapped_column(String(254), unique=True)  # lowercase; the login name
    password_hash: Mapped[str | None] = mapped_column(String(200))  # None only for sandbox mechanics (no login)
    area: Mapped[str | None] = mapped_column(String(120))
    radius_km: Mapped[int] = mapped_column(Integer, default=10, server_default="10")
    hours: Mapped[dict | None] = mapped_column(JSONB)  # {"days": [0..6, 0 = Monday], "start": "HH:MM", "end": "HH:MM"} IST
    available: Mapped[bool] = mapped_column(Boolean, default=True, server_default=text("true"))
    status: Mapped[str] = mapped_column(String(10), default="active", server_default="active")
    failed_logins: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    locked_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = _created_at()


class MechanicResetCode(Base):
    """6-digit password reset code (15 min, one use, 5 tries). Only its SHA-256 is stored."""
    __tablename__ = "mechanic_reset_codes"

    id: Mapped[uuid.UUID] = _uuid_pk()
    mechanic_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("mechanics.id"), index=True)
    code_hash: Mapped[str] = mapped_column(String(64))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    tries: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    created_at: Mapped[datetime] = _created_at()


class MechanicRating(Base):
    """The owner's stars for a finished job (one per job)."""
    __tablename__ = "mechanic_ratings"
    __table_args__ = (
        CheckConstraint("stars BETWEEN 1 AND 5", name="stars_valid"),
        CheckConstraint("tags <@ ARRAY[" + ", ".join(f"'{t}'" for t in RATING_TAGS) + "]::varchar[]", name="tags_valid"),
        CheckConstraint("note IS NULL OR length(note) <= 500", name="note_valid"),
    )

    id: Mapped[uuid.UUID] = _uuid_pk()
    job_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("jobs.id"), unique=True)
    mechanic_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("mechanics.id"), index=True)
    owner_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("owners.id"))
    stars: Mapped[int] = mapped_column(Integer)
    tags: Mapped[list[str]] = mapped_column(ARRAY(String(20)), default=list)
    note: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = _created_at()


class MechanicSlot(Base):
    __tablename__ = "mechanic_slots"
    __table_args__ = (
        CheckConstraint(_in("status", SLOT_STATUSES), name="status_valid"),
        CheckConstraint("end_at > start_at", name="end_after_start"),
    )

    id: Mapped[uuid.UUID] = _uuid_pk()
    mechanic_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("mechanics.id"), index=True)
    start_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    end_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    status: Mapped[str] = mapped_column(String(10), default="free")
    # While a plan waits for the owner, its slot is held for that anomaly event
    held_for_event_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("anomaly_events.id"))
    held_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


QUOTE_STATUSES = ("received", "unavailable")


class Quote(Base):
    """A dealer's answer to a quote request. The price stored here is the source of truth;
    the agent only refers to quotes by id and can't change the price."""

    __tablename__ = "quotes"
    __table_args__ = (CheckConstraint(_in("status", QUOTE_STATUSES), name="status_valid"),)

    id: Mapped[uuid.UUID] = _uuid_pk()
    event_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("anomaly_events.id"), index=True)
    dealer_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("dealers.id"))
    part_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("parts_catalog.id"))
    part_code: Mapped[str] = mapped_column(String(40))
    qty: Mapped[int] = mapped_column(Integer)
    unit_price_inr: Mapped[int | None] = mapped_column(Integer)
    lead_time_days: Mapped[int | None] = mapped_column(Integer)
    status: Mapped[str] = mapped_column(String(12))
    dealer_reply: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = _created_at()


class Plan(Base):
    __tablename__ = "plans"
    __table_args__ = (CheckConstraint(_in("state", PLAN_STATES), name="state_valid"),
                      Index("uq_plans_one_live_per_event", "event_id", unique=True,
                            postgresql_where=text("state IN ('draft', 'pending', 'approved')")))

    id: Mapped[uuid.UUID] = _uuid_pk()
    event_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("anomaly_events.id"), index=True)
    owner_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("owners.id"), index=True)
    plan: Mapped[dict] = mapped_column(JSONB)
    total_cost_inr: Mapped[int] = mapped_column(Integer)
    state: Mapped[str] = mapped_column(String(12), default="draft")
    voice_script: Mapped[dict | None] = mapped_column(JSONB)
    voice_audio_path: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = _created_at()
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    decided_via: Mapped[str | None] = mapped_column(String(10))
    reminded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Job(Base):
    __tablename__ = "jobs"
    __table_args__ = (Index("uq_jobs_plan", "plan_id", unique=True),
                      CheckConstraint(_in("status", JOB_STATUSES), name="status_valid"),
                      CheckConstraint(_in("part_status", PART_STATUSES), name="part_status_valid"))

    id: Mapped[uuid.UUID] = _uuid_pk()
    plan_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("plans.id"))
    mechanic_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("mechanics.id"))
    slot_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("mechanic_slots.id"))
    status: Mapped[str] = mapped_column(String(10), default="scheduled")
    job_card: Mapped[dict | None] = mapped_column(JSONB)
    accepted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))  # the mechanic confirmed the job
    reply_by: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))  # no accept/decline by then = declined
    answered_by: Mapped[str | None] = mapped_column(String(10))  # mechanic | support (demo page) | no_reply
    # None: the plan has no part. on_hold until the mechanic checks the machine; then ordered or cancelled.
    part_status: Mapped[str | None] = mapped_column(String(10))
    checked_fault: Mapped[str | None] = mapped_column(String(40))  # what the mechanic found on inspection


class FeedbackLabel(Base):
    __tablename__ = "feedback_labels"

    id: Mapped[uuid.UUID] = _uuid_pk()
    machine_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("machines.id"), index=True)
    event_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("anomaly_events.id"))
    label: Mapped[str] = mapped_column(String(40))  # fault name | false_alarm
    source: Mapped[str] = mapped_column(String(20))
    created_at: Mapped[datetime] = _created_at()


class MaintenanceRecord(Base):
    """A repair or service: by the owner (with or without an alert) or by a mechanic's job card."""

    __tablename__ = "maintenance_records"
    __table_args__ = (
        CheckConstraint(_in("done_by", ("owner", "mechanic")), name="done_by_valid"),
        CheckConstraint("cost_inr IS NULL OR cost_inr >= 0", name="cost_valid"),
    )

    id: Mapped[uuid.UUID] = _uuid_pk()
    machine_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("machines.id"), index=True)
    event_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("anomaly_events.id"))
    done_by: Mapped[str] = mapped_column(String(10))
    problem: Mapped[str] = mapped_column(String(40))  # ActualFault value
    description: Mapped[str] = mapped_column(Text, default="")
    parts: Mapped[list] = mapped_column(JSONB, default=list)
    cost_inr: Mapped[int | None] = mapped_column(Integer)
    done_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = _created_at()


class TelegramLink(Base):
    """One-time code the owner opens in Telegram (t.me/<bot>?start=<code>) to connect their chat."""
    __tablename__ = "telegram_links"

    code: Mapped[str] = mapped_column(String(32), primary_key=True)
    owner_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("owners.id"), index=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class PairingCode(Base):
    """One-time code a signed-in phone shows so another phone of the same owner can join (10 minutes).
    Only the code's SHA-256 is stored."""
    __tablename__ = "pairing_codes"

    code_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    owner_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("owners.id"), index=True)
    role: Mapped[str] = mapped_column(String(10), default="member", server_default="member")  # main: support replaces a lost main phone
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class MessageDelivery(Base):
    """A copy of an owner message on Telegram or email (WhatsApp/SMS keep using Message.sent_at)."""
    __tablename__ = "message_deliveries"
    __table_args__ = (UniqueConstraint("message_id", "channel", name="uq_delivery_message_channel"),
                      CheckConstraint(_in("channel", DELIVERY_CHANNELS), name="channel_valid"))

    id: Mapped[uuid.UUID] = _uuid_pk()
    message_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("messages.id"), index=True)
    channel: Mapped[str] = mapped_column(String(10))
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    external_id: Mapped[str | None] = mapped_column(String(64))
    attempts: Mapped[int] = mapped_column(Integer, default=0, server_default="0")
    error: Mapped[str | None] = mapped_column(Text)
    last_attempt_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    payload: Mapped[dict | None] = mapped_column(JSONB)  # email: {to, subject, html, text}, to resend it


class Report(Base):
    """A finished daily/weekly/monthly report. The unique key makes the scheduler idempotent."""
    __tablename__ = "reports"
    __table_args__ = (UniqueConstraint("owner_id", "period", "start_date", name="uq_report_owner_period_start"),
                      CheckConstraint(_in("period", REPORT_PERIODS), name="period_valid"))

    id: Mapped[uuid.UUID] = _uuid_pk()
    owner_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("owners.id"), index=True)
    period: Mapped[str] = mapped_column(String(8))
    start_date: Mapped[date] = mapped_column(Date)
    end_date: Mapped[date] = mapped_column(Date)
    data: Mapped[dict] = mapped_column(JSONB)
    message_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("messages.id"))
    created_at: Mapped[datetime] = _created_at()


class AuditLog(Base):
    """Append-only. A database trigger (see migration) blocks UPDATE and DELETE."""

    __tablename__ = "audit_log"
    __table_args__ = (
        CheckConstraint(_in("actor", AUDIT_ACTORS), name="actor_valid"),
        Index("ix_audit_entity", "entity", "entity_id"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    ts: Mapped[datetime] = _created_at()
    actor: Mapped[str] = mapped_column(String(10))
    action: Mapped[str] = mapped_column(String(60))
    entity: Mapped[str] = mapped_column(String(30))
    entity_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    details: Mapped[dict] = mapped_column(JSONB, default=dict)


class Message(Base):
    """Outgoing messages: to the owner (in their language) and, in the sandbox, to dealers and mechanics.
    Delivery channels (app push, WhatsApp, voice note) read from here."""

    __tablename__ = "messages"
    __table_args__ = (
        CheckConstraint(_in("to_kind", MESSAGE_RECIPIENTS), name="to_kind_valid"),
        Index("ix_messages_recipient", "to_kind", "to_id", "created_at"),
    )

    id: Mapped[uuid.UUID] = _uuid_pk()
    to_kind: Mapped[str] = mapped_column(String(10))
    to_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True))
    plan_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("plans.id"))
    event_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("anomaly_events.id"))
    kind: Mapped[str] = mapped_column(String(30))
    lang: Mapped[str] = mapped_column(String(2))
    text: Mapped[str] = mapped_column(Text)
    channel: Mapped[str] = mapped_column(String(10), default="app")
    created_at: Mapped[datetime] = _created_at()
    read_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Copy on the owner's phone (WhatsApp/SMS): when it went out, the provider's id, tries so far
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    external_id: Mapped[str | None] = mapped_column(String(64))
    send_attempts: Mapped[int] = mapped_column(Integer, default=0, server_default="0")


class RawWindow(Base):
    """A few raw vibration windows from the device (radial axis, g, float32): some from the baseline
    and the last ones before an alert. Diagnosis needs them; telemetry rows only carry features."""

    __tablename__ = "raw_windows"
    __table_args__ = (
        CheckConstraint(_in("kind", RAW_WINDOW_KINDS), name="kind_valid"),
        Index("ix_raw_windows_machine_kind_ts", "machine_id", "kind", "ts"),
    )

    id: Mapped[uuid.UUID] = _uuid_pk()
    machine_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("machines.id"))
    kind: Mapped[str] = mapped_column(String(10))
    ts: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    fs: Mapped[int] = mapped_column(Integer)
    rpm: Mapped[float | None] = mapped_column(Float)
    samples: Mapped[bytes] = mapped_column(LargeBinary)  # float32 little-endian
    created_at: Mapped[datetime] = _created_at()
