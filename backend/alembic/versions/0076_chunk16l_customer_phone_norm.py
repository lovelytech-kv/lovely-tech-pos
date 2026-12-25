"""Chunk 16l: add customers.contact_no_normalized with index and backfill."""
from alembic import op
import sqlalchemy as sa

from app.core.phone import normalize_phone

revision = "0076_chunk16l_customer_phone_norm"
down_revision = "0075_chunk16i_repairs_items_targets"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        "ALTER TABLE customers "
        "ADD COLUMN IF NOT EXISTS contact_no_normalized VARCHAR(50)"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_customers_contact_normalized "
        "ON customers (contact_no_normalized)"
    )
    # Backfill normalized phone numbers without touching raw contact_no.
    conn = op.get_bind()
    rows = conn.execute(
        sa.text("SELECT id, contact_no FROM customers WHERE contact_no IS NOT NULL")
    ).fetchall()
    for row in rows:
        norm = normalize_phone(row[1])
        if norm:
            conn.execute(
                sa.text(
                    "UPDATE customers SET contact_no_normalized = :norm WHERE id = :cid"
                ),
                {"norm": norm[:50], "cid": row[0]},
            )


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS ix_customers_contact_normalized")
    op.execute("ALTER TABLE customers DROP COLUMN IF EXISTS contact_no_normalized")
