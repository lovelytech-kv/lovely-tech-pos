"""Chunk 16p: additive repairs.discount_amount column."""
from alembic import op

revision = "0078_chunk16p_repair_discount"
down_revision = "0077_chunk16o_quick_repair_claims"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        "ALTER TABLE repairs ADD COLUMN IF NOT EXISTS discount_amount NUMERIC(18, 2) NOT NULL DEFAULT 0"
    )
    op.execute(
        """
        DO $$
        BEGIN
            IF NOT EXISTS (
                SELECT 1 FROM pg_constraint WHERE conname = 'ck_repairs_discount_nonnegative'
            ) THEN
                ALTER TABLE repairs
                ADD CONSTRAINT ck_repairs_discount_nonnegative
                CHECK (discount_amount >= 0);
            END IF;
        END $$;
        """
    )


def downgrade() -> None:
    op.execute("ALTER TABLE repairs DROP CONSTRAINT IF EXISTS ck_repairs_discount_nonnegative")
    op.execute("ALTER TABLE repairs DROP COLUMN IF EXISTS discount_amount")
