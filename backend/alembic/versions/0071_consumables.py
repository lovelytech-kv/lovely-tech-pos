"""Chunk 8a - Consumables classification and repair consumption.

Revision ID: 0071_consumables
Revises: 0070_reload_sim_foundation
Create Date: 2026-12-16

Additive-only migration:

* extends ``items.item_kind`` CHECK to allow ``CONSUMABLE``;
* creates ``repair_consumables`` for consumables consumed by a repair.

No existing item rows are migrated or deleted and no ledger entries are
created here.  Downgrade drops the new table and restores the original
``items.item_kind`` CHECK.
"""
from alembic import op

revision = '0071_consumables'
down_revision = '0070_reload_sim_foundation'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        DO $$
        BEGIN
          IF EXISTS (
            SELECT 1 FROM pg_constraint WHERE conname = 'ck_items_item_kind'
          ) THEN
            ALTER TABLE items DROP CONSTRAINT ck_items_item_kind;
          END IF;
          ALTER TABLE items
            ADD CONSTRAINT ck_items_item_kind
            CHECK (item_kind IN ('POS', 'REPAIR', 'CONSUMABLE'));
        END $$;
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS repair_consumables (
            id UUID PRIMARY KEY,
            repair_id UUID NOT NULL REFERENCES repairs(id) ON DELETE RESTRICT,
            item_id UUID NOT NULL REFERENCES items(id) ON DELETE RESTRICT,
            quantity NUMERIC(18, 3) NOT NULL,
            fifo_cost NUMERIC(18, 2) NOT NULL,
            stock_movement_id UUID NOT NULL REFERENCES stock_movements(id) ON DELETE RESTRICT,
            notes TEXT NULL,
            created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            version INTEGER NOT NULL DEFAULT 1,
            CONSTRAINT ck_repair_consumables_quantity_positive CHECK (quantity > 0),
            CONSTRAINT ck_repair_consumables_fifo_cost_nonnegative CHECK (fifo_cost >= 0)
        )
        """
    )
    op.execute(
        'CREATE INDEX IF NOT EXISTS ix_repair_consumables_repair_id '
        'ON repair_consumables (repair_id)'
    )
    op.execute(
        'CREATE INDEX IF NOT EXISTS ix_repair_consumables_item_id '
        'ON repair_consumables (item_id)'
    )


def downgrade() -> None:
    op.execute('DROP TABLE IF EXISTS repair_consumables')
    op.execute(
        """
        DO $$
        BEGIN
          IF EXISTS (
            SELECT 1 FROM pg_constraint WHERE conname = 'ck_items_item_kind'
          ) THEN
            ALTER TABLE items DROP CONSTRAINT ck_items_item_kind;
          END IF;
          ALTER TABLE items
            ADD CONSTRAINT ck_items_item_kind
            CHECK (item_kind IN ('POS', 'REPAIR'));
        END $$;
        """
    )
