"""Track the last covered scheduled backup slot (Chunk 18a-fix)

Revision ID: 0057_backup_schedule_slot
Revises: 0056_backup_upload_queue
Create Date: 2026-12-02

The 24-hour staleness proxy can miss a whole evening (e.g. a backup Monday
23:00, the machine off Tuesday 22:00, switched on Wednesday 10:00). Recording
the most recent scheduled slot that a verified backup covered lets catch-up
detect every missed slot exactly once. The ALTER is idempotent so a partially
applied migration can be re-run safely.
"""
from alembic import op

revision = '0057_backup_schedule_slot'
down_revision = '0056_backup_upload_queue'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        'ALTER TABLE backup_schedule_config '
        'ADD COLUMN IF NOT EXISTS last_scheduled_slot_at TIMESTAMPTZ'
    )


def downgrade() -> None:
    op.execute(
        'ALTER TABLE backup_schedule_config '
        'DROP COLUMN IF EXISTS last_scheduled_slot_at'
    )
