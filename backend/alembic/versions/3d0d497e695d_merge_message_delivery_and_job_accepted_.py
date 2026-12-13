"""merge message delivery and job accepted_at

Revision ID: 3d0d497e695d
Revises: d5a1c7e3f2b8, d5a7c3e9f2b1
Create Date: 2026-12-13 16:04:07.531323
"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op


revision: str = '3d0d497e695d'
down_revision: str | Sequence[str] | None = ('d5a1c7e3f2b8', 'd5a7c3e9f2b1')
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
