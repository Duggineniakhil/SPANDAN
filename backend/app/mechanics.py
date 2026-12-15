"""Mechanics: accounts (self sign-up with email + password), their calendar, and the job screen.

The booked mechanic sees the job, accepts or declines it, checks the machine, then files the job card.
Sandbox mechanics (app/sim/seed.py) have no login; the demo screen uses the admin token for them.
Accepting changes nothing the owner approved (part, slot, price): it only records that the mechanic confirmed.
Declining cancels the booking (slot freed, part never ordered) and the alert waits for a new plan.
The job card itself is the existing feedback step (app/feedback.py).
"""
import hashlib
import logging
import secrets
import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, exists, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.approval.executor import order_part
from app.approval.messages import fault_text, fmt_when, notify_owner
from app.approval.state import reopen_event, transition
from app.audit import audit
from app.config import get_settings
from app.feedback import NO_KEY, FeedbackError, job_view
from app.models import (AnomalyEvent, Device, Diagnosis, Job, Machine, Mechanic, MechanicRating, MechanicResetCode,
                        MechanicSlot, Owner, Plan)
from app.security import hash_token, new_token
from app.sim.seed import IST

log = logging.getLogger(__name__)

WRONG_LOGIN = "Wrong email or password"
SUSPENDED = "Your account is suspended. Contact SPANDAN support."
MAX_FAILED_LOGINS = 5
LOCK_FOR = timedelta(minutes=15)
RESET_TTL = timedelta(minutes=15)
RESET_MAX_TRIES = 5
RESET_RESEND_GAP = timedelta(seconds=60)  # one new code a minute per account: no email flood
SCRYPT = {"n": 2 ** 14, "r": 8, "p": 1, "dklen": 32}
_DUMMY_HASH = "scrypt$" + "00" * 16 + "$" + "00" * 32  # unknown email: same work as a real check
VISIT = timedelta(hours=2)  # one slot = one visit
SLOT_DAYS = 14              # self-registered mechanics' calendar runs this far ahead
MIN_LEAD = timedelta(hours=1)


class LockedError(FeedbackError):
    def __init__(self, until: datetime):
        mins = max(1, -(-int((until - datetime.now(UTC)).total_seconds()) // 60))
        super().__init__(423, f"Too many wrong tries. Try again in {mins} minute(s).")
        self.retry_after_s = mins * 60


# ---------- passwords and tokens ----------

def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    return f"scrypt${salt.hex()}${hashlib.scrypt(password.encode(), salt=salt, **SCRYPT).hex()}"


def check_password(password: str, stored: str | None) -> bool:
    _, salt, digest = (stored or _DUMMY_HASH).split("$")
    ok = secrets.compare_digest(hashlib.scrypt(password.encode(), salt=bytes.fromhex(salt), **SCRYPT).hex(), digest)
    return ok and stored is not None


def _issue_token(db: Session, m: Mechanic) -> str:
    token, digest = new_token()
    db.add(Device(mechanic_id=m.id, owner_id=None, name="Mechanic app", token_hash=digest, role="mechanic"))
    return token


def _revoke_tokens(db: Session, m: Mechanic, now: datetime) -> int:
    rows = db.scalars(select(Device).where(Device.mechanic_id == m.id, Device.revoked_at.is_(None))).all()
    for d in rows:
        d.revoked_at = now
    return len(rows)


def _by_email(db: Session, email: str, lock: bool = False) -> Mechanic | None:
    stmt = select(Mechanic).where(Mechanic.email == email.strip().lower())
    return db.scalars(stmt.with_for_update() if lock else stmt).first()


# ---------- calendar ----------

def drop_free_slots(db: Session, m: Mechanic, now: datetime) -> None:
    """Future free slots go (held/booked ones and slots a job points at stay)."""
    db.execute(delete(MechanicSlot).where(
        MechanicSlot.mechanic_id == m.id, MechanicSlot.status == "free", MechanicSlot.start_at > now,
        ~exists().where(Job.slot_id == MechanicSlot.id)))


def fill_slots(db: Session, m: Mechanic, now: datetime) -> int:
    """2-hour visit slots from the mechanic's working hours for the next 14 days (IST); existing ones are kept.
    Nothing for a mechanic who is away, suspended or removed."""
    if m.status != "active" or not m.available or not m.hours:
        return 0
    have = set(db.scalars(select(MechanicSlot.start_at).where(MechanicSlot.mechanic_id == m.id,
                                                              MechanicSlot.start_at > now)))
    sh, sm = map(int, m.hours["start"].split(":"))
    eh, em = map(int, m.hours["end"].split(":"))
    today = now.astimezone(IST).replace(hour=0, minute=0, second=0, microsecond=0)
    added = 0
    for d in range(SLOT_DAYS):
        day = today + timedelta(days=d)
        if day.weekday() not in m.hours["days"]:
            continue
        t, stop = day + timedelta(hours=sh, minutes=sm), day + timedelta(hours=eh, minutes=em)
        while t + VISIT <= stop:
            if t > now and t not in have:
                db.add(MechanicSlot(id=uuid.uuid4(), mechanic_id=m.id, start_at=t, end_at=t + VISIT, status="free"))
                added += 1
            t += VISIT
    return added


def top_up_slots(db: Session, now: datetime | None = None) -> int:
    """Keep every working mechanic's calendar 14 days ahead (run by the approval sweep loop). Commits."""
    now = now or datetime.now(UTC)
    added = sum(fill_slots(db, m, now) for m in db.scalars(select(Mechanic).where(
        Mechanic.hours.is_not(None), Mechanic.status == "active", Mechanic.available.is_(True))))
    db.commit()
    return added


# ---------- profile and stats ----------

def mechanic_stats(db: Session, ids: list[uuid.UUID] | None = None) -> dict[uuid.UUID, dict]:
    """{mechanic_id: {rating_avg, rating_count, jobs_done, accepted, declined}} (ids None: everyone)."""
    out: dict[uuid.UUID, dict] = {}

    def row(mid):
        return out.setdefault(mid, {"rating_avg": None, "rating_count": 0, "jobs_done": 0, "accepted": 0, "declined": 0})

    r = select(MechanicRating.mechanic_id, func.avg(MechanicRating.stars), func.count()).group_by(MechanicRating.mechanic_id)
    j = select(Job.mechanic_id, func.count().filter(Job.status == "done"), func.count().filter(Job.accepted_at.is_not(None)),
               func.count().filter(Job.status == "declined")).group_by(Job.mechanic_id)
    if ids is not None:
        r, j = r.where(MechanicRating.mechanic_id.in_(ids)), j.where(Job.mechanic_id.in_(ids))
    for mid, avg, n in db.execute(r):
        row(mid).update(rating_avg=round(float(avg), 2), rating_count=n)
    for mid, done, accepted, declined in db.execute(j):
        row(mid).update(jobs_done=done, accepted=accepted, declined=declined)
    return out


def mechanic_me(db: Session, m: Mechanic, now: datetime | None = None) -> dict:
    now = now or datetime.now(UTC)
    st = mechanic_stats(db, [m.id]).get(m.id, {"rating_avg": None, "rating_count": 0, "jobs_done": 0})
    month = now.astimezone(IST).strftime("%Y-%m")
    earned = 0
    for card, plan in db.execute(select(Job.job_card, Plan.plan).join(Plan, Plan.id == Job.plan_id)
                                 .where(Job.mechanic_id == m.id, Job.status == "done")):
        at = (card or {}).get("submitted_at")
        if at and datetime.fromisoformat(at).astimezone(IST).strftime("%Y-%m") == month:
            earned += next((a.get("rate_inr") or 0 for a in plan.get("actions", []) if a["type"] == "book_mechanic"), 0)
    return {"id": m.id, "name": m.name, "email": m.email, "phone": m.phone, "area": m.area, "lat": m.lat,
            "lng": m.lng, "radius_km": m.radius_km, "skills": m.skills or [], "rate_inr": m.rate_inr, "hours": m.hours,
            "available": m.available, "status": m.status, "rating_avg": st["rating_avg"],
            "rating_count": st["rating_count"], "jobs_done": st["jobs_done"], "earned_inr_month": earned,
            "created_at": m.created_at}


def get_mechanic(db: Session, mechanic_id: uuid.UUID) -> Mechanic:
    m = db.get(Mechanic, mechanic_id)
    if m is None:
        raise FeedbackError(404, "Mechanic not found")
    return m


def mechanic_list(db: Session) -> list[dict]:
    """Admin view: every mechanic (sandbox, active, suspended, removed) with open jobs and ratings."""
    mechs = db.scalars(select(Mechanic).order_by(Mechanic.name)).all()
    counts: dict[uuid.UUID, int] = {}
    for mid in db.scalars(select(Job.mechanic_id).where(Job.status == "scheduled")):
        counts[mid] = counts.get(mid, 0) + 1
    stats = mechanic_stats(db)
    empty = {"rating_avg": None, "rating_count": 0, "jobs_done": 0}
    return [{"id": m.id, "name": m.name, "phone": m.phone, "skills": m.skills or [], "rate_inr": m.rate_inr,
             "sandbox": m.sandbox, "open_jobs": counts.get(m.id, 0), "email": m.email, "status": m.status,
             "available": m.available, "created_at": m.created_at,
             **{k: stats.get(m.id, empty)[k] for k in empty}} for m in mechs]


def update_mechanic(db: Session, m: Mechanic, changes: dict, *, actor: str) -> dict:
    """Self or admin. New hours or availability rebuild the free part of the calendar. Commits."""
    if "email" in changes:
        changes["email"] = changes["email"].strip().lower()
    now = datetime.now(UTC)
    before = {k: getattr(m, k) for k in changes}
    for k, v in changes.items():
        setattr(m, k, v)
    if {"hours", "available"} & set(changes):
        drop_free_slots(db, m, now)
        fill_slots(db, m, now)
    audit(db, actor=actor, action="mechanic_updated", entity="mechanic", entity_id=m.id,
          details={"before": before, "after": changes})
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise FeedbackError(409, "Another account already uses this email")
    return mechanic_me(db, m, now)


# ---------- sign-up, login, password reset ----------

def register(db: Session, data: dict) -> tuple[str, dict]:
    now = datetime.now(UTC)
    m = Mechanic(id=uuid.uuid4(), name=data["name"].strip(), phone=data["phone"], email=data["email"].strip().lower(),
                 password_hash=hash_password(data["password"]), area=data["area"].strip(), lat=data["lat"],
                 lng=data["lng"], radius_km=data["radius_km"], skills=list(data["skills"]), rate_inr=data["rate_inr"],
                 hours=data["hours"], sandbox=False, status="active", available=True, created_at=now)
    db.add(m)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise FeedbackError(409, "An account with this email already exists. Log in, or reset the password.")
    fill_slots(db, m, now)
    token = _issue_token(db, m)
    audit(db, actor="mechanic", action="mechanic_registered", entity="mechanic", entity_id=m.id,
          details={"skills": m.skills, "rate_inr": m.rate_inr, "radius_km": m.radius_km, "area": m.area})
    db.commit()
    return token, mechanic_me(db, m, now)


def login(db: Session, email: str, password: str) -> tuple[str, dict]:
    """401 wrong email/password (also for a removed account), 423 after 5 wrong in a row (15 minutes),
    403 suspended (only told after the right password). Commits."""
    now = datetime.now(UTC)
    m = _by_email(db, email, lock=True)
    if m is None or m.status == "removed" or m.password_hash is None:
        check_password(password, None)
        db.rollback()
        raise FeedbackError(401, WRONG_LOGIN)
    if m.locked_until and m.locked_until > now:
        db.rollback()
        raise LockedError(m.locked_until)
    if not check_password(password, m.password_hash):
        m.failed_logins += 1
        locked = m.failed_logins >= MAX_FAILED_LOGINS
        if locked:
            m.locked_until, m.failed_logins = now + LOCK_FOR, 0
        audit(db, actor="system", action="mechanic_login_locked" if locked else "mechanic_login_failed",
              entity="mechanic", entity_id=m.id, details={})
        db.commit()
        if locked:
            raise LockedError(m.locked_until)
        raise FeedbackError(401, WRONG_LOGIN)
    if m.status == "suspended":
        db.rollback()
        raise FeedbackError(403, SUSPENDED)
    m.failed_logins, m.locked_until = 0, None
    token = _issue_token(db, m)
    audit(db, actor="mechanic", action="mechanic_login", entity="mechanic", entity_id=m.id, details={})
    db.commit()
    return token, mechanic_me(db, m, now)


def logout(db: Session, device_id: uuid.UUID) -> None:
    dev = db.get(Device, device_id)
    if dev is not None and dev.revoked_at is None:
        dev.revoked_at = datetime.now(UTC)
        audit(db, actor="mechanic", action="mechanic_logout", entity="mechanic", entity_id=dev.mechanic_id, details={})
        db.commit()


def _code_hash(mechanic_id: uuid.UUID, code: str) -> str:
    return hash_token(f"{mechanic_id}:{code}")


def new_reset_code(db: Session, m: Mechanic, now: datetime) -> tuple[str, MechanicResetCode]:
    """A fresh 6-digit code; older unused codes stop working. The caller commits."""
    for old in db.scalars(select(MechanicResetCode).where(MechanicResetCode.mechanic_id == m.id,
                                                          MechanicResetCode.used_at.is_(None))):
        old.used_at = now
    code = f"{secrets.randbelow(10 ** 6):06d}"
    row = MechanicResetCode(id=uuid.uuid4(), mechanic_id=m.id, code_hash=_code_hash(m.id, code),
                            expires_at=now + RESET_TTL, created_at=now)
    db.add(row)
    return code, row


def forgot(db: Session, email: str) -> tuple[str, str, str] | None:
    """(email, name, code) to send, or None (no such account, or a code went out less than a minute ago).
    The caller answers the same either way. Commits."""
    now = datetime.now(UTC)
    m = _by_email(db, email, lock=True)
    if m is None or m.status == "removed" or m.password_hash is None:
        db.rollback()
        return None
    last = db.scalar(select(func.max(MechanicResetCode.created_at)).where(MechanicResetCode.mechanic_id == m.id))
    if last and now - last < RESET_RESEND_GAP:
        db.rollback()
        return None
    code, _ = new_reset_code(db, m, now)
    audit(db, actor="system", action="mechanic_reset_code_sent", entity="mechanic", entity_id=m.id,
          details={"by": "email"})
    db.commit()
    return m.email, m.name, code


def send_reset_code(email: str, name: str, code: str) -> None:
    """Best effort, by email only (Resend). Tests replace this function to read the code."""
    from app.reports import ResendClient

    s = get_settings()
    if not s.resend_api_key:
        log.warning("password reset code not sent: email (RESEND_API_KEY) is not set up")
        return
    text = (f"Hello {name},\n\nYour SPANDAN password reset code is {code}. It works for 15 minutes, once.\n"
            f"If you did not ask for it, ignore this email.")
    try:
        ResendClient(s).send(email, "SPANDAN password reset code", f"<p>{text.replace(chr(10), '<br>')}</p>", text)
    except Exception as e:  # never log the code or the provider's text
        log.warning("password reset email failed: %s", type(e).__name__)


BAD_CODE = "This code is wrong or has expired. Ask for a new code."


def reset_password(db: Session, email: str, code: str, new_password: str) -> tuple[str, dict]:
    """Right code: new password, every old login signed out, lock cleared, a new token. Commits."""
    now = datetime.now(UTC)
    m = _by_email(db, email, lock=True)
    if m is None or m.status == "removed":
        db.rollback()
        raise FeedbackError(400, BAD_CODE)
    row = db.scalars(select(MechanicResetCode).where(
        MechanicResetCode.mechanic_id == m.id, MechanicResetCode.used_at.is_(None), MechanicResetCode.expires_at > now)
        .order_by(MechanicResetCode.created_at.desc()).limit(1).with_for_update()).first()
    if row is None:
        db.rollback()
        raise FeedbackError(400, BAD_CODE)
    if not secrets.compare_digest(row.code_hash, _code_hash(m.id, code.strip())):
        row.tries += 1
        if row.tries >= RESET_MAX_TRIES:
            row.used_at = now
        audit(db, actor="system", action="mechanic_reset_failed", entity="mechanic", entity_id=m.id,
              details={"tries": row.tries})
        db.commit()
        raise FeedbackError(400, BAD_CODE)
    if m.status == "suspended":
        db.rollback()
        raise FeedbackError(403, SUSPENDED)
    row.used_at = now
    m.password_hash, m.failed_logins, m.locked_until = hash_password(new_password), 0, None
    revoked = _revoke_tokens(db, m, now)
    token = _issue_token(db, m)
    audit(db, actor="mechanic", action="mechanic_password_reset", entity="mechanic", entity_id=m.id,
          details={"tokens_revoked": revoked})
    db.commit()
    return token, mechanic_me(db, m, now)


# ---------- admin ----------

def set_status(db: Session, m: Mechanic, action: str) -> dict:
    """suspend | restore | remove. Suspended/removed: logins refused at once, future free slots dropped.
    Remove also signs out every login. Existing jobs are untouched. Commits."""
    now = datetime.now(UTC)
    if m.status == "removed":
        raise FeedbackError(409, "This mechanic was removed")
    before = m.status
    if action == "restore":
        if m.status != "suspended":
            raise FeedbackError(409, "Only a suspended mechanic can be restored")
        m.status = "active"
        fill_slots(db, m, now)
    else:
        m.status = "suspended" if action == "suspend" else "removed"
        drop_free_slots(db, m, now)
        if action == "remove":
            _revoke_tokens(db, m, now)
    audit(db, actor="operator", action=f"mechanic_{action}", entity="mechanic", entity_id=m.id,
          details={"from": before, "to": m.status})
    db.commit()
    return mechanic_me(db, m, now)


def admin_reset_code(db: Session, m: Mechanic) -> tuple[str, datetime]:
    """Support reads this code to the mechanic on a call (they then reset the password). Commits."""
    if m.status == "removed" or m.email is None:
        raise FeedbackError(409, "This mechanic has no login")
    code, row = new_reset_code(db, m, datetime.now(UTC))
    audit(db, actor="operator", action="mechanic_reset_code_issued", entity="mechanic", entity_id=m.id, details={})
    db.commit()
    return code, row.expires_at


def _job_detail(db: Session, job: Job) -> dict:
    plan = db.get(Plan, job.plan_id)
    event = db.get(AnomalyEvent, plan.event_id)
    machine = db.get(Machine, event.machine_id)
    owner = db.get(Owner, plan.owner_id)
    diagnosis = db.scalars(select(Diagnosis).where(Diagnosis.event_id == event.id)
                           .order_by(Diagnosis.created_at.desc())).first()
    acts = {a["type"]: a for a in plan.plan.get("actions", [])}
    part = acts.get("buy_part")
    book = acts.get("book_mechanic", {})
    fault = plan.plan.get("fault", {})
    return {
        **job_view(db, job),
        "event_id": event.id,
        "machine": {"name": machine.name, "motor_rpm": machine.motor_rpm, "bearing_model": machine.bearing_model},
        "owner_name": owner.name,
        "owner_phone_last4": "".join(ch for ch in owner.phone if ch.isdigit())[-4:],
        "owner_language": owner.language,
        "fault_code": fault.get("code"),
        "evidence": fault.get("evidence"),
        "predicted_fault": diagnosis.faults[0]["fault"] if diagnosis and diagnosis.faults else None,
        "summary_en": plan.plan.get("summary_en", ""),
        "rate_inr": book.get("rate_inr"),
        "part": None if part is None else {
            "part_code": part["part_code"], "description": part.get("description"), "qty": part["qty"],
            "dealer": part["dealer"], "price_inr": part["price_inr"], "payment": part.get("payment"),
        },
    }


def mechanic_jobs(db: Session, mechanic_id: uuid.UUID) -> list[dict]:
    if db.get(Mechanic, mechanic_id) is None:
        raise FeedbackError(404, "Mechanic not found")
    jobs = db.scalars(select(Job).where(Job.mechanic_id == mechanic_id)).all()
    details = [_job_detail(db, j) for j in jobs]
    # open jobs first (soonest first), then finished ones (latest first)
    open_ = sorted((d for d in details if d["status"] == "scheduled"), key=lambda d: d["start"])
    done = sorted((d for d in details if d["status"] != "scheduled"), key=lambda d: d["start"], reverse=True)
    return open_ + done


def accept_job(db: Session, mechanic_id: uuid.UUID, job_id: uuid.UUID, via: str = "mechanic") -> dict:
    """`via`: "mechanic" (their own login) or "support" (the demo mechanic page); shown on both pages."""
    job = db.get(Job, job_id, with_for_update=NO_KEY)
    if job is None or job.mechanic_id != mechanic_id:
        raise FeedbackError(404, "No such job for this mechanic")
    if job.status != "scheduled":
        raise FeedbackError(409, f"The job is already '{job.status}'")
    if job.accepted_at is None:  # accepting twice is harmless: keep the first time
        job.accepted_at = datetime.now(UTC)
        job.answered_by = via
        audit(db, actor="operator" if via == "support" else "mechanic", action="job_accepted", entity="job", entity_id=job.id,
              details={"mechanic_id": str(mechanic_id), "plan_id": str(job.plan_id)})
        db.commit()
    return _job_detail(db, job)


def inspect_job(db: Session, mechanic_id: uuid.UUID, job_id: uuid.UUID, *, confirmed: bool,
                actual_fault: str | None) -> dict:
    """The mechanic has checked the machine. Confirmed: the held part is ordered from the dealer at the quoted
    price. Not confirmed: the part is not ordered and the owner pays nothing for it. The owner is told either way.
    409 if the job is done or its part was already decided (or it has none)."""
    job = db.get(Job, job_id, with_for_update=NO_KEY)
    if job is None or job.mechanic_id != mechanic_id:
        raise FeedbackError(404, "No such job for this mechanic")
    if job.status != "scheduled":
        raise FeedbackError(409, f"The job is already '{job.status}'")
    if job.part_status != "on_hold":
        raise FeedbackError(409, "Nothing to confirm: this job has no part waiting" if job.part_status is None
                            else f"The part was already {job.part_status}")
    if not confirmed and not actual_fault:
        raise FeedbackError(422, "Say what the problem is when it is not the predicted fault")
    plan = db.get(Plan, job.plan_id)
    owner = db.get(Owner, plan.owner_id)
    mechanic = db.get(Mechanic, mechanic_id)
    part = next(a for a in plan.plan["actions"] if a["type"] == "buy_part")
    predicted = plan.plan.get("fault", {}).get("code")
    if job.accepted_at is None:  # they are at the machine: the visit is evidently on
        job.accepted_at = datetime.now(UTC)
    if confirmed:
        order_part(db, plan, job)
        job.checked_fault = predicted
        notify_owner(db, owner, "part_ordered", plan=plan, mechanic=mechanic.name, part=part["part_code"],
                     dealer=part["dealer"], part_cost=part["price_inr"])
    else:
        job.part_status, job.checked_fault = "cancelled", actual_fault
        notify_owner(db, owner, "part_not_needed", plan=plan, mechanic=mechanic.name, part=part["part_code"],
                     fault=fault_text(actual_fault, owner.language))
    audit(db, actor="mechanic", action="fault_checked", entity="job", entity_id=job.id,
          details={"confirmed": confirmed, "predicted": predicted, "found": job.checked_fault,
                   "part_status": job.part_status})
    db.commit()
    return _job_detail(db, job)


def decline_job(db: Session, mechanic_id: uuid.UUID, job_id: uuid.UUID, reason: str | None,
                via: str = "mechanic") -> tuple[dict, uuid.UUID]:
    """The mechanic can't do a booked job (before inspecting it): the job is declined, its slot freed, the part
    (never ordered) released, the plan cancelled and the alert waits for a new plan. The owner is told.
    Returns (job detail, event id). Commits."""
    job = db.get(Job, job_id, with_for_update=NO_KEY)
    if job is None or job.mechanic_id != mechanic_id:
        raise FeedbackError(404, "No such job for this mechanic")
    if job.status != "scheduled":
        raise FeedbackError(409, f"The job is already '{job.status}'")
    if job.checked_fault is not None or job.part_status in ("ordered", "cancelled"):
        raise FeedbackError(409, "The machine was already checked: file the job card instead")
    job.answered_by = via
    plan = _cancel_booking(db, job, actor="operator" if via == "support" else "mechanic", kind="mechanic_declined",
                           action="job_declined", details={"reason": reason})
    db.commit()
    return _job_detail(db, job), plan.event_id


def _cancel_booking(db: Session, job: Job, *, actor: str, kind: str | None, action: str, details: dict,
                    status: str = "declined") -> Plan:
    """The job ends as `status` (declined by the mechanic or by silence; no_show; cancelled by the owner): slot
    freed, part released, plan cancelled, alert reopened, owner told with message `kind` (None: not told).
    The caller commits."""
    plan = db.get(Plan, job.plan_id)
    db.get(AnomalyEvent, plan.event_id, with_for_update=NO_KEY)
    owner = db.get(Owner, plan.owner_id)
    mechanic = db.get(Mechanic, job.mechanic_id)
    slot = db.get(MechanicSlot, job.slot_id, with_for_update=True, populate_existing=True)
    job.status = status
    if job.part_status == "on_hold":
        job.part_status = "cancelled"
    slot.status, slot.held_for_event_id, slot.held_until = "free", None, None
    transition(db, plan, "cancelled", actor=actor, details={"reason": kind or action, "job_id": str(job.id)})
    reopen_event(db, plan)
    if kind:
        notify_owner(db, owner, kind, plan=plan, mechanic=mechanic.name, when=fmt_when(slot.start_at, owner.language))
    audit(db, actor=actor, action=action, entity="job", entity_id=job.id,
          details={"mechanic_id": str(job.mechanic_id), "plan_id": str(plan.id), **details})
    return plan


def owner_end_visit(db: Session, job_id: uuid.UUID, *, no_show: bool) -> tuple[Job, uuid.UUID]:
    """The owner's main phone (or admin) ends a booked visit. no_show: the visit time has passed and nobody came
    (that mechanic is never offered this alert again). Else: cancelled before the visit and before any inspection.
    The caller starts a new plan with the returned event id. Commits."""
    job = db.get(Job, job_id, with_for_update=NO_KEY)
    if job is None:
        raise FeedbackError(404, "Job not found")
    if job.status != "scheduled":
        raise FeedbackError(409, f"The job is already '{job.status}'")
    start = db.get(MechanicSlot, job.slot_id).start_at
    passed = datetime.now(UTC) >= start
    if no_show and not passed:
        raise FeedbackError(409, "The visit time has not passed yet")
    if not no_show:
        if job.checked_fault is not None or job.part_status in ("ordered", "cancelled"):
            raise FeedbackError(409, "The machine was already checked: it cannot be cancelled now")
        if passed:
            raise FeedbackError(409, "The visit time has passed: use 'mechanic did not come' or the job card")
    job.answered_by = "owner"
    plan = _cancel_booking(db, job, actor="owner", kind="mechanic_declined" if no_show else None,
                           action="job_no_show" if no_show else "job_cancelled", details={},
                           status="no_show" if no_show else "cancelled")
    db.commit()
    return job, plan.event_id


def decline_unanswered(db: Session, job_id: uuid.UUID, now: datetime) -> uuid.UUID | None:
    """The sweep: a booked job nobody accepted by `reply_by` counts as a decline. Returns the event id (it needs
    a new plan), or None if the job was answered meanwhile. Commits."""
    job = db.scalars(select(Job).where(Job.id == job_id).with_for_update(skip_locked=True)
                     .execution_options(populate_existing=True)).first()
    if (job is None or job.status != "scheduled" or job.accepted_at is not None or job.reply_by is None
            or job.reply_by > now):
        db.rollback()
        return None
    job.answered_by = "no_reply"
    plan = _cancel_booking(db, job, actor="system", kind="mechanic_no_reply", action="job_no_reply",
                           details={"reply_by": job.reply_by.isoformat()})
    db.commit()
    return plan.event_id
