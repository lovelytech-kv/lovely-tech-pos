"""Invoice template: optional tendered/paid amount on receipts

Revision ID: 0051_receipt_tendered
Revises: 0050_fk_indexes
Create Date: 2026-11-29

Adds the `show_tendered` toggle. Existing templates keep their current output:
the new boolean defaults to false.
"""
from alembic import op

revision = '0051_receipt_tendered'
down_revision = '0050_fk_indexes'
branch_labels = None
depends_on = None


def upgrade() -> None:
    # ADD COLUMN IF NOT EXISTS keeps a partially-applied migration convergent.
    op.execute(
        'ALTER TABLE invoice_templates '
        'ADD COLUMN IF NOT EXISTS show_tendered BOOLEAN NOT NULL DEFAULT false'
    )


def downgrade() -> None:
    op.execute('ALTER TABLE invoice_templates DROP COLUMN IF EXISTS show_tendered')
