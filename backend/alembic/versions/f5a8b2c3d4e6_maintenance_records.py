"""maintenance records: owner fixes and mechanic repairs

Revision ID: f5a8b2c3d4e6
Revises: e4f7a1b2c3d5
Create Date: 2026-12-13 15:00:00
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = 'f5a8b2c3d4e6'
down_revision: str | None = 'e4f7a1b2c3d5'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        'maintenance_records',
        sa.Column('id', postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column('machine_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('machines.id'), nullable=False),
        sa.Column('event_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('anomaly_events.id'), nullable=True),
        sa.Column('done_by', sa.String(10), nullable=False),
        sa.Column('problem', sa.String(40), nullable=False),
        sa.Column('description', sa.Text(), nullable=False),
        sa.Column('parts', postgresql.JSONB(), nullable=False),
        sa.Column('cost_inr', sa.Integer(), nullable=True),
        sa.Column('done_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.CheckConstraint("done_by IN ('owner', 'mechanic')", name='done_by_valid'),
        sa.CheckConstraint('cost_inr IS NULL OR cost_inr >= 0', name='cost_valid'),
    )
    op.create_index('ix_maintenance_records_machine_id', 'maintenance_records', ['machine_id'])


def downgrade() -> None:
    op.drop_index('ix_maintenance_records_machine_id', 'maintenance_records')
    op.drop_table('maintenance_records')
