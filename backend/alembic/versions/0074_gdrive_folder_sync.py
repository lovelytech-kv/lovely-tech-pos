"""Chunk 16h - Google Drive for desktop folder sync and editable auto-backup schedule.

Revision ID: 0074_gdrive_folder_sync
Revises: 0073_category_kind
Create Date: 2026-12-21

Additive-only migration on ``backup_schedule_config``:
* ``gdrive_sync_mode`` VARCHAR(20) NOT NULL DEFAULT 'folder'
* ``gdrive_local_path`` TEXT NULL
* ``schedule_frequency`` VARCHAR(16) NOT NULL DEFAULT 'daily'
* ``schedule_day_of_week`` INTEGER NULL (0=Mon .. 6=Sun, used when weekly)
* ``gdrive_retention_count`` INTEGER NULL (NULL/0 = keep all Drive folder copies)

No existing rows or columns are dropped or rewritten.
"""
from alembic import op

revision = '0074_gdrive_folder_sync'
down_revision = '0073_category_kind'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        "ALTER TABLE backup_schedule_config ADD COLUMN IF NOT EXISTS "
        "gdrive_sync_mode VARCHAR(20) NOT NULL DEFAULT 'folder'"
    )
    op.execute(
        "ALTER TABLE backup_schedule_config ADD COLUMN IF NOT EXISTS "
        "gdrive_local_path TEXT"
    )
    op.execute(
        "ALTER TABLE backup_schedule_config ADD COLUMN IF NOT EXISTS "
        "schedule_frequency VARCHAR(16) NOT NULL DEFAULT 'daily'"
    )
    op.execute(
        "ALTER TABLE backup_schedule_config ADD COLUMN IF NOT EXISTS "
        "schedule_day_of_week INTEGER"
    )
    op.execute(
        "ALTER TABLE backup_schedule_config ADD COLUMN IF NOT EXISTS "
        "gdrive_retention_count INTEGER"
    )
    op.execute(
        """
        DO $$
        BEGIN
          IF NOT EXISTS (
            SELECT 1 FROM pg_constraint WHERE conname = 'ck_backup_schedule_gdrive_sync_mode'
          ) THEN
            ALTER TABLE backup_schedule_config
              ADD CONSTRAINT ck_backup_schedule_gdrive_sync_mode
              CHECK (gdrive_sync_mode IN ('folder', 'rclone'));
          END IF;
          IF NOT EXISTS (
            SELECT 1 FROM pg_constraint WHERE conname = 'ck_backup_schedule_frequency'
          ) THEN
            ALTER TABLE backup_schedule_config
              ADD CONSTRAINT ck_backup_schedule_frequency
              CHECK (schedule_frequency IN ('daily', 'weekly'));
          END IF;
          IF NOT EXISTS (
            SELECT 1 FROM pg_constraint WHERE conname = 'ck_backup_schedule_day_of_week'
          ) THEN
            ALTER TABLE backup_schedule_config
              ADD CONSTRAINT ck_backup_schedule_day_of_week
              CHECK (schedule_day_of_week IS NULL OR (schedule_day_of_week >= 0 AND schedule_day_of_week <= 6));
          END IF;
          IF NOT EXISTS (
            SELECT 1 FROM pg_constraint WHERE conname = 'ck_backup_schedule_gdrive_retention'
          ) THEN
            ALTER TABLE backup_schedule_config
              ADD CONSTRAINT ck_backup_schedule_gdrive_retention
              CHECK (gdrive_retention_count IS NULL OR gdrive_retention_count >= 0);
          END IF;
        END $$;
        """
    )


def downgrade() -> None:
    op.execute(
        "ALTER TABLE backup_schedule_config DROP CONSTRAINT IF EXISTS ck_backup_schedule_gdrive_retention"
    )
    op.execute(
        "ALTER TABLE backup_schedule_config DROP CONSTRAINT IF EXISTS ck_backup_schedule_day_of_week"
    )
    op.execute(
        "ALTER TABLE backup_schedule_config DROP CONSTRAINT IF EXISTS ck_backup_schedule_frequency"
    )
    op.execute(
        "ALTER TABLE backup_schedule_config DROP CONSTRAINT IF EXISTS ck_backup_schedule_gdrive_sync_mode"
    )
    op.execute(
        "ALTER TABLE backup_schedule_config DROP COLUMN IF EXISTS gdrive_retention_count"
    )
    op.execute(
        "ALTER TABLE backup_schedule_config DROP COLUMN IF EXISTS schedule_day_of_week"
    )
    op.execute(
        "ALTER TABLE backup_schedule_config DROP COLUMN IF EXISTS schedule_frequency"
    )
    op.execute(
        "ALTER TABLE backup_schedule_config DROP COLUMN IF EXISTS gdrive_local_path"
    )
    op.execute(
        "ALTER TABLE backup_schedule_config DROP COLUMN IF EXISTS gdrive_sync_mode"
    )
