"""Mechanic matching: rules and arithmetic, no LLM.

Hard filters (a mechanic who fails one is not offered):
  active and available; has the fault's skill (none needed for an unclear cause); the mill is inside the
  mechanic's radius_km (skipped when either location is unknown); a free slot before the repair deadline
  (inside the owner's idle hours when one exists); the visit rate within the budget, when one is given.
Score 0-100 = the weighted sum below. Ratings use a Bayesian average: a new mechanic, or one with a
single review, sits near PRIOR_STARS until enough owners have rated them, so 1 five-star review can't beat
4.6 stars from 30 repairs.
"""
import uuid
from datetime import datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.agent.tools import FAULT_SKILL, MIN_LEAD, _in_idle_window, _km
from app.models import AnomalyEvent, Diagnosis, Machine, Mechanic, MechanicSlot, Owner
from app.sim.seed import IST

# Weights (sum to 100)
W_RATING = 35       # Bayesian star average
W_DISTANCE = 20     # nearer is better (relative to the mechanic's own radius)
W_EARLY = 20        # earlier free slot is better (relative to the deadline, or a week)
W_PRICE = 15        # cheaper visit is better (cheapest candidate 1, dearest 0)
W_RELIABLE = 10     # share of jobs accepted rather than declined
PRIOR_STARS = 4.0   # what we assume about a mechanic before ratings arrive
PRIOR_WEIGHT = 5    # ...worth this many reviews
PRIOR_RELIABLE = 0.9
PRIOR_RELIABLE_WEIGHT = 3
NO_DEADLINE_HORIZON = timedelta(days=7)
UNKNOWN_DISTANCE = 0.5  # distance part when a location is missing


def bayes_stars(avg: float | None, n: int) -> float:
    return (PRIOR_STARS * PRIOR_WEIGHT + (avg or 0) * n) / (PRIOR_WEIGHT + n)


def reachable(owner: Owner, m: Mechanic) -> bool:
    """Active, available, and the mill is inside the mechanic's radius (unknown location: yes)."""
    if m.status != "active" or not m.available:
        return False
    d = _km(owner.lat, owner.lng, m.lat, m.lng)
    return d is None or d <= m.radius_km


def declined_for(db: Session, event_id) -> set:
    """Mechanics who declined, or did not come to, a job for this alert: a new plan never books them again for it."""
    from app.models import Job, Plan
    return set(db.scalars(select(Job.mechanic_id).join(Plan, Job.plan_id == Plan.id)
                          .where(Plan.event_id == event_id, Job.status.in_(("declined", "no_show")))))


def rank(db: Session, event: AnomalyEvent, owner: Owner, skill: str | None, deadline: datetime | None,
         budget_inr: int | None, now: datetime, *, earliest: datetime | None = None) -> list[dict]:
    """Candidates for this event, best first. `earliest`: no slot before this (e.g. the part arrives later).
    `event` keeps the call tied to one alert (slots held for it are not free, so they are not offered)."""
    from app.mechanics import mechanic_stats  # app.mechanics imports the agent tools too

    declined = declined_for(db, event.id)
    mechs = [m for m in db.scalars(select(Mechanic).where(Mechanic.status == "active", Mechanic.available.is_(True)))
             if m.id not in declined and (not skill or skill in (m.skills or [])) and reachable(owner, m)
             and (budget_inr is None or m.rate_inr <= budget_inr)]
    if not mechs:
        return []
    start_from = max(earliest or now, now + MIN_LEAD)
    stmt = (select(MechanicSlot).where(MechanicSlot.mechanic_id.in_([m.id for m in mechs]),
                                       MechanicSlot.status == "free", MechanicSlot.start_at >= start_from)
            .order_by(MechanicSlot.start_at))
    if deadline:
        stmt = stmt.where(MechanicSlot.start_at <= deadline)
    slots: dict[uuid.UUID, list[MechanicSlot]] = {}
    for s in db.scalars(stmt):
        slots.setdefault(s.mechanic_id, []).append(s)
    stats = mechanic_stats(db, [m.id for m in mechs])
    horizon = (deadline - now) if deadline and deadline > now else NO_DEADLINE_HORIZON
    priced = [m.rate_inr for m in mechs if slots.get(m.id)]
    low, high = min(priced, default=0), max(priced, default=0)

    out = []
    for m in mechs:
        free = slots.get(m.id)
        if not free:
            continue
        idle = [s for s in free if _in_idle_window(owner, s.start_at, s.end_at)]
        slot = (idle or free)[0]
        st = stats.get(m.id, {})
        n, avg = st.get("rating_count", 0), st.get("rating_avg")
        accepted, declined = st.get("accepted", 0), st.get("declined", 0)
        dist = _km(owner.lat, owner.lng, m.lat, m.lng)
        parts = {
            "rating": (bayes_stars(avg, n) - 1) / 4,
            "distance": UNKNOWN_DISTANCE if dist is None else max(0.0, 1 - dist / max(m.radius_km, 1)),
            "early": max(0.0, 1 - (slot.start_at - now) / horizon),
            "price": (high - m.rate_inr) / (high - low) if high > low else 1.0,  # cheapest 1, dearest 0
            "reliable": (PRIOR_RELIABLE * PRIOR_RELIABLE_WEIGHT + accepted) / (PRIOR_RELIABLE_WEIGHT + accepted + declined),
        }
        score = (W_RATING * parts["rating"] + W_DISTANCE * parts["distance"] + W_EARLY * parts["early"]
                 + W_PRICE * parts["price"] + W_RELIABLE * parts["reliable"])
        reasons = []
        if skill:
            reasons.append(f"Has the {skill} skill")
        if dist is not None:
            reasons.append(f"{dist} km away")
        reasons.append(f"{avg:.1f} stars from {n} repair{'s' if n != 1 else ''}" if n else "New mechanic, no ratings yet")
        reasons.append(f"Earliest free: {slot.start_at.astimezone(IST):%a %H:%M}"
                       + ("" if idle or not owner.idle_windows else " (during working hours)"))
        reasons.append(f"₹{m.rate_inr} a visit")
        if declined:
            reasons.append(f"Declined {declined} of {accepted + declined} jobs")
        out.append({"mechanic_id": m.id, "name": m.name, "score": max(0, min(100, round(score))),
                    "rating_avg": avg, "rating_count": n, "distance_km": dist, "slot_id": slot.id,
                    "slot_start": slot.start_at, "rate_inr": m.rate_inr, "reasons": reasons})
    out.sort(key=lambda c: (-c["score"], c["slot_start"], c["rate_inr"]))
    return out


def rank_for_event(db: Session, event: AnomalyEvent, now: datetime) -> list[dict]:
    """The event's own skill (from the latest diagnosis), deadline (earliest predicted failure) and the owner's
    spending limit as the budget."""
    owner = db.get(Owner, db.get(Machine, event.machine_id).owner_id)
    diag = db.scalars(select(Diagnosis).where(Diagnosis.event_id == event.id)
                      .order_by(Diagnosis.created_at.desc())).first()
    fault = diag.faults[0]["fault"] if diag and diag.faults else None
    deadline = now + timedelta(days=diag.rul_days_low) if diag and diag.rul_days_low is not None else None
    return rank(db, event, owner, FAULT_SKILL.get(fault), deadline, owner.spending_limit_inr, now)
