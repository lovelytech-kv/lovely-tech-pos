"""Chunk 9 - Held bills for POS sales and purchase entries.

Revision ID: 0072_held_bills
Revises: 0071_consumables
Create Date: 2026-12-17

Additive-only migration:

* creates ``held_bills`` for parked POS sales and purchase entries.

Held bills are pure storage: no stock, FIFO lots, stock movements, ledger
entries or documents are created or reserved by a held bill.  The payload is
stored verbatim as JSONB so future cart/entry fields do not require a new
schema migration (only the documented top-level contract below is enforced by
the backend).

Payload contract
----------------
SALE::

    {
      "customer_id": "uuid | null",
      "customer_name": "string | null",
      "customer_contact": "string | null",
      "manual_invoice_ref": "string | null",
      "document_type": "string | null",
      "notes": "string | null",
      "lines": [
        {
          "item_id": "uuid",
          "quantity": "number (3dp)",
          "unit_price": "number (2dp)",
          "discount": "number (2dp)",
          "serialized_unit_id": "uuid | null",
          "warranty_override": "object | null",
          "admin_override": "bool | null",
          "override_reason": "string | null"
        }
      ],
      "discount_total": "number (2dp) | null",
      "payment_placeholder": {"method": "string | null", "cash_received": "number | null"}
    }

PURCHASE::

    {
      "reference_no": "string | null",
      "supplier_id": "uuid | null",
      "purchase_date": "date string | null",
      "notes": "string | null",
      "lines": [
        {
          "item_id": "uuid",
          "quantity": "number (3dp)",
          "unit_cost": "number (2dp) | null",
          "line_date": "date string | null",
          "notes": "string | null",
          "serial_numbers": ["string"]
        }
      ]
    }

Downgrade drops only the new table; no existing data is deleted or changed.
"""
from alembic import op

revision = '0072_held_bills'
down_revision = '0071_consumables'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS held_bills (
            id UUID PRIMARY KEY,
            branch_id UUID NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
            cashier_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
            hold_type VARCHAR(10) NOT NULL,
            label VARCHAR(120) NULL,
            payload JSONB NOT NULL,
            item_count INTEGER NOT NULL DEFAULT 0,
            total_amount NUMERIC(18, 2) NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            version INTEGER NOT NULL DEFAULT 1,
            CONSTRAINT ck_held_bills_hold_type
                CHECK (hold_type IN ('SALE', 'PURCHASE')),
            CONSTRAINT ck_held_bills_item_count_nonnegative
                CHECK (item_count >= 0),
            CONSTRAINT ck_held_bills_total_amount_nonnegative
                CHECK (total_amount IS NULL OR total_amount >= 0)
        )
        """
    )
    op.execute(
        'CREATE INDEX IF NOT EXISTS ix_held_bills_branch_cashier_type_created '
        'ON held_bills (branch_id, cashier_id, hold_type, created_at DESC)'
    )


def downgrade() -> None:
    op.execute('DROP TABLE IF EXISTS held_bills')
