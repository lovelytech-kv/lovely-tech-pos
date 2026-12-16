"""Chunk 6b — category prefixes, item tracking method and repair-part unit link.

Revision ID: 0069_chunk6b_unit_tracking
Revises: 0068_chunk6a_item_foundation
Create Date: 2026-12-16

Additive-only migration:

* adds ``categories.code_prefix`` and ``categories.unit_prefix`` (nullable);
* adds ``items.tracking_method`` defaulting to ``QUANTITY_FIFO`` with a CHECK
  constraint for ``QUANTITY_FIFO`` / ``INDIVIDUAL_UNIT`` / ``IMEI``;
* adds ``repair_parts.serialized_unit_id`` with an ON DELETE RESTRICT FK;
* backfills POS items whose legacy item type is serialized to ``IMEI``.

No existing item codes, brand/model text or legacy rows are migrated or
deleted.  Downgrade removes only the columns/constraints added here.
"""
from alembic import op

revision = '0069_chunk6b_unit_tracking'
down_revision = '0068_chunk6a_item_foundation'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute('ALTER TABLE categories ADD COLUMN IF NOT EXISTS code_prefix VARCHAR(10) NULL')
    op.execute('ALTER TABLE categories ADD COLUMN IF NOT EXISTS unit_prefix VARCHAR(10) NULL')

    op.execute(
        "ALTER TABLE items ADD COLUMN IF NOT EXISTS tracking_method "
        "VARCHAR(30) NOT NULL DEFAULT 'QUANTITY_FIFO'"
    )
    op.execute(
        """
        DO $$
        BEGIN
          IF NOT EXISTS (
            SELECT 1 FROM pg_constraint WHERE conname = 'ck_items_tracking_method'
          ) THEN
            ALTER TABLE items
            ADD CONSTRAINT ck_items_tracking_method
            CHECK (tracking_method IN ('QUANTITY_FIFO', 'INDIVIDUAL_UNIT', 'IMEI'));
          END IF;
        END $$;
        """
    )

    op.execute(
        'ALTER TABLE repair_parts ADD COLUMN IF NOT EXISTS serialized_unit_id UUID NULL'
    )
    op.execute(
        """
        DO $$
        BEGIN
          IF NOT EXISTS (
            SELECT 1 FROM pg_constraint WHERE conname = 'repair_parts_serialized_unit_id_fkey'
          ) THEN
            ALTER TABLE repair_parts
            ADD CONSTRAINT repair_parts_serialized_unit_id_fkey
            FOREIGN KEY (serialized_unit_id) REFERENCES serialized_units(id) ON DELETE RESTRICT;
          END IF;
        END $$;
        """
    )

    # Existing POS items using a serialized item type keep IMEI behaviour.
    # Idempotent: only rows still at the default QUANTITY_FIFO are touched.
    op.execute(
        """
        UPDATE items
           SET tracking_method = 'IMEI'
          FROM item_types
         WHERE items.item_type_id = item_types.id
           AND items.item_type_id IS NOT NULL
           AND items.item_kind = 'POS'
           AND item_types.is_serialized = TRUE
           AND items.tracking_method = 'QUANTITY_FIFO'
        """
    )


def downgrade() -> None:
    op.execute(
        """
        DO $$
        BEGIN
          IF EXISTS (
            SELECT 1 FROM pg_constraint WHERE conname = 'repair_parts_serialized_unit_id_fkey'
          ) THEN
            ALTER TABLE repair_parts DROP CONSTRAINT repair_parts_serialized_unit_id_fkey;
          END IF;
        END $$;
        """
    )
    op.execute('ALTER TABLE repair_parts DROP COLUMN IF EXISTS serialized_unit_id')

    op.execute(
        """
        DO $$
        BEGIN
          IF EXISTS (
            SELECT 1 FROM pg_constraint WHERE conname = 'ck_items_tracking_method'
          ) THEN
            ALTER TABLE items DROP CONSTRAINT ck_items_tracking_method;
          END IF;
        END $$;
        """
    )
    op.execute('ALTER TABLE items DROP COLUMN IF EXISTS tracking_method')

    op.execute('ALTER TABLE categories DROP COLUMN IF EXISTS unit_prefix')
    op.execute('ALTER TABLE categories DROP COLUMN IF EXISTS code_prefix')
