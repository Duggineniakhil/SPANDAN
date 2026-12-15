"""learned normal stored on the machine; mechanic reply deadline on jobs

Revision ID: a2b3c4d5e6f7
Revises: d1e2f3a4b5c6
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision: str = 'a2b3c4d5e6f7'
down_revision: str | Sequence[str] | None = 'd1e2f3a4b5c6'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column('machines', sa.Column('baseline_model', JSONB(), nullable=True))
    op.add_column('jobs', sa.Column('reply_by', sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    op.drop_column('jobs', 'reply_by')
    op.drop_column('machines', 'baseline_model')
