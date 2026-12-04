"""owner messages out by WhatsApp/SMS: sent_at, external_id, send_attempts

Revision ID: d5a7c3e9f2b1
Revises: c3e8f1a2b9d4
Create Date: 2026-12-04 16:00:00
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = 'd5a7c3e9f2b1'
down_revision: str | None = 'c3e8f1a2b9d4'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column('messages', sa.Column('sent_at', sa.DateTime(timezone=True), nullable=True))
    op.add_column('messages', sa.Column('external_id', sa.String(64), nullable=True))
    op.add_column('messages', sa.Column('send_attempts', sa.Integer(), server_default='0', nullable=False))


def downgrade() -> None:
    op.drop_column('messages', 'send_attempts')
    op.drop_column('messages', 'external_id')
    op.drop_column('messages', 'sent_at')
