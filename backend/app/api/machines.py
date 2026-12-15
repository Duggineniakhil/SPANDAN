import uuid
from datetime import UTC, datetime

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, status
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.analytics.worker import store_windows
from app.approval.messages import notify_owner
from app.audit import audit
from app.config import get_settings
from app.db import get_db
from app.events import plan_in_background, rediagnose_if_unclear
from app.models import AnomalyEvent, Job, Machine, Owner, Plan, RawWindow, RunLogRecord, Telemetry
from app.security import Principal, authorize
from app.schemas import BaselineComplete, MachineCreate, MachineOut, MachineUpdate, RawWindowsIn, RawWindowsOut, SensorKey

router = APIRouter(prefix="/machines", tags=["machines"])

# States from which a (new) baseline may start: first setup, or after a repair.
BASELINE_START_FROM = {"setup", "monitoring", "maintenance"}


def _get_machine(db: Session, machine_id: uuid.UUID, *, lock: bool = False) -> Machine:
    stmt = select(Machine).where(Machine.id == machine_id)
    if lock:
        stmt = stmt.with_for_update()
    machine = db.scalars(stmt).first()
    if machine is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Machine not found")
    return machine


def ensure_active(machine: Machine) -> None:
    if machine.removed_at is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "This machine was removed")


def _refuse_if_repair_live(db: Session, machine: Machine) -> None:
    live = db.scalar(select(Plan.id).join(AnomalyEvent, AnomalyEvent.id == Plan.event_id)
                     .where(AnomalyEvent.machine_id == machine.id, Plan.state.in_(("draft", "pending", "approved"))).limit(1))
    booked = db.scalar(select(Job.id).join(Plan, Plan.id == Job.plan_id).join(AnomalyEvent, AnomalyEvent.id == Plan.event_id)
                       .where(AnomalyEvent.machine_id == machine.id, Job.status == "scheduled").limit(1))
    if live or booked:
        raise HTTPException(status.HTTP_409_CONFLICT, "A repair is in progress. Cancel the plan or finish the visit first.")


def _close_open_alerts(db: Session, machine: Machine) -> list[AnomalyEvent]:
    """Callers have already refused while a plan is live or a visit is booked."""
    closed = list(db.scalars(select(AnomalyEvent).where(AnomalyEvent.machine_id == machine.id,
                                                        AnomalyEvent.status.in_(("open", "diagnosed", "planned")))))
    for e in closed:
        e.status = "resolved"
    return closed


@router.post("", response_model=MachineOut, status_code=status.HTTP_201_CREATED)
def create_machine(body: MachineCreate, db: Session = Depends(get_db)) -> Machine:
    if db.get(Owner, body.owner_id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Owner not found")
    machine = Machine(**body.model_dump())
    db.add(machine)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, "This sensor is already paired with another machine")
    audit(db, actor="operator", action="machine_registered", entity="machine", entity_id=machine.id,
          details={"owner_id": str(machine.owner_id), "sensor_id": machine.sensor_id})
    db.commit()
    return machine


@router.get("", response_model=list[MachineOut])
def list_machines(owner_id: uuid.UUID, include_removed: bool = False, db: Session = Depends(get_db),
                  who: Principal = Depends(authorize)) -> list[Machine]:
    stmt = select(Machine).where(Machine.owner_id == owner_id).order_by(Machine.created_at)
    if not (include_removed and who.admin):  # only admin may see removed machines
        stmt = stmt.where(Machine.removed_at.is_(None))
    return list(db.scalars(stmt))


@router.post("/{machine_id}/remove", response_model=MachineOut)
def remove_machine(machine_id: uuid.UUID, db: Session = Depends(get_db)) -> Machine:
    """Main phone or admin. Hides the machine; all its data is kept. Admin can restore it."""
    machine = _get_machine(db, machine_id, lock=True)
    if machine.removed_at is None:
        _refuse_if_repair_live(db, machine)
        machine.removed_at = datetime.now(UTC)
        closed = _close_open_alerts(db, machine)
        audit(db, actor="owner", action="machine_removed", entity="machine", entity_id=machine.id,
              details={"alerts_closed": len(closed)})
        db.commit()
    return machine


@router.post("/{machine_id}/restore", response_model=MachineOut)
def restore_machine(machine_id: uuid.UUID, db: Session = Depends(get_db)) -> Machine:
    """Admin only (security.ADMIN_ONLY)."""
    machine = _get_machine(db, machine_id, lock=True)
    if machine.removed_at is not None:
        machine.removed_at = None
        audit(db, actor="operator", action="machine_restored", entity="machine", entity_id=machine.id, details={})
        db.commit()
    return machine


@router.post("/{machine_id}/reset", response_model=MachineOut)
def reset_machine(machine_id: uuid.UUID, db: Session = Depends(get_db)) -> Machine:
    """Main phone or admin. Wipes readings and the learned normal; repair history (plans, jobs, ratings,
    maintenance records, messages) is kept. Open alerts with no live plan or booked visit are closed."""
    machine = _get_machine(db, machine_id, lock=True)
    ensure_active(machine)
    _refuse_if_repair_live(db, machine)
    closed = _close_open_alerts(db, machine)
    counts = {t.__tablename__: db.execute(delete(t).where(t.machine_id == machine.id)).rowcount
              for t in (Telemetry, RawWindow, RunLogRecord)}
    machine.baseline_model = machine.anomaly_threshold = machine.threshold_base = machine.model_version = None
    machine.baseline_started_at = machine.baseline_done_at = None
    machine.state = "setup"
    audit(db, actor="owner", action="machine_reset", entity="machine", entity_id=machine.id,
          details={"deleted": counts, "alerts_closed": len(closed)})
    db.commit()
    return machine


@router.get("/{machine_id}", response_model=MachineOut)
def get_machine(machine_id: uuid.UUID, db: Session = Depends(get_db)) -> Machine:
    return _get_machine(db, machine_id)


@router.patch("/{machine_id}", response_model=MachineOut)
def update_machine(machine_id: uuid.UUID, body: MachineUpdate, db: Session = Depends(get_db)) -> Machine:
    """Name, motor speed, bearing. Speed and bearing feed the diagnosis, so changes are audited."""
    machine = _get_machine(db, machine_id)
    ensure_active(machine)
    changes = body.model_dump(exclude_unset=True)
    changes = {k: v for k, v in changes.items() if v is not None or k == "bearing_model"}
    if changes:
        before = {k: getattr(machine, k) for k in changes}
        for k, v in changes.items():
            setattr(machine, k, v)
        audit(db, actor="owner", action="machine_updated", entity="machine", entity_id=machine.id,
              details={"before": before, "after": changes})
        db.commit()
    return machine


@router.get("/{machine_id}/sensor-key", response_model=SensorKey)
def get_sensor_key(machine_id: uuid.UUID, db: Session = Depends(get_db)) -> SensorKey:
    """The key that unlocks this machine's sensor box over Bluetooth. Any of the owner's phones may read it."""
    machine = _get_machine(db, machine_id)
    if machine.sensor_key is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No sensor key set")
    return SensorKey(key=machine.sensor_key)


@router.put("/{machine_id}/sensor-key")
def set_sensor_key(machine_id: uuid.UUID, body: SensorKey, db: Session = Depends(get_db)) -> dict[str, bool]:
    """Main phone or admin (member phones are refused by the default auth). The key is never audited."""
    machine = _get_machine(db, machine_id, lock=True)
    ensure_active(machine)
    machine.sensor_key = body.key
    audit(db, actor="owner", action="sensor_key_set", entity="machine", entity_id=machine.id, details={})
    db.commit()
    return {"ok": True}


@router.get("/{machine_id}/baseline")
def get_baseline(machine_id: uuid.UUID, db: Session = Depends(get_db)) -> dict:
    """The learned normal the phone stored (any of the owner's phones may read it)."""
    machine = _get_machine(db, machine_id)
    return {"baseline_model": machine.baseline_model, "anomaly_threshold": machine.anomaly_threshold,
            "baseline_done_at": machine.baseline_done_at}


@router.post("/{machine_id}/baseline/start", response_model=MachineOut)
def start_baseline(machine_id: uuid.UUID, db: Session = Depends(get_db)) -> Machine:
    machine = _get_machine(db, machine_id, lock=True)
    ensure_active(machine)
    if machine.state not in BASELINE_START_FROM:
        raise HTTPException(status.HTTP_409_CONFLICT, f"Cannot start baseline while machine is '{machine.state}'")
    previous = machine.state
    machine.state = "baseline"
    machine.baseline_started_at = datetime.now(UTC)
    machine.baseline_done_at = None
    machine.baseline_model = None
    audit(db, actor="operator", action="baseline_started", entity="machine", entity_id=machine.id,
          details={"from_state": previous})
    db.commit()
    return machine


@router.post("/{machine_id}/baseline/complete", response_model=MachineOut)
def complete_baseline(machine_id: uuid.UUID, body: BaselineComplete, db: Session = Depends(get_db)) -> Machine:
    machine = _get_machine(db, machine_id, lock=True)
    ensure_active(machine)
    if machine.state != "baseline":
        raise HTTPException(status.HTTP_409_CONFLICT, "Machine is not in baseline")
    machine.state = "monitoring"
    machine.anomaly_threshold = machine.threshold_base = body.anomaly_threshold
    machine.model_version = body.model_version
    machine.baseline_done_at = datetime.now(UTC)
    machine.baseline_model = body.baseline
    audit(db, actor="device", action="baseline_completed", entity="machine", entity_id=machine.id,
          details={**body.model_dump(exclude={"baseline"}), "has_baseline": body.baseline is not None})
    owner = db.get(Owner, machine.owner_id)
    if owner is not None:  # tell the owner learning is done and watching starts
        notify_owner(db, owner, "learning_done", machine=machine.name)
    db.commit()
    return machine


@router.post("/{machine_id}/windows", response_model=RawWindowsOut, status_code=status.HTTP_201_CREATED)
def upload_windows(machine_id: uuid.UUID, body: RawWindowsIn, background: BackgroundTasks,
                   db: Session = Depends(get_db)) -> RawWindowsOut:
    """Up to 3 raw radial-axis windows (g): a few from the baseline, and the last ones before an alert
    (send these before the alert's readings and `POST /events/anomaly`). Used for diagnosis.
    While an alert stays active, send fresh alert windows every few readings: if the cause was still
    unclear, the cloud diagnoses again, and plans the repair once the fault is clear."""
    machine = _get_machine(db, machine_id)
    ensure_active(machine)
    n = store_windows(db, machine, body.kind, body.ts, body.fs, body.rpm, body.windows)
    audit(db, actor="device", action="raw_windows_uploaded", entity="machine", entity_id=machine.id,
          details={"kind": body.kind, "count": n, "fs": body.fs, "samples": len(body.windows[0])})
    event = rediagnose_if_unclear(db, machine) if body.kind == "alert" else None
    db.commit()
    if event is not None and get_settings().agent_auto_plan:
        background.add_task(plan_in_background, event.id)
    return RawWindowsOut(stored=n, rediagnosed=event is not None)
