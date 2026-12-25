"""Chunk 16o: Quick Repair catalog/columns, Repair Warranty Claims table, DayEnd optional count/reason."""
from alembic import op

revision = "0077_chunk16o_quick_repair_claims"
down_revision = "0076_chunk16l_customer_phone_norm"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Fix 8: quick repair services catalog
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS repair_services (
            id UUID PRIMARY KEY,
            branch_id UUID NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
            name VARCHAR(150) NOT NULL,
            service_type VARCHAR(20) NOT NULL,
            default_amount NUMERIC(18, 2),
            is_active BOOLEAN NOT NULL DEFAULT true,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            CONSTRAINT ck_repair_services_type CHECK (service_type IN ('SOFTWARE', 'HARDWARE'))
        )
        """
    )
    op.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_repair_services_branch_lower_name "
        "ON repair_services (branch_id, lower(name))"
    )

    # Fix 8: additive quick repair columns on repairs
    op.execute(
        "ALTER TABLE repairs ADD COLUMN IF NOT EXISTS is_quick_repair BOOLEAN NOT NULL DEFAULT false"
    )
    op.execute(
        "ALTER TABLE repairs ADD COLUMN IF NOT EXISTS quick_service_id UUID REFERENCES repair_services(id) ON DELETE RESTRICT"
    )
    op.execute(
        "ALTER TABLE repairs ADD COLUMN IF NOT EXISTS quick_service_name VARCHAR(150)"
    )
    op.execute(
        "ALTER TABLE repairs ADD COLUMN IF NOT EXISTS quick_service_type VARCHAR(20)"
    )
    op.execute(
        """
        DO $$
        BEGIN
            IF NOT EXISTS (
                SELECT 1 FROM pg_constraint WHERE conname = 'ck_repairs_quick_service_type'
            ) THEN
                ALTER TABLE repairs
                ADD CONSTRAINT ck_repairs_quick_service_type
                CHECK (quick_service_type IS NULL OR quick_service_type IN ('SOFTWARE', 'HARDWARE'));
            END IF;
        END $$;
        """
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_repairs_is_quick_repair "
        "ON repairs (branch_id, is_quick_repair)"
    )

    # Fix 4: repair warranty claims table
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS repair_warranty_claims (
            id UUID PRIMARY KEY,
            branch_id UUID NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
            claim_no VARCHAR(40) NOT NULL UNIQUE,
            repair_warranty_id UUID NOT NULL REFERENCES repair_warranties(id) ON DELETE RESTRICT,
            repair_id UUID NOT NULL REFERENCES repairs(id) ON DELETE RESTRICT,
            repair_part_id UUID REFERENCES repair_parts(id) ON DELETE RESTRICT,
            defective_item_id UUID REFERENCES items(id) ON DELETE RESTRICT,
            reported_issue TEXT NOT NULL,
            status VARCHAR(30) NOT NULL DEFAULT 'PENDING',
            resolution_type VARCHAR(30),
            resolution_notes TEXT,
            rejection_reason TEXT,
            replacement_item_id UUID REFERENCES items(id) ON DELETE RESTRICT,
            replacement_quantity NUMERIC(18, 3),
            replacement_serialized_unit_id UUID REFERENCES serialized_units(id) ON DELETE RESTRICT,
            replacement_stock_movement_id UUID REFERENCES stock_movements(id) ON DELETE RESTRICT,
            replacement_charge NUMERIC(18, 2) NOT NULL DEFAULT 0,
            replacement_payment_id UUID REFERENCES repair_payments(id) ON DELETE RESTRICT,
            damage_loss_record_id UUID REFERENCES damage_loss_records(id) ON DELETE RESTRICT,
            supplier_name VARCHAR(150),
            supplier_ref VARCHAR(120),
            sent_to_supplier_at TIMESTAMPTZ,
            supplier_returned_at TIMESTAMPTZ,
            supplier_return_movement_id UUID REFERENCES stock_movements(id) ON DELETE RESTRICT,
            supplier_return_serialized_unit_id UUID REFERENCES serialized_units(id) ON DELETE RESTRICT,
            supplier_return_quantity NUMERIC(18, 3),
            created_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
            decided_by UUID REFERENCES users(id) ON DELETE RESTRICT,
            decided_at TIMESTAMPTZ,
            resolved_by UUID REFERENCES users(id) ON DELETE RESTRICT,
            resolved_at TIMESTAMPTZ,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            version INTEGER NOT NULL DEFAULT 1,
            CONSTRAINT ck_repair_warranty_claims_status
                CHECK (status IN ('PENDING', 'SENT_TO_SUPPLIER', 'RESOLVED', 'REJECTED')),
            CONSTRAINT ck_repair_warranty_claims_resolution
                CHECK (resolution_type IS NULL OR resolution_type IN ('REPLACE_FROM_STOCK', 'DAMAGED_SHOP_LOSS', 'RETURN_TO_SUPPLIER'))
        )
        """
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_repair_warranty_claims_warranty "
        "ON repair_warranty_claims (repair_warranty_id)"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_repair_warranty_claims_repair "
        "ON repair_warranty_claims (repair_id)"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_repair_warranty_claims_branch_status "
        "ON repair_warranty_claims (branch_id, status)"
    )

    # Fix 7: Day End reason and admin uncounted drawer close are nullable
    op.execute("ALTER TABLE day_ends ALTER COLUMN reason DROP NOT NULL")
    op.execute("ALTER TABLE day_ends ALTER COLUMN actual_cash DROP NOT NULL")
    op.execute("ALTER TABLE day_ends ALTER COLUMN difference DROP NOT NULL")


def downgrade() -> None:
    op.execute("UPDATE day_ends SET reason = '' WHERE reason IS NULL")
    op.execute("UPDATE day_ends SET actual_cash = expected_cash WHERE actual_cash IS NULL")
    op.execute("UPDATE day_ends SET difference = 0 WHERE difference IS NULL")
    op.execute("ALTER TABLE day_ends ALTER COLUMN reason SET NOT NULL")
    op.execute("ALTER TABLE day_ends ALTER COLUMN actual_cash SET NOT NULL")
    op.execute("ALTER TABLE day_ends ALTER COLUMN difference SET NOT NULL")

    op.execute("DROP TABLE IF EXISTS repair_warranty_claims")
    op.execute("DROP INDEX IF EXISTS ix_repairs_is_quick_repair")
    op.execute("ALTER TABLE repairs DROP CONSTRAINT IF EXISTS ck_repairs_quick_service_type")
    op.execute("ALTER TABLE repairs DROP COLUMN IF EXISTS quick_service_type")
    op.execute("ALTER TABLE repairs DROP COLUMN IF EXISTS quick_service_name")
    op.execute("ALTER TABLE repairs DROP COLUMN IF EXISTS quick_service_id")
    op.execute("ALTER TABLE repairs DROP COLUMN IF EXISTS is_quick_repair")
    op.execute("DROP TABLE IF EXISTS repair_services")
