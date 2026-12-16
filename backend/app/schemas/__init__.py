"""Request/response schemas (contract C2, doc 07 §1)."""
import json
import re
import uuid
from datetime import datetime
from typing import Annotated, Literal

from app.locales import LANGUAGES
from pydantic import (AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints, field_serializer, field_validator,
                      model_validator)

Language = Literal[LANGUAGES]  # app/locales/*.json
HHMM = Annotated[str, Field(pattern=r"^([01]\d|2[0-3]):[0-5]\d$")]


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


# ---------- Owners ----------

class IdleWindow(StrictModel):
    dow: int = Field(ge=0, le=6, description="0 = Monday … 6 = Sunday")
    start: HHMM
    end: HHMM

    @model_validator(mode="after")
    def _start_before_end(self) -> "IdleWindow":
        if self.start >= self.end:
            raise ValueError("start must be before end")
        return self


class OwnerCreate(StrictModel):
    name: str = Field(min_length=1, max_length=120)
    phone: str = Field(pattern=r"^\+?[0-9]{10,13}$")
    language: Language
    spending_limit_inr: int = Field(default=2000, ge=0, le=500_000)
    idle_windows: list[IdleWindow] = Field(default_factory=list, max_length=21)
    lat: float | None = Field(default=None, ge=-90, le=90)
    lng: float | None = Field(default=None, ge=-180, le=180)


class OwnerOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    phone: str
    language: Language
    spending_limit_inr: int
    idle_windows: list[IdleWindow]
    lat: float | None
    lng: float | None
    created_at: datetime

    @field_serializer("phone")
    def _mask_phone(self, phone: str) -> str:
        # The token is shared, so the full number must not be readable back: it is what approves plans.
        return "•" * max(len(phone) - 4, 0) + phone[-4:]


# ---------- Machines ----------

class MachineCreate(StrictModel):
    owner_id: uuid.UUID
    name: str = Field(min_length=1, max_length=120)
    machine_type: str = Field(default="flour_mill_motor", max_length=60)
    motor_rpm: int | None = Field(default=None, gt=0, le=20_000)
    bearing_model: str | None = Field(default=None, max_length=40)
    sensor_id: str | None = Field(default=None, max_length=64)


class DeviceCreate(BaseModel):
    name: str = Field(min_length=1, max_length=60)


class DeviceOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    owner_id: uuid.UUID
    name: str
    role: Literal["main", "member"] = "main"
    created_at: datetime
    revoked_at: datetime | None


class DeviceTokenOut(DeviceOut):
    token: str  # shown once; only its hash is stored


class DeviceListItem(DeviceOut):
    current: bool = False  # the phone asking


class OwnerUpdate(StrictModel):
    """What the owner may change from a phone. The phone number is the identity that approves repairs:
    changing it is admin-only (support checks the owner first)."""
    name: str | None = Field(default=None, min_length=1, max_length=120)
    language: Language | None = None
    spending_limit_inr: int | None = Field(default=None, ge=0, le=500_000)


class MachineUpdate(StrictModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    motor_rpm: int | None = Field(default=None, gt=0, le=20_000)
    bearing_model: str | None = Field(default=None, max_length=40)


class PairingCodeOut(BaseModel):
    code: str
    expires_at: datetime


class SignupIn(OwnerCreate):
    """Owner self sign-up (POST /signup, no token): the owner's details plus a name for this first phone."""
    device_name: str = Field(default="Web app", min_length=1, max_length=60)


class SignupOut(BaseModel):
    owner_id: uuid.UUID
    device_id: uuid.UUID
    role: Literal["main"] = "main"
    token: str


class PairIn(StrictModel):
    code: str = Field(min_length=6, max_length=16)
    phone: str = Field(pattern=r"^\+?[0-9]{10,13}$")  # the owner's registered number: a second check
    name: str = Field(min_length=1, max_length=60)


class PairOut(BaseModel):
    owner_id: uuid.UUID
    device_id: uuid.UUID
    role: Literal["main", "member"]
    token: str
    machine_ids: list[uuid.UUID]


class MachineOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    owner_id: uuid.UUID
    name: str
    machine_type: str
    motor_rpm: int | None
    bearing_model: str | None
    sensor_id: str | None
    state: str
    anomaly_threshold: float | None
    threshold_base: float | None = None  # from the last baseline; false alarms raise anomaly_threshold above it
    model_version: str | None
    baseline_started_at: datetime | None
    baseline_done_at: datetime | None
    removed_at: datetime | None = None
    created_at: datetime


class SensorKey(StrictModel):
    key: str = Field(pattern=r"^[0-9a-f]{32}$")  # 16 random bytes, lowercase hex


class BaselineComplete(StrictModel):
    anomaly_threshold: float = Field(gt=0)
    model_version: str = Field(min_length=1, max_length=60)
    baseline: dict | None = None  # the phone's learned normal, stored as-is (<= 64 KB)

    @field_validator("baseline")
    @classmethod
    def _small(cls, v: dict | None) -> dict | None:
        if v is not None and len(json.dumps(v)) > 65536:
            raise ValueError("baseline is larger than 64 KB")
        return v


# ---------- Telemetry ----------

class TelemetryRow(StrictModel):
    row_id: uuid.UUID
    ts: AwareDatetime
    features: dict[str, float] = Field(min_length=1, max_length=100)
    anomaly_score: float | None = Field(default=None, ge=0)
    health_index: float | None = Field(default=None, ge=0, le=100)
    rpm_estimate: float | None = Field(default=None, ge=0)
    model_version: str | None = Field(default=None, max_length=60)
    temperature_c: float | None = Field(default=None, ge=-40, le=150, description="Motor body temperature, °C")

    @field_validator("features")
    @classmethod
    def _feature_names(cls, v: dict[str, float]) -> dict[str, float]:
        for name in v:
            if not name or len(name) > 40:
                raise ValueError(f"invalid feature name: {name!r}")
        return v


class TelemetryBatch(StrictModel):
    device_id: str = Field(min_length=1, max_length=64)
    machine_id: uuid.UUID
    rows: list[TelemetryRow] = Field(min_length=1, max_length=1000)


class RejectedRow(BaseModel):
    row_id: uuid.UUID
    reason: str


class TelemetryBatchResult(BaseModel):
    accepted: int
    duplicates: int
    rejected: list[RejectedRow]


# ---------- Run log (sensor's own minute log) ----------

class RunLogRow(StrictModel):
    seq: int = Field(ge=0, le=2**40)
    boot: int = Field(ge=0, le=65535)
    uptime_s: int = Field(ge=0, le=2**40)
    ts: AwareDatetime | None = None
    rms_mg: int = Field(ge=0, le=65535)
    peak_mg: int = Field(ge=0, le=65535)
    running: bool
    boot_start: bool = False


class RunLogBatch(StrictModel):
    sensor_id: str = Field(min_length=1, max_length=64)
    records: list[RunLogRow] = Field(min_length=1, max_length=5000)


class RunLogResult(BaseModel):
    accepted: int
    duplicates: int


# ---------- Anomaly events ----------

class AnomalyEventIn(StrictModel):
    machine_id: uuid.UUID
    started_at: AwareDatetime
    peak_score: float | None = Field(default=None, ge=0)


class DiagnosisOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    faults: list[dict]
    rul_days_low: float | None
    rul_days_high: float | None
    rul_status: str
    model_versions: dict
    created_at: datetime


class PlanOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    event_id: uuid.UUID
    owner_id: uuid.UUID
    plan: dict
    total_cost_inr: int
    state: str
    voice_script: dict | None
    created_at: datetime
    expires_at: datetime | None
    decided_at: datetime | None
    decided_via: str | None = None
    reminded_at: datetime | None = None


class AnomalyEventOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    machine_id: uuid.UUID
    started_at: datetime
    peak_score: float | None
    status: str
    source: str
    created_at: datetime


# ---------- Feedback (M2-32, M2-33) ----------

ActualFault = Literal["bearing_outer", "bearing_inner", "bearing_ball", "imbalance", "misalignment", "looseness",
                      "no_fault_found", "other"]


class JobOut(BaseModel):
    id: uuid.UUID
    plan_id: uuid.UUID
    status: str
    mechanic: str
    start: datetime
    end: datetime
    job_card: dict | None = None
    accepted_at: datetime | None = None  # when the mechanic confirmed it (mechanic screen)
    reply_by: datetime | None = None  # the mechanic must accept or decline by then, else the job is cancelled
    answered_by: str | None = None  # who accepted/declined: mechanic | support (demo page) | no_reply
    part_status: str | None = None  # on_hold until the mechanic confirms the fault; then ordered or cancelled
    checked_fault: str | None = None  # what the mechanic found on inspection
    rating: "RatingView | None" = None  # the owner's stars, once given


class MechanicOut(BaseModel):
    id: uuid.UUID
    name: str
    phone: str          # sandbox mechanics only (fictional); the screen files job cards from this number
    skills: list[str]
    rate_inr: int
    sandbox: bool
    open_jobs: int
    email: str | None = None
    status: str = "active"
    available: bool = True
    rating_avg: float | None = None
    rating_count: int = 0
    jobs_done: int = 0
    created_at: datetime | None = None


# ---------- Mechanic accounts ----------

Skill = Literal["bearing", "alignment", "balancing", "motor", "electrical", "belt", "tightening", "general"]  # = tools.SKILLS
RatingTag = Literal["on_time", "fair_price", "explained_well", "clean_work", "late", "overcharged"]  # = models.RATING_TAGS
Email = Annotated[str, StringConstraints(strip_whitespace=True, to_lower=True, min_length=3, max_length=254,
                                         pattern=r"^[^@\s]+@[^@\s]+\.[^@\s]+$")]
Password = Annotated[str, Field(min_length=8, max_length=128)]


class MechanicHours(StrictModel):
    days: list[Annotated[int, Field(ge=0, le=6)]] = Field(min_length=1, max_length=7, description="0 = Monday … 6 = Sunday")
    start: HHMM  # IST
    end: HHMM

    @model_validator(mode="after")
    def _valid(self) -> "MechanicHours":
        if self.start >= self.end:
            raise ValueError("start must be before end")
        self.days = sorted(set(self.days))
        return self


class MechanicProfile(StrictModel):
    """Work details given at sign-up."""
    phone: str = Field(pattern=r"^\+?[0-9]{10,13}$")
    area: str = Field(min_length=1, max_length=120)
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)
    radius_km: int = Field(default=10, ge=1, le=200)
    skills: list[Skill] = Field(min_length=1, max_length=8)
    rate_inr: int = Field(ge=0, le=100_000)
    hours: MechanicHours


class MechanicRegisterIn(MechanicProfile):
    name: str = Field(min_length=1, max_length=120)
    email: Email
    password: Password


class MechanicLoginIn(StrictModel):
    email: Email
    password: str = Field(min_length=1, max_length=128)


class MechanicForgotIn(StrictModel):
    email: Email


class MechanicResetIn(StrictModel):
    email: Email
    code: str = Field(pattern=r"^\s*\d{6}\s*$")
    new_password: Password


class MechanicUpdate(StrictModel):
    available: bool | None = None
    rate_inr: int | None = Field(default=None, ge=0, le=100_000)
    skills: list[Skill] | None = Field(default=None, min_length=1, max_length=8)
    radius_km: int | None = Field(default=None, ge=1, le=200)
    email: Email | None = None
    area: str | None = Field(default=None, min_length=1, max_length=120)
    hours: MechanicHours | None = None
    lat: float | None = Field(default=None, ge=-90, le=90)
    lng: float | None = Field(default=None, ge=-180, le=180)


class MechanicMe(BaseModel):
    id: uuid.UUID
    name: str
    email: str | None
    phone: str
    area: str | None
    lat: float | None
    lng: float | None
    radius_km: int
    skills: list[str]
    rate_inr: int
    hours: dict | None
    available: bool
    status: str
    rating_avg: float | None
    rating_count: int
    jobs_done: int
    earned_inr_month: int  # visit rates of jobs finished this calendar month (IST); parts are paid to the dealer
    created_at: datetime


class MechanicAuthOut(BaseModel):
    token: str  # shown once; send as "Authorization: Bearer <token>"
    mechanic: MechanicMe


class SentOut(BaseModel):
    sent: bool = True


class ResetCodeOut(BaseModel):
    code: str
    expires_at: datetime


class DeclineIn(StrictModel):
    reason: str | None = Field(default=None, max_length=300)


class RatingIn(StrictModel):
    stars: int = Field(ge=1, le=5)
    tags: list[RatingTag] = Field(default=[], max_length=6)
    note: str | None = Field(default=None, max_length=500)


class RatingView(BaseModel):
    stars: int
    tags: list[str]
    note: str | None = None


class RatingOut(RatingView):
    job_id: uuid.UUID
    mechanic_id: uuid.UUID
    created_at: datetime


class MechanicMatchOut(BaseModel):
    mechanic_id: uuid.UUID
    name: str
    score: int  # 0-100 (app/matching.py)
    rating_avg: float | None
    rating_count: int
    distance_km: float | None
    slot_id: uuid.UUID
    slot_start: datetime
    rate_inr: int
    reasons: list[str]


class MechanicPart(BaseModel):
    part_code: str
    description: str | None = None
    qty: int
    dealer: str
    price_inr: int
    payment: str | None = None


class MechanicMachine(BaseModel):
    name: str
    motor_rpm: int | None = None
    bearing_model: str | None = None


class MechanicJobOut(JobOut):
    event_id: uuid.UUID
    machine: MechanicMachine
    owner_name: str
    owner_phone_last4: str
    owner_language: str
    fault_code: str | None = None
    evidence: str | None = None
    predicted_fault: str | None = None
    summary_en: str = ""
    rate_inr: int | None = None
    part: MechanicPart | None = None


class AnomalyEventDetail(AnomalyEventOut):
    diagnosis: DiagnosisOut | None = None
    plans: list[PlanOut] = []
    jobs: list[JobOut] = []


class JobCardIn(StrictModel):
    actual_fault: ActualFault = Field(description="What the mechanic actually found")
    parts_replaced: list[Annotated[str, Field(min_length=1, max_length=40)]] = Field(default=[], max_length=10)
    notes: str = Field(default="", max_length=1000)
    from_phone: str = Field(min_length=10, max_length=20,
                            description="The booked mechanic's or the owner's number (the form runs on the owner's phone)")


class InspectionIn(StrictModel):
    confirmed: bool = Field(description="The mechanic checked the machine and the predicted fault is real")
    actual_fault: ActualFault | None = Field(default=None, description="What it is instead, when not confirmed")


class JobCardOut(BaseModel):
    job: JobOut
    event_status: str
    machine_state: str  # "baseline": the phone must learn a new baseline now
    diagnosis_correct: bool | None


class FalseAlarmIn(StrictModel):
    from_phone: str = Field(min_length=10, max_length=20, description="Owner's registered number")
    note: str = Field(default="", max_length=300)


class FalseAlarmOut(BaseModel):
    event: AnomalyEventOut
    machine_state: str
    anomaly_threshold: float | None
    threshold_base: float | None
    threshold_raise_pct: float  # vs the baseline's threshold; the phone applies the same value
    cancelled_plan_id: uuid.UUID | None = None


class OwnerFixedIn(StrictModel):
    from_phone: str = Field(min_length=10, max_length=20, description="Owner's registered number")
    problem: ActualFault = Field(description="What the problem was")
    description: str = Field(default="", max_length=1000, description="What the owner did")
    parts: list[Annotated[str, Field(min_length=1, max_length=40)]] = Field(default=[], max_length=10)
    cost_inr: int | None = Field(default=None, ge=0, le=10_000_000)

    @model_validator(mode="after")
    def _other_needs_words(self):
        if self.problem == "other" and not self.description.strip():
            raise ValueError("Please say what the problem was")
        return self


class MaintenanceIn(OwnerFixedIn):
    done_at: AwareDatetime | None = Field(default=None, description="When it was done; not in the future")
    relearn: bool = Field(default=True, description="Learn the machine's normal vibration again")

    @field_validator("done_at")
    @classmethod
    def _not_future(cls, v):
        if v is not None and v > datetime.now(v.tzinfo):
            raise ValueError("done_at cannot be in the future")
        return v


class MaintenanceOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: uuid.UUID
    machine_id: uuid.UUID
    event_id: uuid.UUID | None
    done_by: Literal["owner", "mechanic"]
    problem: str
    description: str
    parts: list[str]
    cost_inr: int | None
    done_at: datetime
    created_at: datetime


class OwnerFixedOut(BaseModel):
    event: AnomalyEventOut
    machine_state: str  # "baseline": the phone must learn normal again
    record: MaintenanceOut
    cancelled_plan_id: uuid.UUID | None = None


class MechanicContactOut(BaseModel):
    """A mechanic the owner can call or book when no plan could be made (sandbox mechanics are fictional)."""
    id: uuid.UUID
    name: str
    phone: str
    skills: list[str]
    rate_inr: int
    distance_km: float | None


class PlannerResultOut(BaseModel):
    status: Literal["planned", "failed", "skipped"]
    plan_id: uuid.UUID | None = None
    provider: str | None = None
    reason: str | None = None
    tool_calls: int = 0


# ---------- Approval ----------

class DecisionIn(StrictModel):
    decision: Literal["approve", "reject"]
    channel: Literal["tap", "voice", "sms"]
    from_phone: str = Field(min_length=10, max_length=20, description="Number the reply came from")
    transcript: str | None = Field(default=None, max_length=2000, description="Voice reply transcript, if any")


class BookVisitIn(StrictModel):
    mechanic_id: uuid.UUID
    from_phone: str = Field(min_length=10, max_length=20, description="The owner's registered number")


class ReplanIn(StrictModel):
    from_phone: str = Field(min_length=10, max_length=20, description="The owner's registered number")


class DecisionOut(BaseModel):
    plan: PlanOut
    executed: bool | None = None  # None for a rejection
    reason: str | None = None
    job_id: uuid.UUID | None = None
    replanning: bool = False


class MessageOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    to_kind: str
    to_id: uuid.UUID
    plan_id: uuid.UUID | None
    event_id: uuid.UUID | None
    kind: str
    lang: str
    text: str
    channel: str
    created_at: datetime
    read_at: datetime | None


class SweepOut(BaseModel):
    reminded: int
    expired: int


# ---------- Dashboard reads ----------

class TelemetryPoint(BaseModel):
    ts: datetime
    anomaly_score: float | None
    health_index: float | None
    rpm_estimate: float | None
    features: dict[str, float | None] = {}


class TelemetrySeries(BaseModel):
    machine_id: uuid.UUID
    from_ts: datetime
    to_ts: datetime
    total_rows: int
    downsampled: bool  # True: each point is a time bucket (max score, min health, mean rpm/features)
    bucket_seconds: float | None = None
    points: list[TelemetryPoint]


class LastReading(BaseModel):
    ts: datetime
    anomaly_score: float | None
    health_index: float | None
    received_at: datetime


class HealthOut(BaseModel):
    machine_id: uuid.UUID
    state: str
    anomaly_threshold: float | None
    last_reading: LastReading | None
    minutes_since_last_reading: float | None
    readings_24h: int
    open_event: AnomalyEventOut | None
    pending_plan_id: uuid.UUID | None


class LatestDiagnosisOut(DiagnosisOut):
    event_id: uuid.UUID


class AuditOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    ts: datetime
    actor: str
    action: str
    entity: str
    entity_id: uuid.UUID | None
    details: dict


# ---------- Raw windows (for diagnosis) ----------

class RawWindowsIn(StrictModel):
    kind: Literal["baseline", "alert"]
    ts: AwareDatetime
    fs: int = Field(ge=1000, le=51200, description="Sampling rate, Hz")
    rpm: float | None = Field(default=None, ge=60, le=30000)
    windows: list[Annotated[list[float], Field(min_length=1024, max_length=65536)]] = Field(min_length=1, max_length=3)

    @field_validator("windows")
    @classmethod
    def _range(cls, v: list[list[float]]) -> list[list[float]]:
        for w in v:
            if max(abs(min(w)), abs(max(w))) > 16:
                raise ValueError("samples must be in g within ±16 g")
        return v


class RawWindowsOut(BaseModel):
    stored: int
    rediagnosed: bool = False  # an unclear alert now has a clear fault (and gets planned)


class SpokenOut(BaseModel):
    """What the app says back: text in the owner's language, plus cached audio if there is any."""
    lang: str
    text: str
    audio_url: str | None = None


class VoiceReplyOut(BaseModel):
    transcript: str
    intent: Literal["approve", "reject", "question", "unclear"]
    intent_source: str  # keywords | llm | empty
    action: Literal["approved", "rejected", "replanning", "reask", "use_buttons"]
    attempt: int
    question: str | None = None
    decision: DecisionOut | None = None  # for approve/reject
    say: SpokenOut


# ---------- Dashboard (M2-35) ----------

class FleetMachine(BaseModel):
    machine_id: uuid.UUID
    name: str
    owner_id: uuid.UUID
    owner_name: str
    owner_language: str
    state: str
    anomaly_threshold: float | None
    last_ts: datetime | None
    health_index: float | None
    anomaly_score: float | None
    open_event_id: uuid.UUID | None
    open_event_status: str | None
    top_fault: str | None
    top_confidence: float | None
    rul_days_low: float | None
    pending_plan_id: uuid.UUID | None


class StatsOut(BaseModel):
    machines: int
    monitoring: int
    open_alerts: int
    alerts_total: int
    false_alarms: int
    plans_pending: int
    repairs_booked: int
    repairs_done: int
    diagnosis_checked: int          # job cards that say whether the diagnosis was right
    diagnosis_correct: int
    alert_to_plan_median_s: float | None  # event opened → first plan waiting for the owner
    voice_decisions: int
    tap_decisions: int
    undelivered_messages: int = 0  # last 7 days: owner messages or report emails that ran out of tries


# ---------- Owner reports, Telegram, email ----------

class ReportSettingsIn(StrictModel):
    email: str | None = Field(default=None, max_length=254, description="null removes it")
    report_frequency: Literal["off", "daily", "weekly", "monthly"] | None = None

    @field_validator("email")
    @classmethod
    def _email(cls, v: str | None) -> str | None:
        v = (v or "").strip() or None
        if v and not re.fullmatch(r"[^@\s,;<>]+@[^@\s,;<>]+\.[^@\s,;<>]+", v):
            raise ValueError("not a valid email address")
        return v


class ReportSettingsOut(BaseModel):
    email: str | None
    report_frequency: str
    telegram_linked: bool
    telegram_bot: str | None
    email_enabled: bool
    telegram_enabled: bool


class TelegramLinkOut(BaseModel):
    code: str
    url: str
    expires_at: datetime


JobOut.model_rebuild()
MechanicJobOut.model_rebuild()
