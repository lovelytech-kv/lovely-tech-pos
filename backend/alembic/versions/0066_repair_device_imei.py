"""Add an optional device IMEI/serial to repair jobs.

Revision ID: 0066_repair_device_imei
Revises: 0065_day_session_unique
Create Date: 2026-12-16

Chunk 5 — repair-side IMEI.

Historically the repair form wrote ``IMEI/Serial: <value>`` into
``repairs.special_note`` as free text.  That workaround stays valid for old
repairs (nothing is migrated, rewritten or deleted); new repairs may store the
IMEI in its own optional column so it can be searched and printed reliably.

``device_imei`` is nullable and additive only.  Downgrade removes the column
and nothing else.
"""
from alembic import op

revision = '0066_repair_device_imei'
down_revision = '0065_day_session_unique'
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Optional by design (boss decision): "if needed, type and save".
    # IF NOT EXISTS keeps a partially applied database convergent.
    op.execute(
        'ALTER TABLE repairs '
        'ADD COLUMN IF NOT EXISTS device_imei VARCHAR(100) NULL'
    )


def downgrade() -> None:
    op.execute('ALTER TABLE repairs DROP COLUMN IF EXISTS device_imei')
