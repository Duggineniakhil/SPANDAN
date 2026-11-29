from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.audit import audit
from app.config import get_settings
from app.db import get_db
from app.models import Message
from app.schemas import MessageOut
from app.sim.seed import reset

def require_sandbox() -> None:
    if not get_settings().sandbox_enabled:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not Found")


router = APIRouter(prefix="/sim", tags=["sandbox"], dependencies=[Depends(require_sandbox)])


@router.post("/reset")
def reset_sandbox(db: Session = Depends(get_db)) -> dict[str, int]:
    """Wipe and recreate the sandbox dealers, parts, mechanics and calendars (demo only)."""
    counts = reset(db)
    audit(db, actor="operator", action="sandbox_reset", entity="sandbox", details=counts)
    db.commit()
    return counts


@router.get("/messages", response_model=list[MessageOut])
def sandbox_inbox(to_kind: Literal["dealer", "mechanic"], db: Session = Depends(get_db)) -> list[Message]:
    """What the simulated dealers / mechanics were sent (order and booking confirmations)."""
    return list(db.scalars(select(Message).where(Message.to_kind == to_kind)
                           .order_by(Message.created_at.desc()).limit(50)))
