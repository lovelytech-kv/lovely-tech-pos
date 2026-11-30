"""Invoice template: optional balance line on receipts

Revision ID: 0052_invoice_show_balance
Revises: 0051_receipt_tendered
Create Date: 2026-11-29

Adds the independent `show_balance` toggle. Existing templates keep their
current output: the new boolean defaults to false.
"""
from alembic import op

revision = '0052_invoice_show_balance'
down_revision = '0051_receipt_tendered'
branch_labels = None
depends_on = None


def upgrade() -> None:
    # ADD COLUMN IF NOT EXISTS keeps a partially-applied migration convergent.
    op.execute(
        'ALTER TABLE invoice_templates '
        'ADD COLUMN IF NOT EXISTS show_balance BOOLEAN NOT NULL DEFAULT false'
    )


def downgrade() -> None:
    op.execute('ALTER TABLE invoice_templates DROP COLUMN IF EXISTS show_balance')
