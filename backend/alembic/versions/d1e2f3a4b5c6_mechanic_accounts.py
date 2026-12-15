"""mechanic accounts: email + password login, tokens in devices, reset codes, ratings, declined jobs

Revision ID: d1e2f3a4b5c6
Revises: c9e3f4a5b6d7
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import ARRAY, JSONB, UUID

revision: str = 'd1e2f3a4b5c6'
down_revision: str | Sequence[str] | None = 'c9e3f4a5b6d7'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TAGS = "'on_time', 'fair_price', 'explained_well', 'clean_work', 'late', 'overcharged'"


def upgrade() -> None:
    op.add_column('mechanics', sa.Column('email', sa.String(254), nullable=True))
    op.add_column('mechanics', sa.Column('password_hash', sa.String(200), nullable=True))
    op.add_column('mechanics', sa.Column('area', sa.String(120), nullable=True))
    op.add_column('mechanics', sa.Column('radius_km', sa.Integer(), nullable=False, server_default='10'))
    op.add_column('mechanics', sa.Column('hours', JSONB(), nullable=True))
    op.add_column('mechanics', sa.Column('available', sa.Boolean(), nullable=False, server_default=sa.text('true')))
    op.add_column('mechanics', sa.Column('status', sa.String(10), nullable=False, server_default='active'))
    op.add_column('mechanics', sa.Column('failed_logins', sa.Integer(), nullable=False, server_default='0'))
    op.add_column('mechanics', sa.Column('locked_until', sa.DateTime(timezone=True), nullable=True))
    op.add_column('mechanics', sa.Column('created_at', sa.DateTime(timezone=True), nullable=False,
                                         server_default=sa.func.now()))
    op.create_unique_constraint('mechanics_email_key', 'mechanics', ['email'])
    op.create_check_constraint('status_valid', 'mechanics', "status IN ('active', 'suspended', 'removed')")

    op.alter_column('devices', 'owner_id', nullable=True)
    op.add_column('devices', sa.Column('mechanic_id', UUID(as_uuid=True), sa.ForeignKey('mechanics.id'), nullable=True))
    op.create_index('ix_devices_mechanic_id', 'devices', ['mechanic_id'])
    op.drop_constraint('role_valid', 'devices', type_='check')
    op.create_check_constraint('role_valid', 'devices', "role IN ('main', 'member', 'mechanic')")
    op.create_check_constraint('one_holder', 'devices', "(owner_id IS NULL) <> (mechanic_id IS NULL) "
                                                         "AND (mechanic_id IS NULL) = (role <> 'mechanic')")

    op.drop_constraint('status_valid', 'jobs', type_='check')
    op.create_check_constraint('status_valid', 'jobs', "status IN ('scheduled', 'done', 'no_show', 'declined')")

    op.create_table(
        'mechanic_reset_codes',
        sa.Column('id', UUID(as_uuid=True), primary_key=True),
        sa.Column('mechanic_id', UUID(as_uuid=True), sa.ForeignKey('mechanics.id'), nullable=False),
        sa.Column('code_hash', sa.String(64), nullable=False),
        sa.Column('expires_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('used_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('tries', sa.Integer(), nullable=False, server_default='0'),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
    )
    op.create_index('ix_mechanic_reset_codes_mechanic_id', 'mechanic_reset_codes', ['mechanic_id'])

    op.create_table(
        'mechanic_ratings',
        sa.Column('id', UUID(as_uuid=True), primary_key=True),
        sa.Column('job_id', UUID(as_uuid=True), sa.ForeignKey('jobs.id'), nullable=False, unique=True),
        sa.Column('mechanic_id', UUID(as_uuid=True), sa.ForeignKey('mechanics.id'), nullable=False),
        sa.Column('owner_id', UUID(as_uuid=True), sa.ForeignKey('owners.id'), nullable=False),
        sa.Column('stars', sa.Integer(), nullable=False),
        sa.Column('tags', ARRAY(sa.String(20)), nullable=False, server_default='{}'),
        sa.Column('note', sa.Text(), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.CheckConstraint('stars BETWEEN 1 AND 5', name='stars_valid'),
        sa.CheckConstraint(f'tags <@ ARRAY[{TAGS}]::varchar[]', name='tags_valid'),
        sa.CheckConstraint('note IS NULL OR length(note) <= 500', name='note_valid'),
    )
    op.create_index('ix_mechanic_ratings_mechanic_id', 'mechanic_ratings', ['mechanic_id'])


def downgrade() -> None:
    op.drop_table('mechanic_ratings')
    op.drop_table('mechanic_reset_codes')
    op.execute("UPDATE jobs SET status = 'no_show' WHERE status = 'declined'")
    op.drop_constraint('status_valid', 'jobs', type_='check')
    op.create_check_constraint('status_valid', 'jobs', "status IN ('scheduled', 'done', 'no_show')")
    op.drop_constraint('one_holder', 'devices', type_='check')
    op.execute("DELETE FROM devices WHERE mechanic_id IS NOT NULL")
    op.drop_constraint('role_valid', 'devices', type_='check')
    op.create_check_constraint('role_valid', 'devices', "role IN ('main', 'member')")
    op.drop_index('ix_devices_mechanic_id', 'devices')
    op.drop_column('devices', 'mechanic_id')
    op.alter_column('devices', 'owner_id', nullable=False)
    op.drop_constraint('status_valid', 'mechanics', type_='check')
    op.drop_constraint('mechanics_email_key', 'mechanics', type_='unique')
    for col in ('created_at', 'locked_until', 'failed_logins', 'status', 'available', 'hours', 'radius_km', 'area',
                'password_hash', 'email'):
        op.drop_column('mechanics', col)
