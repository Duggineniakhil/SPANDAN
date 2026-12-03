"""devices: per-device tokens

Revision ID: b7d2e91c4f10
Revises: a5b8ce8c64d9
Create Date: 2026-12-03 14:30:00
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = 'b7d2e91c4f10'
down_revision: str | None = 'a5b8ce8c64d9'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        'devices',
        sa.Column('id', postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column('owner_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('owners.id'), nullable=False),
        sa.Column('name', sa.String(60), nullable=False),
        sa.Column('token_hash', sa.String(64), nullable=False, unique=True),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column('revoked_at', sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index('ix_devices_owner_id', 'devices', ['owner_id'])


def downgrade() -> None:
    op.drop_index('ix_devices_owner_id', 'devices')
    op.drop_table('devices')
