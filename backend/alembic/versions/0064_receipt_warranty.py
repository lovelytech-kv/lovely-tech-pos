"""Receipt warranty details toggle.

Revision ID: 0064_receipt_warranty
Revises: 0063_chunk43_other_income_drawer
Create Date: 2026-12-12

Chunk 45 — per-line warranty information on receipts.

``show_warranty_info`` already exists (migration 0048) and controls the
free-text warranty terms block in the footer.  This migration adds the
separate ``show_warranty_details`` flag used by the receipt builder to print
``Warranty: <duration> (<expiry date>)`` under each covered sale line.

The legacy column is added defensively with ``IF NOT EXISTS`` so databases
that skipped an earlier migration converge without manual intervention.
"""
from alembic import op

revision = '0064_receipt_warranty'
down_revision = '0063_chunk43_other_income_drawer'
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Existing installs already have this column from 0048; IF NOT EXISTS makes
    # the migration safe to re-run on a partially applied database.
    op.execute(
        'ALTER TABLE invoice_templates '
        'ADD COLUMN IF NOT EXISTS show_warranty_info BOOLEAN NOT NULL DEFAULT true'
    )
    # New in chunk 45: print the sold item's warranty duration/expiry under the
    # item description.  Disabled by default so existing receipts are unchanged.
    op.execute(
        'ALTER TABLE invoice_templates '
        'ADD COLUMN IF NOT EXISTS show_warranty_details BOOLEAN NOT NULL DEFAULT false'
    )


def downgrade() -> None:
    op.execute(
        'ALTER TABLE invoice_templates DROP COLUMN IF EXISTS show_warranty_details'
    )
