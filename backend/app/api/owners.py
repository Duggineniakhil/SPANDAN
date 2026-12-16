import re
import secrets
import time
import uuid
from datetime import UTC, datetime, timedelta
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.audit import audit
from app.db import get_db
from app.models import Device, Machine, Owner, PairingCode
from app.schemas import (
    DeviceCreate,
    DeviceListItem,
    DeviceOut,
    DeviceTokenOut,
    OwnerCreate,
    OwnerOut,
    OwnerUpdate,
    PairIn,
    PairingCodeOut,
    PairOut,
    SignupIn,
    SignupOut,
)
from app.security import Principal, authorize, hash_token, new_token

router = APIRouter(prefix="/owners", tags=["owners"])
# No token: a new phone has none yet. The one-time code plus the owner's phone number is the proof.
pair_router = APIRouter(tags=["owners"])

PAIR_TTL = timedelta(minutes=10)
PAIR_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"  # no 0/O, 1/I/L: read aloud or typed on a phone
PAIR_LEN = 8  # 31^8 ≈ 8.5e11 codes; with a 10-minute life, guessing is hopeless


def _admin_only(who: Principal) -> None:
    if not who.admin:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Admin token required")


def _digits(phone: str) -> str:
    return re.sub(r"\D", "", phone)[-10:]


def _code_key(code: str) -> str:
    return hash_token(re.sub(r"[^A-Z0-9]", "", code.upper()))


@router.post("", response_model=OwnerOut, status_code=status.HTTP_201_CREATED)
def create_owner(body: OwnerCreate, db: Session = Depends(get_db)) -> Owner:
    owner = Owner(**body.model_dump(mode="json"))
    db.add(owner)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, "An owner with this phone already exists")
    audit(db, actor="operator", action="owner_created", entity="owner", entity_id=owner.id,
          details={"language": owner.language, "spending_limit_inr": owner.spending_limit_inr})
    db.commit()
    return owner


@router.get("/{owner_id}", response_model=OwnerOut)
def get_owner(owner_id: uuid.UUID, db: Session = Depends(get_db)) -> Owner:
    return _owner(db, owner_id)


@router.patch("/{owner_id}", response_model=OwnerOut)
def update_owner(owner_id: uuid.UUID, body: OwnerUpdate, db: Session = Depends(get_db),
                 who: Principal = Depends(authorize)) -> Owner:
    owner = _owner(db, owner_id)
    changes = body.model_dump(exclude_unset=True, exclude_none=True)
    if changes:
        before = {k: getattr(owner, k) for k in changes}
        for k, v in changes.items():
            setattr(owner, k, v)
        audit(db, actor="operator" if who.admin else "owner", action="owner_updated", entity="owner", entity_id=owner.id,
              details={"before": before, "after": changes})
        db.commit()
    return owner


def _owner(db: Session, owner_id: uuid.UUID) -> Owner:
    owner = db.get(Owner, owner_id)
    if owner is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Owner not found")
    return owner


@router.post("/{owner_id}/devices", response_model=DeviceTokenOut, status_code=status.HTTP_201_CREATED)
def add_device(owner_id: uuid.UUID, body: DeviceCreate, db: Session = Depends(get_db),
               who: Principal = Depends(authorize)) -> DeviceTokenOut:
    """Issue a token for a new phone/browser of this owner (admin: onboarding). The token is returned once.
    A phone cannot mint tokens: a lost phone could otherwise keep access after it is removed. Phones add
    another phone with a pairing code instead."""
    _admin_only(who)
    _owner(db, owner_id)
    token, digest = new_token()
    device = Device(owner_id=owner_id, name=body.name, token_hash=digest)
    db.add(device)
    db.flush()
    audit(db, actor="operator", action="device_added", entity="device", entity_id=device.id,
          details={"owner_id": str(owner_id), "name": body.name})
    db.commit()
    return DeviceTokenOut(**DeviceOut.model_validate(device).model_dump(), token=token)


@router.get("/{owner_id}/devices", response_model=list[DeviceListItem])
def list_devices(owner_id: uuid.UUID, db: Session = Depends(get_db),
                 who: Principal = Depends(authorize)) -> list[DeviceListItem]:
    _owner(db, owner_id)
    rows = db.scalars(select(Device).where(Device.owner_id == owner_id).order_by(Device.created_at))
    return [DeviceListItem(**DeviceOut.model_validate(d).model_dump(), current=d.id == who.device_id) for d in rows]


@router.post("/{owner_id}/pairing-code", response_model=PairingCodeOut, status_code=status.HTTP_201_CREATED)
def new_pairing_code(owner_id: uuid.UUID, role: Literal["member", "main"] = "member", db: Session = Depends(get_db),
                     who: Principal = Depends(authorize)) -> PairingCodeOut:
    """The main phone shows this code; the new phone types it with the owner's phone number. One use,
    10 minutes; a new code cancels the old one. role=main (support only) replaces a lost main phone: the phone
    that joins with it becomes the main phone and the old main phone is removed."""
    if role == "main" and not who.admin:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only SPANDAN support can issue a main-phone code")
    _owner(db, owner_id)
    now = datetime.now(UTC)
    for old in db.scalars(select(PairingCode).where(PairingCode.owner_id == owner_id, PairingCode.used_at.is_(None))):
        old.used_at = now
    code = "".join(secrets.choice(PAIR_ALPHABET) for _ in range(PAIR_LEN))
    row = PairingCode(code_hash=_code_key(code), owner_id=owner_id, role=role, expires_at=now + PAIR_TTL)
    db.add(row)
    audit(db, actor="operator" if who.admin else "owner", action="pairing_code_created", entity="owner",
          entity_id=owner_id, details={"role": role, "by_device": str(who.device_id) if who.device_id else None})
    db.commit()
    return PairingCodeOut(code=f"{code[:4]}-{code[4:]}", expires_at=row.expires_at)


# Owner self sign-up: open to anyone (no token), so it is rate-limited per client address. The phone number is not
# verified; a number can only be registered once (owners.phone is unique), and a taken one answers 409.
SIGNUP_PER_HOUR = 5
_signups: dict[str, list[float]] = {}


def signup_allowed(client: str, now: float) -> bool:
    """At most SIGNUP_PER_HOUR attempts per client address in any hour (in memory: one server instance)."""
    if len(_signups) > 10_000:  # forget quiet addresses so the table can't grow without end
        for k in [k for k, v in _signups.items() if not v or now - v[-1] >= 3600]:
            del _signups[k]
    recent = [t for t in _signups.get(client, []) if now - t < 3600]
    allowed = len(recent) < SIGNUP_PER_HOUR
    if allowed:
        recent.append(now)
    _signups[client] = recent
    return allowed


@pair_router.post("/signup", response_model=SignupOut, status_code=status.HTTP_201_CREATED)
def signup(body: SignupIn, request: Request, db: Session = Depends(get_db)) -> SignupOut:
    """A new owner registers themself and this phone becomes their main phone (the token is returned once).
    The only way to get a token without the admin or a pairing code; it can only create a new owner."""
    if not signup_allowed(request.client.host if request.client else "unknown", time.monotonic()):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Too many sign-ups from this network. Try again in an hour.")
    owner = Owner(**body.model_dump(mode="json", exclude={"device_name"}))
    db.add(owner)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, "An owner with this phone already exists")
    token, digest = new_token()
    device = Device(owner_id=owner.id, name=body.device_name, token_hash=digest, role="main")
    db.add(device)
    db.flush()
    audit(db, actor="owner", action="owner_signed_up", entity="owner", entity_id=owner.id,
          details={"language": owner.language, "spending_limit_inr": owner.spending_limit_inr,
                   "device_id": str(device.id)})
    db.commit()
    return SignupOut(owner_id=owner.id, device_id=device.id, token=token)


@pair_router.post("/pair", response_model=PairOut, status_code=status.HTTP_201_CREATED)
def pair_device(body: PairIn, db: Session = Depends(get_db)) -> PairOut:
    now = datetime.now(UTC)
    row = db.get(PairingCode, _code_key(body.code), with_for_update=True)
    if row is None or row.used_at is not None or row.expires_at <= now:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "This code is wrong or has expired. Ask for a new code.")
    owner = _owner(db, row.owner_id)
    row.used_at = now  # used up even when the phone number is wrong: no second guess with the same code
    if _digits(body.phone) != _digits(owner.phone):
        audit(db, actor="system", action="pairing_failed", entity="owner", entity_id=owner.id,
              details={"reason": "phone_mismatch"})
        db.commit()
        raise HTTPException(status.HTTP_400_BAD_REQUEST,
                            "That phone number doesn't match this owner. Ask for a new code and try again.")
    token, digest = new_token()
    if row.role == "main":  # replacing a lost main phone: the old one loses access
        for old in db.scalars(select(Device).where(Device.owner_id == owner.id, Device.role == "main",
                                                   Device.revoked_at.is_(None))):
            old.revoked_at = now
            audit(db, actor="system", action="device_revoked", entity="device", entity_id=old.id,
                  details={"owner_id": str(owner.id), "reason": "main_phone_replaced"})
    device = Device(owner_id=owner.id, name=body.name, token_hash=digest, role=row.role)
    db.add(device)
    db.flush()
    audit(db, actor="owner", action="device_paired", entity="device", entity_id=device.id,
          details={"owner_id": str(owner.id), "name": body.name, "role": row.role})
    machine_ids = list(db.scalars(select(Machine.id).where(Machine.owner_id == owner.id).order_by(Machine.created_at)))
    db.commit()
    return PairOut(owner_id=owner.id, device_id=device.id, role=row.role, token=token, machine_ids=machine_ids)


@router.post("/{owner_id}/devices/current/sign-out")
def sign_out_device(owner_id: uuid.UUID, db: Session = Depends(get_db), who: Principal = Depends(authorize)) -> dict:
    """A phone signs itself out (main or member): only its own token is revoked. A main phone that does this
    needs a new pairing code from support (the app warns first)."""
    device = db.get(Device, who.device_id) if who.device_id else None
    if device is None or device.owner_id != owner_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No device signed in with this token")
    if device.revoked_at is None:
        device.revoked_at = datetime.now(UTC)
        audit(db, actor="owner", action="device_signed_out", entity="device", entity_id=device.id,
              details={"owner_id": str(owner_id), "role": device.role})
        db.commit()
    return {"ok": True}


@router.delete("/{owner_id}/devices/{device_id}", response_model=DeviceOut)
def revoke_device(owner_id: uuid.UUID, device_id: uuid.UUID, db: Session = Depends(get_db),
                  who: Principal = Depends(authorize)) -> Device:
    """Revoke a lost or replaced device. Its token stops working at once. The main phone removes members;
    only support (admin) can remove a main phone (e.g. the owner lost it)."""
    device = db.get(Device, device_id)
    if device is None or device.owner_id != owner_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Device not found")
    if device.role == "main" and not who.admin:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "The main phone can't be removed here. Contact SPANDAN support.")
    if device.revoked_at is None:
        device.revoked_at = datetime.now(UTC)
        audit(db, actor="owner", action="device_revoked", entity="device", entity_id=device.id,
              details={"owner_id": str(owner_id)})
        db.commit()
    return device
