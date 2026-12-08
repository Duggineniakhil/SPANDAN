"""jobs.accepted_at: when the booked mechanic confirmed the job (mechanic screen)

Revision ID: d5a1c7e3f2b8
Revises: c3e8f1a2b9d4
Create Date: 2026-12-09 12:00:00
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = 'd5a1c7e3f2b8'
down_revision: str | None = 'c3e8f1a2b9d4'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column('jobs', sa.Column('accepted_at', sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    op.drop_column('jobs', 'accepted_at')
