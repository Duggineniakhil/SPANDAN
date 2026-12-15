"""sensor key: locks a machine's sensor box (Bluetooth) to the owner's phones

Revision ID: c9e3f4a5b6d7
Revises: a7c1d2e3f4b5
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = 'c9e3f4a5b6d7'
down_revision: str | Sequence[str] | None = 'a7c1d2e3f4b5'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("machines", sa.Column("sensor_key", sa.String(32), nullable=True))


def downgrade() -> None:
    op.drop_column("machines", "sensor_key")
