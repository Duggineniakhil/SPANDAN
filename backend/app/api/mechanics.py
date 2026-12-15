"""Mechanic accounts and the mechanic screen.

- auth_router (no token): sign up, log in, forgot / reset password. Mounted outside the authorized API.
- router: the mechanic's own profile and jobs (their login token, or the admin token for any mechanic, e.g. the
  sandbox ones), logout, and admin-only management (list, suspend, restore, remove, reset code).
An owner's device token never reaches these routes: app/security.py denies them (no owned id), and every route
here also checks "this mechanic or admin"."""
import uuid

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Response, status
from sqlalchemy.orm import Session

from app import mechanics as mech
from app.config import get_settings
from app.db import get_db
from app.events import plan_in_background
from app.feedback import FeedbackError
from app.schemas import (DeclineIn, InspectionIn, MechanicAuthOut, MechanicForgotIn, MechanicJobOut, MechanicLoginIn,
                         MechanicMe, MechanicOut, MechanicRegisterIn, MechanicResetIn, MechanicUpdate, ResetCodeOut,
                         SentOut)
from app.security import Principal, authorize

router = APIRouter(tags=["mechanics"])
auth_router = APIRouter(prefix="/mechanic-auth", tags=["mechanics"])


def _admin(who: Principal = Depends(authorize)) -> None:
    if not who.admin:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Admin token required")


def _self_or_admin(mechanic_id: uuid.UUID, who: Principal = Depends(authorize)) -> Principal:
    if who.admin or (who.mechanic_id is not None and who.mechanic_id == mechanic_id):
        return who
    raise HTTPException(status.HTTP_403_FORBIDDEN, "Only this mechanic or SPANDAN support can do this")


def _mechanic_only(who: Principal = Depends(authorize)) -> Principal:
    if who.mechanic_id is None:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Mechanic login required")
    return who


def _run(fn, *args, **kwargs):
    try:
        return fn(*args, **kwargs)
    except mech.LockedError as e:
        raise HTTPException(e.status, e.message, headers={"Retry-After": str(e.retry_after_s)})
    except FeedbackError as e:
        raise HTTPException(e.status, e.message)


# ---------- no token ----------

@auth_router.post("/register", response_model=MechanicAuthOut, status_code=status.HTTP_201_CREATED)
def register(body: MechanicRegisterIn, db: Session = Depends(get_db)) -> MechanicAuthOut:
    """Self sign-up (nobody adds mechanics). Email is the login (stored lowercase, unique: 409).
    The calendar is filled from `hours` for the next 14 days. Returns the login token once."""
    token, me = _run(mech.register, db, body.model_dump())
    return MechanicAuthOut(token=token, mechanic=MechanicMe(**me))


@auth_router.post("/login", response_model=MechanicAuthOut)
def login(body: MechanicLoginIn, db: Session = Depends(get_db)) -> MechanicAuthOut:
    """401 "Wrong email or password"; 423 (Retry-After header) after 5 wrong in a row, for 15 minutes;
    403 when suspended."""
    token, me = _run(mech.login, db, body.email, body.password)
    return MechanicAuthOut(token=token, mechanic=MechanicMe(**me))


@auth_router.post("/forgot", response_model=SentOut)
def forgot(body: MechanicForgotIn, background: BackgroundTasks, db: Session = Depends(get_db)) -> SentOut:
    """Always {sent: true}, whether or not the account exists. A 6-digit code (15 minutes, one use, 5 tries)
    goes to the account's email; at most one new code a minute."""
    out = mech.forgot(db, body.email)
    if out:
        background.add_task(mech.send_reset_code, *out)  # looked up at call time: tests replace it
    return SentOut()


@auth_router.post("/reset", response_model=MechanicAuthOut)
def reset(body: MechanicResetIn, db: Session = Depends(get_db)) -> MechanicAuthOut:
    """Right code: new password, all other logins signed out, lock cleared. 400 wrong/expired code."""
    token, me = _run(mech.reset_password, db, body.email, body.code, body.new_password)
    return MechanicAuthOut(token=token, mechanic=MechanicMe(**me))


# ---------- the mechanic (own token) or admin ----------

@router.post("/mechanic-auth/logout", status_code=status.HTTP_204_NO_CONTENT)
def logout(who: Principal = Depends(_mechanic_only), db: Session = Depends(get_db)) -> Response:
    mech.logout(db, who.device_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/mechanics/me", response_model=MechanicMe)
def me(who: Principal = Depends(_mechanic_only), db: Session = Depends(get_db)) -> dict:
    return mech.mechanic_me(db, _run(mech.get_mechanic, db, who.mechanic_id))


@router.patch("/mechanics/me", response_model=MechanicMe)
def update_me(body: MechanicUpdate, who: Principal = Depends(_mechanic_only), db: Session = Depends(get_db)) -> dict:
    m = _run(mech.get_mechanic, db, who.mechanic_id)
    return _run(mech.update_mechanic, db, m, body.model_dump(exclude_unset=True, exclude_none=True), actor="mechanic")


@router.get("/mechanics", response_model=list[MechanicOut], dependencies=[Depends(_admin)])
def list_mechanics(db: Session = Depends(get_db)) -> list[dict]:
    return mech.mechanic_list(db)


@router.get("/mechanics/{mechanic_id}", response_model=MechanicMe)
def get_one(mechanic_id: uuid.UUID, _: Principal = Depends(_self_or_admin), db: Session = Depends(get_db)) -> dict:
    return mech.mechanic_me(db, _run(mech.get_mechanic, db, mechanic_id))


@router.patch("/mechanics/{mechanic_id}", response_model=MechanicMe)
def update_one(mechanic_id: uuid.UUID, body: MechanicUpdate, who: Principal = Depends(_self_or_admin),
               db: Session = Depends(get_db)) -> dict:
    m = _run(mech.get_mechanic, db, mechanic_id)
    return _run(mech.update_mechanic, db, m, body.model_dump(exclude_unset=True, exclude_none=True),
                actor="operator" if who.admin else "mechanic")


@router.get("/mechanics/{mechanic_id}/jobs", response_model=list[MechanicJobOut])
def jobs(mechanic_id: uuid.UUID, _: Principal = Depends(_self_or_admin), db: Session = Depends(get_db)) -> list[dict]:
    """The mechanic's jobs: open ones first (soonest first), with the machine, fault, part to collect and pay."""
    return _run(mech.mechanic_jobs, db, mechanic_id)


@router.post("/mechanics/{mechanic_id}/jobs/{job_id}/accept", response_model=MechanicJobOut)
def accept(mechanic_id: uuid.UUID, job_id: uuid.UUID, who: Principal = Depends(_self_or_admin),
           db: Session = Depends(get_db)) -> dict:
    """The mechanic confirms a booked job (404 if not theirs, 409 once it is done). Changes nothing the owner
    approved; accepting again keeps the first time."""
    return _run(mech.accept_job, db, mechanic_id, job_id, "support" if who.admin else "mechanic")


@router.post("/mechanics/{mechanic_id}/jobs/{job_id}/decline", response_model=MechanicJobOut)
def decline(mechanic_id: uuid.UUID, job_id: uuid.UUID, body: DeclineIn, background: BackgroundTasks,
            who: Principal = Depends(_self_or_admin), db: Session = Depends(get_db)) -> dict:
    """The mechanic can't come (only a scheduled job not yet inspected; else 409). The booking is cancelled,
    the slot freed, nothing is ordered; the owner is told and the alert gets a new plan."""
    detail, event_id = _run(mech.decline_job, db, mechanic_id, job_id, body.reason,
                             "support" if who.admin else "mechanic")
    if get_settings().agent_auto_plan:
        background.add_task(plan_in_background, event_id)
    return detail


@router.post("/mechanics/{mechanic_id}/jobs/{job_id}/inspection", response_model=MechanicJobOut)
def inspection(mechanic_id: uuid.UUID, job_id: uuid.UUID, body: InspectionIn, _: Principal = Depends(_self_or_admin),
               db: Session = Depends(get_db)) -> dict:
    """After checking the machine: 'Fault confirmed' orders the held part; 'Different problem' cancels it."""
    return _run(mech.inspect_job, db, mechanic_id, job_id, confirmed=body.confirmed, actual_fault=body.actual_fault)


# ---------- admin ----------

@router.post("/mechanics/{mechanic_id}/suspend", response_model=MechanicMe, dependencies=[Depends(_admin)])
def suspend(mechanic_id: uuid.UUID, db: Session = Depends(get_db)) -> dict:
    """Logins refused at once; future free slots dropped; existing jobs stay."""
    return _run(mech.set_status, db, _run(mech.get_mechanic, db, mechanic_id), "suspend")


@router.post("/mechanics/{mechanic_id}/restore", response_model=MechanicMe, dependencies=[Depends(_admin)])
def restore(mechanic_id: uuid.UUID, db: Session = Depends(get_db)) -> dict:
    return _run(mech.set_status, db, _run(mech.get_mechanic, db, mechanic_id), "restore")


@router.delete("/mechanics/{mechanic_id}", response_model=MechanicMe, dependencies=[Depends(_admin)])
def remove(mechanic_id: uuid.UUID, db: Session = Depends(get_db)) -> dict:
    """Status 'removed': every login signed out, future free slots dropped; existing jobs untouched."""
    return _run(mech.set_status, db, _run(mech.get_mechanic, db, mechanic_id), "remove")


@router.post("/mechanics/{mechanic_id}/reset-code", response_model=ResetCodeOut, dependencies=[Depends(_admin)])
def reset_code(mechanic_id: uuid.UUID, db: Session = Depends(get_db)) -> ResetCodeOut:
    """Support reads this code to the mechanic on a call; it works like an emailed one (15 minutes, once)."""
    code, expires_at = _run(mech.admin_reset_code, db, _run(mech.get_mechanic, db, mechanic_id))
    return ResetCodeOut(code=code, expires_at=expires_at)
