"""Durable Google Drive upload queue (Chunk 18a)

Revision ID: 0056_backup_upload_queue
Revises: 0055_backup_schedule
Create Date: 2026-12-02

One row per verified backup. The queue lives in PostgreSQL so a restart or a
power cut never loses a pending upload. ``UNIQUE(backup_point_id)`` makes the
insert idempotent: a backup can never be queued twice.
"""
from alembic import op

revision = '0056_backup_upload_queue'
down_revision = '0055_backup_schedule'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS backup_upload_queue (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          backup_point_id UUID NOT NULL REFERENCES backup_points(id),
          branch_id UUID NOT NULL REFERENCES branches(id),
          status VARCHAR(16) NOT NULL DEFAULT 'PENDING',
          attempts INT NOT NULL DEFAULT 0,
          next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          last_error TEXT,
          remote_path TEXT,
          remote_sha256 VARCHAR(64),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          CONSTRAINT ck_backup_upload_queue_status
            CHECK (status IN ('PENDING','IN_PROGRESS','SUCCESS','FAILED','ABANDONED')),
          UNIQUE(backup_point_id)
        )
        """
    )
    op.execute(
        'CREATE INDEX IF NOT EXISTS ix_backup_upload_queue_status_next '
        'ON backup_upload_queue(status, next_attempt_at)'
    )


def downgrade() -> None:
    op.execute('DROP INDEX IF EXISTS ix_backup_upload_queue_status_next')
    op.execute('DROP TABLE IF EXISTS backup_upload_queue')
