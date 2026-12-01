"""Append-only financial movement ledger

Revision ID: 0053_ledger_entries
Revises: 0052_invoice_show_balance
Create Date: 2026-11-30

Creates the immutable movement ledger used by the profit / cash-in-hands /
cash-drawer reports. Every row is an INSERT-only fact. A source can never post
the same movement twice because of the expression unique index (NULL payment
methods are normalised to 'NONE').

The SQL is intentionally idempotent: a partially applied migration can be
re-run safely.
"""
from alembic import op

revision = '0053_ledger_entries'
down_revision = '0052_invoice_show_balance'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS ledger_entries (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          occurred_at TIMESTAMPTZ NOT NULL,
          entry_date DATE NOT NULL,
          branch_id UUID NOT NULL REFERENCES branches(id),
          source_type VARCHAR(32) NOT NULL,
          source_id UUID NOT NULL,
          source_ref VARCHAR(64),
          movement_kind VARCHAR(32) NOT NULL,
          payment_method VARCHAR(16),
          amount NUMERIC(14,2) NOT NULL CONSTRAINT ck_ledger_entries_amount_positive CHECK (amount > 0),
          direction VARCHAR(4) NOT NULL CONSTRAINT ck_ledger_entries_direction CHECK (direction IN ('IN','OUT')),
          is_reversal BOOLEAN NOT NULL DEFAULT FALSE,
          backfilled BOOLEAN NOT NULL DEFAULT FALSE,
          notes TEXT,
          created_by UUID REFERENCES users(id),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        """
    )
    op.execute('CREATE INDEX IF NOT EXISTS ix_ledger_entries_entry_date ON ledger_entries(entry_date)')
    op.execute('CREATE INDEX IF NOT EXISTS ix_ledger_entries_branch_id ON ledger_entries(branch_id)')
    op.execute('CREATE INDEX IF NOT EXISTS ix_ledger_entries_source ON ledger_entries(source_type, source_id)')
    op.execute('CREATE INDEX IF NOT EXISTS ix_ledger_entries_movement_kind ON ledger_entries(movement_kind)')
    op.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS uq_ledger_entries_source
          ON ledger_entries(
            source_type, source_id, movement_kind,
            COALESCE(payment_method, 'NONE'), is_reversal
          )
        """
    )


def downgrade() -> None:
    op.execute('DROP TABLE IF EXISTS ledger_entries')
