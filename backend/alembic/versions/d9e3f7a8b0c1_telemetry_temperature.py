"""telemetry.temperature_c: motor body temperature from the sensor box's DS18B20 (optional)

Revision ID: d9e3f7a8b0c1
Revises: c8d1e5f6a7b9
Create Date: 2026-12-14 18:00:00
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = 'd9e3f7a8b0c1'
down_revision: str | None = 'c8d1e5f6a7b9'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column('telemetry', sa.Column('temperature_c', sa.Float(), nullable=True))


def downgrade() -> None:
    op.drop_column('telemetry', 'temperature_c')
