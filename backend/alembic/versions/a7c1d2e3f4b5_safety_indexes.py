"""safety indexes: one job per plan, one open alert per machine, one live plan per alert

Revision ID: a7c1d2e3f4b5
Revises: f0a1b2c3d4e5
"""
from collections.abc import Sequence

from alembic import op

revision: str = 'a7c1d2e3f4b5'
down_revision: str | Sequence[str] | None = 'f0a1b2c3d4e5'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.drop_index("ix_jobs_plan_id", "jobs")  # the unique index below serves the same lookups
    op.create_index("uq_jobs_plan", "jobs", ["plan_id"], unique=True)
    op.create_index("uq_events_one_open_per_machine", "anomaly_events", ["machine_id"], unique=True,
                    postgresql_where="status IN ('open', 'diagnosed', 'planned')")
    op.create_index("uq_plans_one_live_per_event", "plans", ["event_id"], unique=True,
                    postgresql_where="state IN ('draft', 'pending', 'approved')")


def downgrade() -> None:
    op.drop_index("uq_plans_one_live_per_event", "plans")
    op.drop_index("uq_events_one_open_per_machine", "anomaly_events")
    op.drop_index("uq_jobs_plan", "jobs")
    op.create_index("ix_jobs_plan_id", "jobs", ["plan_id"])
