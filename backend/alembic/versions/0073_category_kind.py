"""Chunk 13b-2 - Category separation by item kind.

Revision ID: 0073_category_kind
Revises: 0072_held_bills
Create Date: 2026-12-18

Additive-only migration:

* adds ``categories.category_kind`` VARCHAR(20) NOT NULL DEFAULT 'POS';
* adds CHECK ``category_kind IN ('POS', 'REPAIR', 'CONSUMABLE')``;
* adds ``categories.category_kind_explicit`` BOOLEAN NOT NULL DEFAULT FALSE
  to distinguish an Admin-chosen kind from the legacy default so existing
  REPAIR/CONSUMABLE items using pre-0073 categories keep working until an
  Admin reassigns the category in the UI.

No existing rows are deleted or rewritten.  Existing categories default to
``POS`` as required; downgrade drops only the new columns/constraint.
"""
from alembic import op

revision = '0073_category_kind'
down_revision = '0072_held_bills'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        "ALTER TABLE categories ADD COLUMN IF NOT EXISTS "
        "category_kind VARCHAR(20) NOT NULL DEFAULT 'POS'"
    )
    op.execute(
        """
        DO $$
        BEGIN
          IF NOT EXISTS (
            SELECT 1 FROM pg_constraint WHERE conname = 'ck_categories_category_kind'
          ) THEN
            ALTER TABLE categories
              ADD CONSTRAINT ck_categories_category_kind
              CHECK (category_kind IN ('POS', 'REPAIR', 'CONSUMABLE'));
          END IF;
        END $$;
        """
    )
    op.execute(
        "ALTER TABLE categories ADD COLUMN IF NOT EXISTS "
        "category_kind_explicit BOOLEAN NOT NULL DEFAULT FALSE"
    )


def downgrade() -> None:
    op.execute(
        "ALTER TABLE categories DROP CONSTRAINT IF EXISTS ck_categories_category_kind"
    )
    op.execute(
        "ALTER TABLE categories DROP COLUMN IF EXISTS category_kind_explicit"
    )
    op.execute(
        "ALTER TABLE categories DROP COLUMN IF EXISTS category_kind"
    )
