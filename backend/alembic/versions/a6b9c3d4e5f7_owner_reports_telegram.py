"""owner reports, Telegram link, email/Telegram deliveries

Revision ID: a6b9c3d4e5f7
Revises: f5a8b2c3d4e6
Create Date: 2026-12-13 18:00:00
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = 'a6b9c3d4e5f7'
down_revision: str | None = 'f5a8b2c3d4e6'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column('owners', sa.Column('email', sa.String(254), nullable=True))
    op.add_column('owners', sa.Column('telegram_chat_id', sa.BigInteger(), nullable=True))
    op.add_column('owners', sa.Column('report_frequency', sa.String(8), nullable=False, server_default='weekly'))
    op.create_unique_constraint('uq_owners_telegram_chat_id', 'owners', ['telegram_chat_id'])
    op.create_check_constraint('report_frequency_valid', 'owners',
                               "report_frequency IN ('off', 'daily', 'weekly', 'monthly')")
    op.create_table(
        'telegram_links',
        sa.Column('code', sa.String(32), primary_key=True),
        sa.Column('owner_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('owners.id'), nullable=False),
        sa.Column('expires_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('used_at', sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index('ix_telegram_links_owner_id', 'telegram_links', ['owner_id'])
    op.create_table(
        'message_deliveries',
        sa.Column('id', postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column('message_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('messages.id'), nullable=False),
        sa.Column('channel', sa.String(10), nullable=False),
        sa.Column('sent_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('external_id', sa.String(64), nullable=True),
        sa.Column('attempts', sa.Integer(), nullable=False, server_default='0'),
        sa.Column('error', sa.Text(), nullable=True),
        sa.UniqueConstraint('message_id', 'channel', name='uq_delivery_message_channel'),
        sa.CheckConstraint("channel IN ('telegram', 'email')", name='channel_valid'),
    )
    op.create_index('ix_message_deliveries_message_id', 'message_deliveries', ['message_id'])
    op.create_table(
        'reports',
        sa.Column('id', postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column('owner_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('owners.id'), nullable=False),
        sa.Column('period', sa.String(8), nullable=False),
        sa.Column('start_date', sa.Date(), nullable=False),
        sa.Column('end_date', sa.Date(), nullable=False),
        sa.Column('data', postgresql.JSONB(), nullable=False),
        sa.Column('message_id', postgresql.UUID(as_uuid=True), sa.ForeignKey('messages.id'), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.UniqueConstraint('owner_id', 'period', 'start_date', name='uq_report_owner_period_start'),
        sa.CheckConstraint("period IN ('daily', 'weekly', 'monthly')", name='period_valid'),
    )
    op.create_index('ix_reports_owner_id', 'reports', ['owner_id'])


def downgrade() -> None:
    op.drop_table('reports')
    op.drop_table('message_deliveries')
    op.drop_table('telegram_links')
    op.drop_constraint('report_frequency_valid', 'owners')
    op.drop_constraint('uq_owners_telegram_chat_id', 'owners')
    op.drop_column('owners', 'report_frequency')
    op.drop_column('owners', 'telegram_chat_id')
    op.drop_column('owners', 'email')
