"""pairing codes: add a second phone to an owner

Revision ID: d9e2f3a4b5c6
Revises: c8d1e5f6a7b9
"""
from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = 'd9e2f3a4b5c6'
down_revision: str | None = 'c8d1e5f6a7b9'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        'pairing_codes',
        sa.Column('code_hash', sa.String(64), primary_key=True),
        sa.Column('owner_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('owners.id'), nullable=False),
        sa.Column('expires_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('used_at', sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index('ix_pairing_codes_owner_id', 'pairing_codes', ['owner_id'])


def downgrade() -> None:
    op.drop_table('pairing_codes')
