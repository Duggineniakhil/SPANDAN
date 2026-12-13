"""run log: the sensor's own minute log

Revision ID: e4f7a1b2c3d5
Revises: 3d0d497e695d
Create Date: 2026-12-13 12:00:00
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = 'e4f7a1b2c3d5'
down_revision: str | None = '3d0d497e695d'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        'run_log',
        sa.Column('id', postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column('machine_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('machines.id'), nullable=False),
        sa.Column('sensor_id', sa.String(64), nullable=False),
        sa.Column('seq', sa.BigInteger(), nullable=False),
        sa.Column('boot', sa.Integer(), nullable=False),
        sa.Column('uptime_s', sa.BigInteger(), nullable=False),
        sa.Column('ts', sa.DateTime(timezone=True), nullable=True),
        sa.Column('rms_mg', sa.Integer(), nullable=False),
        sa.Column('peak_mg', sa.Integer(), nullable=False),
        sa.Column('running', sa.Boolean(), nullable=False),
        sa.Column('boot_start', sa.Boolean(), nullable=False),
        sa.Column('received_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.UniqueConstraint('machine_id', 'sensor_id', 'seq', name='uq_run_log_seq'),
    )
    op.create_index('ix_run_log_machine_ts', 'run_log', ['machine_id', 'ts'])


def downgrade() -> None:
    op.drop_index('ix_run_log_machine_ts', 'run_log')
    op.drop_table('run_log')
