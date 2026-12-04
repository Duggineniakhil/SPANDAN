"""owner languages: 10 Indian languages + English (app/locales)

Revision ID: c3e8f1a2b9d4
Revises: b7d2e91c4f10
Create Date: 2026-12-04 12:00:00
"""
from collections.abc import Sequence

from alembic import op

revision: str = 'c3e8f1a2b9d4'
down_revision: str | None = 'b7d2e91c4f10'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Fixed here (not imported from app.locales): a migration must not change when the app does
NEW = ('en', 'hi', 'kn', 'ta', 'te', 'ml', 'mr', 'bn', 'gu', 'pa', 'or')
OLD = ('kn', 'hi', 'en')


def _check(langs: tuple[str, ...]) -> None:
    op.drop_constraint('language_valid', 'owners', type_='check')
    op.create_check_constraint('language_valid', 'owners', f"language IN ({', '.join(repr(x) for x in langs)})")


def upgrade() -> None:
    _check(NEW)


def downgrade() -> None:
    _check(OLD)
