"""job status 'cancelled': the owner cancelled a booked visit

Revision ID: e5f6a7b8c9d0
Revises: c4d5e6f7a8b9
"""
from collections.abc import Sequence

from alembic import op

revision: str = 'e5f6a7b8c9d0'
down_revision: str | Sequence[str] | None = 'c4d5e6f7a8b9'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.drop_constraint('status_valid', 'jobs', type_='check')
    op.create_check_constraint('status_valid', 'jobs', "status IN ('scheduled', 'done', 'no_show', 'declined', 'cancelled')")


def downgrade() -> None:
    op.execute("UPDATE jobs SET status = 'declined' WHERE status = 'cancelled'")
    op.drop_constraint('status_valid', 'jobs', type_='check')
    op.create_check_constraint('status_valid', 'jobs', "status IN ('scheduled', 'done', 'no_show', 'declined')")
