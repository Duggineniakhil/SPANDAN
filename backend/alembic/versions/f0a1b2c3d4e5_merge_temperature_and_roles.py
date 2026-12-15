"""merge: telemetry temperature (main) and pairing codes / device roles (yokshith)

Revision ID: f0a1b2c3d4e5
Revises: d9e3f7a8b0c1, e1f2a3b4c5d7
"""
from collections.abc import Sequence

revision: str = 'f0a1b2c3d4e5'
down_revision: str | Sequence[str] | None = ('d9e3f7a8b0c1', 'e1f2a3b4c5d7')
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
