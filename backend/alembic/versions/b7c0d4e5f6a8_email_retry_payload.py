"""message_deliveries: payload and last_attempt_at, so a failed email can be retried

Revision ID: b7c0d4e5f6a8
Revises: a6b9c3d4e5f7
Create Date: 2026-12-13 20:00:00
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = 'b7c0d4e5f6a8'
down_revision: str | None = 'a6b9c3d4e5f7'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column('message_deliveries', sa.Column('payload', postgresql.JSONB(), nullable=True))
    op.add_column('message_deliveries', sa.Column('last_attempt_at', sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    op.drop_column('message_deliveries', 'last_attempt_at')
    op.drop_column('message_deliveries', 'payload')
