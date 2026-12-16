"""Link IMEI/serial units to the purchase line (and therefore batch) that bought them.

Revision ID: 0067_serialized_unit_purchase_line
Revises: 0066_repair_device_imei
Create Date: 2026-12-16

Chunk 5 — per-IMEI purchase cost.

``serialized_units.purchase_lot_id`` exists since 0002 but was never populated
by the purchase workflow.  Without a link, selling a specific IMEI cannot use
that unit's actual purchase cost and falls back to generic FIFO order, which is
wrong when the same phone model is bought in batches at different costs.

A nullable ``purchase_line_id`` lets the purchase workflow attach each unit to
its exact line immediately, and lets admin cost completion attach pending-cost
units to the lot created later for that same line.

Additive and data-safe: nullable column + FK + index, no backfill, no update,
no deletion.  Downgrade removes only what this migration added.
"""
from alembic import op

revision = '0067_serialized_unit_purchase_line'
down_revision = '0066_repair_device_imei'
branch_labels = None
depends_on = None

FK_NAME = 'serialized_units_purchase_line_id_fkey'
INDEX_NAME = 'ix_serialized_units_purchase_line'


def upgrade() -> None:
    op.execute(
        'ALTER TABLE serialized_units '
        'ADD COLUMN IF NOT EXISTS purchase_line_id UUID NULL'
    )
    op.execute(f"""
        DO $$
        BEGIN
          IF NOT EXISTS (
            SELECT 1 FROM pg_constraint WHERE conname = '{FK_NAME}'
          ) THEN
            ALTER TABLE serialized_units
            ADD CONSTRAINT {FK_NAME}
            FOREIGN KEY (purchase_line_id)
            REFERENCES purchase_lines(id) ON DELETE RESTRICT;
          END IF;
        END $$;
    """)
    op.execute(
        f'CREATE INDEX IF NOT EXISTS {INDEX_NAME} '
        'ON serialized_units (purchase_line_id)'
    )


def downgrade() -> None:
    op.execute(f'DROP INDEX IF EXISTS {INDEX_NAME}')
    op.execute(f"""
        DO $$
        BEGIN
          IF EXISTS (
            SELECT 1 FROM pg_constraint WHERE conname = '{FK_NAME}'
          ) THEN
            ALTER TABLE serialized_units DROP CONSTRAINT {FK_NAME};
          END IF;
        END $$;
    """)
    op.execute(
        'ALTER TABLE serialized_units DROP COLUMN IF EXISTS purchase_line_id'
    )
