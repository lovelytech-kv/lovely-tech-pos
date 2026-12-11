"""Chunk 43 — Other Income can optionally post to the cash drawer.

Revision ID: 0063_chunk43_other_income_drawer
Revises: 0062_chunk42_ui_logic
Create Date: 2026-12-11

``other_income.deduct_from_drawer`` mirrors ``expenses.deduct_from_drawer``:
an approved CASH other-income entry always increases Cash In Hands, but only
posts a ``DRAWER_IN`` movement when this flag is true.  Every statement is
idempotent and no existing data is changed (the column defaults to FALSE).
"""
import sqlalchemy as sa
from alembic import op

revision = '0063_chunk43_other_income_drawer'
down_revision = '0062_chunk42_ui_logic'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        'ALTER TABLE other_income ADD COLUMN IF NOT EXISTS '
        'deduct_from_drawer BOOLEAN NOT NULL DEFAULT FALSE'
    )


def downgrade() -> None:
    op.execute('ALTER TABLE other_income DROP COLUMN IF EXISTS deduct_from_drawer')
