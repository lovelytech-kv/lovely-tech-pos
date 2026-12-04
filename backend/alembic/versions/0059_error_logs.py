"""Operational error log (Chunk 20).

Revision ID: 0059_error_logs
Revises: 0058_backup_deleted_at
Create Date: 2026-12-04

Captures frontend crashes (window.onerror / unhandled promise rejections /
React error boundary) and unhandled backend 500s so an admin can see a shop
problem before the owner calls support.

This is deliberately separate from ``audit_log``: audit rows answer "who
changed what", error rows are high-volume operational telemetry with their own
resolve workflow.

Every statement is idempotent. Downgrade drops the table and its indexes.
"""
from alembic import op

revision = '0059_error_logs'
down_revision = '0058_backup_deleted_at'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS error_logs (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            branch_id UUID REFERENCES branches(id),
            occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            source VARCHAR(32) NOT NULL CHECK (source IN ('FRONTEND','BACKEND')),
            severity VARCHAR(16) NOT NULL CHECK (severity IN ('ERROR','FATAL','WARN')),
            error_type VARCHAR(128),
            message TEXT NOT NULL,
            stack_trace TEXT,
            context_json JSONB,
            request_id VARCHAR(64),
            user_id UUID REFERENCES users(id),
            resolved BOOLEAN NOT NULL DEFAULT FALSE,
            resolved_at TIMESTAMPTZ,
            resolved_by UUID REFERENCES users(id),
            resolution_note TEXT
        )
        """
    )
    op.execute(
        'CREATE INDEX IF NOT EXISTS ix_error_logs_occurred_at '
        'ON error_logs(occurred_at DESC)'
    )
    op.execute(
        'CREATE INDEX IF NOT EXISTS ix_error_logs_resolved '
        'ON error_logs(resolved) WHERE resolved = FALSE'
    )
    op.execute(
        'CREATE INDEX IF NOT EXISTS ix_error_logs_source_severity '
        'ON error_logs(source, severity)'
    )


def downgrade() -> None:
    op.execute('DROP INDEX IF EXISTS ix_error_logs_source_severity')
    op.execute('DROP INDEX IF EXISTS ix_error_logs_resolved')
    op.execute('DROP INDEX IF EXISTS ix_error_logs_occurred_at')
    op.execute('DROP TABLE IF EXISTS error_logs')
