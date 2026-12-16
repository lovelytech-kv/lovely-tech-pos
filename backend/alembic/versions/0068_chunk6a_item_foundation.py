"""Chunk 6a — item foundation: brands, phone models and compatibility modes.

Revision ID: 0068_chunk6a_item_foundation
Revises: 0067_serialized_unit_purchase_line
Create Date: 2026-12-16

Additive-only migration:

* creates ``brands`` and ``phone_models`` dynamic catalogs;
* creates ``item_compatibility`` for multi-model repair parts;
* adds ``compatibility_mode``, ``brand_id`` and ``model_id`` to ``items``.

No historical values are migrated, renamed or deleted.  Existing items keep
``compatibility_mode = NULL`` and their legacy text brand/model fields.
Downgrade drops only the new tables and columns created here.
"""
from alembic import op

revision = '0068_chunk6a_item_foundation'
down_revision = '0067_serialized_unit_purchase_line'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS brands (
            id UUID PRIMARY KEY,
            name VARCHAR(100) NOT NULL,
            is_active BOOLEAN NOT NULL DEFAULT TRUE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        """
    )
    op.execute(
        'CREATE UNIQUE INDEX IF NOT EXISTS uq_brands_lower_name '
        'ON brands (lower(name))'
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS phone_models (
            id UUID PRIMARY KEY,
            brand_id UUID NOT NULL REFERENCES brands(id) ON DELETE RESTRICT,
            name VARCHAR(100) NOT NULL,
            is_active BOOLEAN NOT NULL DEFAULT TRUE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        """
    )
    op.execute(
        'CREATE UNIQUE INDEX IF NOT EXISTS uq_phone_models_brand_lower_name '
        'ON phone_models (brand_id, lower(name))'
    )
    op.execute(
        'CREATE INDEX IF NOT EXISTS ix_phone_models_brand '
        'ON phone_models (brand_id)'
    )

    op.execute(
        'ALTER TABLE items ADD COLUMN IF NOT EXISTS '
        'compatibility_mode VARCHAR(30) NULL'
    )
    op.execute(
        'ALTER TABLE items ADD COLUMN IF NOT EXISTS brand_id UUID NULL'
    )
    op.execute(
        'ALTER TABLE items ADD COLUMN IF NOT EXISTS model_id UUID NULL'
    )
    op.execute(
        """
        DO $$
        BEGIN
          IF NOT EXISTS (
            SELECT 1 FROM pg_constraint WHERE conname = 'items_brand_id_fkey'
          ) THEN
            ALTER TABLE items
            ADD CONSTRAINT items_brand_id_fkey
            FOREIGN KEY (brand_id) REFERENCES brands(id) ON DELETE RESTRICT;
          END IF;
        END $$;
        """
    )
    op.execute(
        """
        DO $$
        BEGIN
          IF NOT EXISTS (
            SELECT 1 FROM pg_constraint WHERE conname = 'items_model_id_fkey'
          ) THEN
            ALTER TABLE items
            ADD CONSTRAINT items_model_id_fkey
            FOREIGN KEY (model_id) REFERENCES phone_models(id) ON DELETE RESTRICT;
          END IF;
        END $$;
        """
    )
    op.execute(
        """
        DO $$
        BEGIN
          IF NOT EXISTS (
            SELECT 1 FROM pg_constraint WHERE conname = 'ck_items_compatibility_mode'
          ) THEN
            ALTER TABLE items
            ADD CONSTRAINT ck_items_compatibility_mode
            CHECK (
              compatibility_mode IS NULL OR compatibility_mode IN (
                'MODEL_SPECIFIC', 'MULTIPLE_MODELS',
                'PART_CONNECTOR_BASED', 'UNIVERSAL'
              )
            );
          END IF;
        END $$;
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS item_compatibility (
            id UUID PRIMARY KEY,
            item_id UUID NOT NULL REFERENCES items(id) ON DELETE CASCADE,
            brand_id UUID NOT NULL REFERENCES brands(id) ON DELETE RESTRICT,
            model_id UUID NOT NULL REFERENCES phone_models(id) ON DELETE RESTRICT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        """
    )
    op.execute(
        'CREATE UNIQUE INDEX IF NOT EXISTS uq_item_compatibility_item_brand_model '
        'ON item_compatibility (item_id, brand_id, model_id)'
    )
    op.execute(
        'CREATE INDEX IF NOT EXISTS ix_item_compatibility_item '
        'ON item_compatibility (item_id)'
    )


def downgrade() -> None:
    op.execute('DROP TABLE IF EXISTS item_compatibility')
    op.execute(
        """
        DO $$
        BEGIN
          IF EXISTS (
            SELECT 1 FROM pg_constraint WHERE conname = 'ck_items_compatibility_mode'
          ) THEN
            ALTER TABLE items DROP CONSTRAINT ck_items_compatibility_mode;
          END IF;
        END $$;
        """
    )
    op.execute(
        """
        DO $$
        BEGIN
          IF EXISTS (
            SELECT 1 FROM pg_constraint WHERE conname = 'items_model_id_fkey'
          ) THEN
            ALTER TABLE items DROP CONSTRAINT items_model_id_fkey;
          END IF;
        END $$;
        """
    )
    op.execute(
        """
        DO $$
        BEGIN
          IF EXISTS (
            SELECT 1 FROM pg_constraint WHERE conname = 'items_brand_id_fkey'
          ) THEN
            ALTER TABLE items DROP CONSTRAINT items_brand_id_fkey;
          END IF;
        END $$;
        """
    )
    op.execute('ALTER TABLE items DROP COLUMN IF EXISTS model_id')
    op.execute('ALTER TABLE items DROP COLUMN IF EXISTS brand_id')
    op.execute('ALTER TABLE items DROP COLUMN IF EXISTS compatibility_mode')
    op.execute('DROP INDEX IF EXISTS ix_phone_models_brand')
    op.execute('DROP TABLE IF EXISTS phone_models')
    op.execute('DROP INDEX IF EXISTS uq_brands_lower_name')
    op.execute('DROP TABLE IF EXISTS brands')
