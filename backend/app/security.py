"""Auth (doc 07): API_TOKEN is the admin token (dashboard, sandbox, sweep, onboarding); each phone or browser
gets its own device token, scoped to one owner and revocable.

A device may only touch resources of its own owner. Every /api/v1 route passes through `authorize`, which
resolves the ids a request names (path, query, and owner_id/machine_id in a JSON body) to their owner.
A route that names no id is admin-only unless listed in DEVICE_OPEN. Default deny.

Roles: the owner's main phone (made at Setup) may do everything for its owner. A member phone (joined with a
pairing code) may read, and write only what running the sensor needs (MEMBER_WRITES); it cannot approve,
spend, edit or manage phones."""
import re
import hashlib
import secrets
import uuid
from collections.abc import Callable
from dataclasses import dataclass

from fastapi import Depends, HTTPException, Request, status
from fastapi.concurrency import run_in_threadpool
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db import SessionLocal
from app.models import AnomalyEvent, Device, Job, Machine, Plan

_bearer = HTTPBearer(auto_error=False)

# Routes a device may call without naming an owned resource (shared, non-personal content).
DEVICE_OPEN = ("/api/v1/voice/phrases/",)
BODY_KEYS = ("owner_id", "machine_id")
_ID = r"[0-9a-fA-F-]{36}"
MEMBER_WRITES = re.compile(rf"^/api/v1/(telemetry/batch|events/anomaly"
                           rf"|machines/{_ID}/(windows|run-log))$")  # learning (baseline) is the main phone's job
# Never reachable with a device token, whatever ids the request names (fleet-wide or operator-only).
ADMIN_ONLY = re.compile(r"^/api/v1/(audit|fleet|stats|sim/.*|approval/sweep)$")
ADMIN_ONLY_POST = re.compile(r"^/api/v1/(owners|machines)$")  # onboarding
READ_METHODS = ("GET", "HEAD", "OPTIONS")  # telemetry's body "device_id" is a sensor label, not a Device

_RESOLVERS: dict[str, Callable[[Session, uuid.UUID], uuid.UUID | None]] = {
    "owner_id": lambda db, i: i,
    "machine_id": lambda db, i: db.scalar(select(Machine.owner_id).where(Machine.id == i)),
    "event_id": lambda db, i: db.scalar(select(Machine.owner_id).join(AnomalyEvent, AnomalyEvent.machine_id == Machine.id)
                                        .where(AnomalyEvent.id == i)),
    "plan_id": lambda db, i: db.scalar(select(Plan.owner_id).where(Plan.id == i)),
    "job_id": lambda db, i: db.scalar(select(Plan.owner_id).join(Job, Job.plan_id == Plan.id).where(Job.id == i)),
    "device_id": lambda db, i: db.scalar(select(Device.owner_id).where(Device.id == i)),
}


@dataclass(frozen=True)
class Principal:
    owner_id: uuid.UUID | None = None  # None = admin
    device_id: uuid.UUID | None = None
    role: str = "main"

    @property
    def admin(self) -> bool:
        return self.owner_id is None


def new_token() -> tuple[str, str]:
    """(token shown once to the device, hash to store)."""
    token = secrets.token_urlsafe(32)
    return token, hash_token(token)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _principal(token: str) -> Principal:
    if secrets.compare_digest(token.encode(), get_settings().api_token.encode()):  # bytes: non-ASCII can't 500
        return Principal()
    with SessionLocal() as db:
        dev = db.scalars(select(Device).where(Device.token_hash == hash_token(token), Device.revoked_at.is_(None))).first()
    if dev is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid or missing token")
    return Principal(owner_id=dev.owner_id, device_id=dev.id, role=dev.role)


def _check_owned(who: Principal, named: list[tuple[str, str]]) -> None:
    with SessionLocal() as db:
        for key, raw in named:
            try:
                rid = uuid.UUID(str(raw))
            except ValueError:
                raise HTTPException(status.HTTP_403_FORBIDDEN, f"{key} is not a valid id")
            owner = _RESOLVERS[key](db, rid)
            if owner is not None and owner != who.owner_id:  # unknown id: the route answers 404
                raise HTTPException(status.HTTP_403_FORBIDDEN, "This device cannot access that resource")


async def authorize(request: Request, creds: HTTPAuthorizationCredentials | None = Depends(_bearer)) -> Principal:
    if creds is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid or missing token")
    who = await run_in_threadpool(_principal, creds.credentials)
    if who.admin:
        return who
    path = request.url.path.rstrip("/")
    if ADMIN_ONLY.match(path) or (request.method == "POST" and ADMIN_ONLY_POST.match(path)):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Admin token required")
    if who.role != "main" and request.method not in READ_METHODS and not MEMBER_WRITES.match(request.url.path):
        raise HTTPException(status.HTTP_403_FORBIDDEN,
                            "Only the owner's main phone can do this (approve, change details, manage phones)")
    named = [(k, v) for k, v in [*request.path_params.items(), *request.query_params.items()] if k in _RESOLVERS]
    if request.headers.get("content-type", "").lower().startswith("application/json"):
        try:
            body = await request.json()
        except ValueError:
            body = None  # the route rejects it with 422
        if isinstance(body, dict):
            named += [(k, body[k]) for k in BODY_KEYS if k in body]
    if not named and not request.url.path.startswith(DEVICE_OPEN):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Admin token required")
    await run_in_threadpool(_check_owned, who, named)
    return who
