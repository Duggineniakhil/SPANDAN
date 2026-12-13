"""jobs.part_status and jobs.checked_fault: the part is ordered only after the mechanic confirms the fault

Revision ID: c8d1e5f6a7b9
Revises: b7c0d4e5f6a8
Create Date: 2026-12-14 10:00:00
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = 'c8d1e5f6a7b9'
down_revision: str | None = 'b7c0d4e5f6a8'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column('jobs', sa.Column('part_status', sa.String(10), nullable=True))
    op.add_column('jobs', sa.Column('checked_fault', sa.String(40), nullable=True))
    op.create_check_constraint('part_status_valid', 'jobs', "part_status IN ('on_hold', 'ordered', 'cancelled')")


def downgrade() -> None:
    op.drop_constraint('part_status_valid', 'jobs', type_='check')
    op.drop_column('jobs', 'checked_fault')
    op.drop_column('jobs', 'part_status')
