"""Chunk 42 master UI/UX and logic fixes.

Revision ID: 0062_chunk42_ui_logic
Revises: 0061_saved_reports
Create Date: 2026-12-10

Adds the data the Chunk 42 UI needs without touching any existing table data:

* ``users.override_permissions`` — a JSON list of permission codes that fully
  overrides the role defaults for one user.  NULL means "use the role".
* ``items.item_kind`` — ``POS`` or ``REPAIR``; controls which search a product
  appears in.  Existing rows default to ``POS``.
* ``item_types.category_id`` — optional link so an Item Type can be scoped to
  one Category.
* ``expenses.deduct_from_drawer`` — whether an approved cash expense also
  posts a ``DRAWER_OUT`` movement.
* Granular item permissions (ITEM_ADD / ITEM_VIEW / ITEM_DELETE).

Every statement is idempotent and nothing is deleted.
"""
import sqlalchemy as sa
from alembic import op

revision = '0062_chunk42_ui_logic'
down_revision = '0061_saved_reports'
branch_labels = None
depends_on = None


def upgrade() -> None:
    # ---- users.override_permissions -------------------------------------
    op.execute(
        'ALTER TABLE users ADD COLUMN IF NOT EXISTS '
        'override_permissions JSONB NULL'
    )

    # ---- items.item_kind / optional item type ---------------------------
    op.execute(
        "ALTER TABLE items ADD COLUMN IF NOT EXISTS "
        "item_kind VARCHAR(20) NOT NULL DEFAULT 'POS'"
    )
    # Chunk 42 — Category is mandatory, the Item Type is optional.
    op.execute("ALTER TABLE items ALTER COLUMN item_type_id DROP NOT NULL")
    op.execute(
        """
        DO $$
        BEGIN
            IF NOT EXISTS (
                SELECT 1 FROM pg_constraint
                WHERE conname = 'ck_items_item_kind'
            ) THEN
                ALTER TABLE items
                ADD CONSTRAINT ck_items_item_kind
                CHECK (item_kind IN ('POS', 'REPAIR'));
            END IF;
        END $$;
        """
    )

    # ---- item_types.category_id ----------------------------------------
    op.execute(
        'ALTER TABLE item_types ADD COLUMN IF NOT EXISTS '
        'category_id UUID NULL REFERENCES categories(id) ON DELETE RESTRICT'
    )
    op.execute(
        'CREATE INDEX IF NOT EXISTS ix_item_types_category '
        'ON item_types(category_id)'
    )

    # ---- expenses.deduct_from_drawer -----------------------------------
    op.execute(
        'ALTER TABLE expenses ADD COLUMN IF NOT EXISTS '
        'deduct_from_drawer BOOLEAN NOT NULL DEFAULT FALSE'
    )

    # ---- granular item permissions -------------------------------------
    new_permissions = [
        ('ITEM_ADD', 'Add Item', 'Create item master records'),
        ('ITEM_VIEW', 'View Items', 'Read the item master and stock lists'),
        ('ITEM_EDIT', 'Item Master Edit', 'Create and edit item master records and barcodes'),
        ('ITEM_DELETE', 'Delete Item', 'Deactivate an item master record'),
    ]
    bind = op.get_bind()
    for code, name, description in new_permissions:
        bind.execute(
            sa.text(
                """
                INSERT INTO permissions (id, code, name, description, created_at, updated_at)
                VALUES (gen_random_uuid(), CAST(:code AS VARCHAR(100)), CAST(:name AS VARCHAR(150)),
                        CAST(:description AS TEXT), NOW(), NOW())
                ON CONFLICT (code) DO NOTHING
                """
            ),
            {'code': code, 'name': name, 'description': description},
        )
        # Existing Admin role keeps full access to every new capability.
        bind.execute(
            sa.text(
                """
                INSERT INTO role_permissions (role_id, permission_id)
                SELECT r.id, p.id FROM roles r, permissions p
                WHERE UPPER(r.code) = 'ADMIN' AND p.code = :code
                  AND NOT EXISTS (
                      SELECT 1 FROM role_permissions rp
                      WHERE rp.role_id = r.id AND rp.permission_id = p.id
                  )
                """
            ),
            {'code': code},
        )


def downgrade() -> None:
    op.execute(
        "DELETE FROM role_permissions WHERE permission_id IN "
        "(SELECT id FROM permissions WHERE code IN "
        "('ITEM_ADD','ITEM_VIEW','ITEM_EDIT','ITEM_DELETE'))"
    )
    op.execute(
        "DELETE FROM permissions WHERE code IN "
        "('ITEM_ADD','ITEM_VIEW','ITEM_EDIT','ITEM_DELETE')"
    )
    op.execute('ALTER TABLE expenses DROP COLUMN IF EXISTS deduct_from_drawer')
    op.execute('DROP INDEX IF EXISTS ix_item_types_category')
    op.execute('ALTER TABLE item_types DROP COLUMN IF EXISTS category_id')
    op.execute('ALTER TABLE items DROP CONSTRAINT IF EXISTS ck_items_item_kind')
    op.execute('ALTER TABLE items DROP COLUMN IF EXISTS item_kind')
    op.execute('ALTER TABLE users DROP COLUMN IF EXISTS override_permissions')
