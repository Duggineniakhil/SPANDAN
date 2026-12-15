"""device roles: the Setup phone is main, phones joined with a code are members

Revision ID: e1f2a3b4c5d7
Revises: d9e2f3a4b5c6
"""
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = 'e1f2a3b4c5d7'
down_revision: str | None = 'd9e2f3a4b5c6'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column('devices', sa.Column('role', sa.String(10), nullable=False, server_default='main'))
    op.create_check_constraint('role_valid', 'devices', "role IN ('main', 'member')")
    op.add_column('pairing_codes', sa.Column('role', sa.String(10), nullable=False, server_default='member'))


def downgrade() -> None:
    op.drop_column('pairing_codes', 'role')
    op.drop_constraint('role_valid', 'devices')
    op.drop_column('devices', 'role')
