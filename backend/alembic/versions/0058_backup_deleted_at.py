"""Backup management: soft-delete marker + CANCELLED upload status (Chunk 18c)

Revision ID: 0058_backup_deleted_at
Revises: 0057_backup_schedule_slot
Create Date: 2026-12-03

Backups are never hard-deleted because ``restore_events`` and the audit trail
refer to them. ``deleted_at`` hides a removed backup from every active query
while keeping its history intact. Queue rows for a deleted backup are marked
``CANCELLED`` instead of being removed, so an operator can still see that the
upload was deliberately stopped.

Both statements are idempotent: the column uses ``IF NOT EXISTS`` and the
CHECK constraint is dropped (if present) before being recreated with the new
allowed value.
"""
from alembic import op

revision = '0058_backup_deleted_at'
down_revision = '0057_backup_schedule_slot'
branch_labels = None
depends_on = None

_STATUS_CONSTRAINT = 'ck_backup_upload_queue_status'


def upgrade() -> None:
    op.execute(
        'ALTER TABLE backup_points '
        'ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ'
    )
    op.execute(
        'CREATE INDEX IF NOT EXISTS ix_backup_points_deleted_at '
        'ON backup_points(deleted_at)'
    )
    op.execute(
        f'ALTER TABLE backup_upload_queue '
        f'DROP CONSTRAINT IF EXISTS {_STATUS_CONSTRAINT}'
    )
    op.execute(
        f'ALTER TABLE backup_upload_queue '
        f'ADD CONSTRAINT {_STATUS_CONSTRAINT} '
        "CHECK (status IN ('PENDING','IN_PROGRESS','SUCCESS','FAILED',"
        "'ABANDONED','CANCELLED'))"
    )


def downgrade() -> None:
    # A pre-0058 schema cannot represent CANCELLED. Keep the rows (audit) but
    # classify them as FAILED so the original CHECK constraint can be restored.
    op.execute(
        "UPDATE backup_upload_queue SET status = 'FAILED' "
        "WHERE status = 'CANCELLED'"
    )
    op.execute(
        f'ALTER TABLE backup_upload_queue '
        f'DROP CONSTRAINT IF EXISTS {_STATUS_CONSTRAINT}'
    )
    op.execute(
        f'ALTER TABLE backup_upload_queue '
        f'ADD CONSTRAINT {_STATUS_CONSTRAINT} '
        "CHECK (status IN ('PENDING','IN_PROGRESS','SUCCESS','FAILED','ABANDONED'))"
    )
    op.execute('DROP INDEX IF EXISTS ix_backup_points_deleted_at')
    op.execute('ALTER TABLE backup_points DROP COLUMN IF EXISTS deleted_at')
