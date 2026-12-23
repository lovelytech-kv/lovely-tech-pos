"""Chunk 16i: additive columns for repairs workflow, repair item auto-name/primary compat, and per-user targets."""
from alembic import op

revision = '0075_chunk16i_repairs_items_targets'
down_revision = '0074_gdrive_folder_sync'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        "ALTER TABLE repairs "
        "ADD COLUMN IF NOT EXISTS customer_notified_at TIMESTAMPTZ"
    )
    op.execute(
        "ALTER TABLE repairs "
        "ADD COLUMN IF NOT EXISTS return_reason TEXT"
    )
    op.execute(
        "ALTER TABLE items "
        "ADD COLUMN IF NOT EXISTS quality_description TEXT"
    )
    op.execute(
        "ALTER TABLE item_compatibility "
        "ADD COLUMN IF NOT EXISTS is_primary BOOLEAN NOT NULL DEFAULT false"
    )
    op.execute(
        "ALTER TABLE targets "
        "ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES users(id) ON DELETE RESTRICT"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS ix_targets_branch_user_period "
        "ON targets (branch_id, user_id, period_start, period_end)"
    )


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS ix_targets_branch_user_period")
    op.execute("ALTER TABLE targets DROP COLUMN IF EXISTS user_id")
    op.execute("ALTER TABLE item_compatibility DROP COLUMN IF EXISTS is_primary")
    op.execute("ALTER TABLE items DROP COLUMN IF EXISTS quality_description")
    op.execute("ALTER TABLE repairs DROP COLUMN IF EXISTS return_reason")
    op.execute("ALTER TABLE repairs DROP COLUMN IF EXISTS customer_notified_at")
