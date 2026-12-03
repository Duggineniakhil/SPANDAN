import uuid
from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.audit import audit
from app.db import get_db
from app.models import Device, Owner
from app.schemas import DeviceCreate, DeviceOut, DeviceTokenOut, OwnerCreate, OwnerOut
from app.security import new_token

router = APIRouter(prefix="/owners", tags=["owners"])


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


def _owner(db: Session, owner_id: uuid.UUID) -> Owner:
    owner = db.get(Owner, owner_id)
    if owner is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Owner not found")
    return owner


@router.post("/{owner_id}/devices", response_model=DeviceTokenOut, status_code=status.HTTP_201_CREATED)
def add_device(owner_id: uuid.UUID, body: DeviceCreate, db: Session = Depends(get_db)) -> DeviceTokenOut:
    """Issue a token for a new phone/browser of this owner. The token is returned once; store it on the device."""
    _owner(db, owner_id)
    token, digest = new_token()
    device = Device(owner_id=owner_id, name=body.name, token_hash=digest)
    db.add(device)
    db.flush()
    audit(db, actor="operator", action="device_added", entity="device", entity_id=device.id,
          details={"owner_id": str(owner_id), "name": body.name})
    db.commit()
    return DeviceTokenOut(**DeviceOut.model_validate(device).model_dump(), token=token)


@router.get("/{owner_id}/devices", response_model=list[DeviceOut])
def list_devices(owner_id: uuid.UUID, db: Session = Depends(get_db)) -> list[Device]:
    _owner(db, owner_id)
    return list(db.scalars(select(Device).where(Device.owner_id == owner_id).order_by(Device.created_at)))


@router.delete("/{owner_id}/devices/{device_id}", response_model=DeviceOut)
def revoke_device(owner_id: uuid.UUID, device_id: uuid.UUID, db: Session = Depends(get_db)) -> Device:
    """Revoke a lost or replaced device. Its token stops working at once."""
    device = db.get(Device, device_id)
    if device is None or device.owner_id != owner_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Device not found")
    if device.revoked_at is None:
        device.revoked_at = datetime.now(UTC)
        audit(db, actor="operator", action="device_revoked", entity="device", entity_id=device.id,
              details={"owner_id": str(owner_id)})
        db.commit()
    return device
