"""Automatic backup schedule configuration (Chunk 18a)

Revision ID: 0055_backup_schedule
Revises: 0054_ledger_entry_date_local
Create Date: 2026-12-02

One config row per branch. The default row for MAIN is disabled (safe default:
nothing starts backing up until an admin explicitly turns it on). The SQL is
idempotent so a partially applied migration can be re-run safely.
"""
from alembic import op

revision = '0055_backup_schedule'
down_revision = '0054_ledger_entry_date_local'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS backup_schedule_config (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          branch_id UUID NOT NULL REFERENCES branches(id),
          enabled BOOLEAN NOT NULL DEFAULT FALSE,
          schedule_time VARCHAR(5) NOT NULL DEFAULT '23:00',
          timezone VARCHAR(32) NOT NULL DEFAULT 'Asia/Colombo',
          gdrive_enabled BOOLEAN NOT NULL DEFAULT FALSE,
          gdrive_remote VARCHAR(64) NOT NULL DEFAULT 'gdrive',
          gdrive_folder VARCHAR(128) NOT NULL DEFAULT 'Lovely Tech',
          last_backup_at TIMESTAMPTZ,
          last_backup_success_at TIMESTAMPTZ,
          last_backup_error TEXT,
          last_upload_at TIMESTAMPTZ,
          last_upload_success_at TIMESTAMPTZ,
          last_upload_error TEXT,
          last_attempt_at TIMESTAMPTZ,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_by UUID REFERENCES users(id),
          UNIQUE(branch_id)
        )
        """
    )
    op.execute(
        'CREATE INDEX IF NOT EXISTS ix_backup_schedule_config_branch '
        'ON backup_schedule_config(branch_id)'
    )
    # Seed the MAIN branch only when it already exists. A fresh install has no
    # branch until setup runs; the service creates the row lazily in that case.
    op.execute(
        """
        INSERT INTO backup_schedule_config
          (branch_id, enabled, schedule_time, timezone, gdrive_enabled,
           gdrive_remote, gdrive_folder, updated_at)
        SELECT id, FALSE, '23:00', 'Asia/Colombo', FALSE,
               'gdrive', 'Lovely Tech', NOW()
        FROM branches
        WHERE code = 'MAIN'
        LIMIT 1
        ON CONFLICT (branch_id) DO NOTHING
        """
    )


def downgrade() -> None:
    op.execute('DROP INDEX IF EXISTS ix_backup_schedule_config_branch')
    op.execute('DROP TABLE IF EXISTS backup_schedule_config')
