"""Saved custom reports (Chunk 28).

Revision ID: 0061_saved_reports
Revises: 0060_user_preferences
Create Date: 2026-12-05

Admins can build a report by choosing a whitelisted set of columns for a
report type (SALES / PURCHASES / REPAIRS / ITEMS), save it by name, and run it
again later against live data.  ``columns_json`` stores the ordered column
keys and ``filters_json`` stores the validated filter object.  The API never
interpolates user text into SQL; column keys are resolved through a server-side
whitelist.

Every statement is idempotent. Downgrade drops the index and table.
"""
from alembic import op

revision = '0061_saved_reports'
down_revision = '0060_user_preferences'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS saved_reports (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            name VARCHAR(100) NOT NULL,
            description TEXT,
            columns_json JSONB NOT NULL,
            filters_json JSONB,
            report_type VARCHAR(32) NOT NULL,
            created_by UUID REFERENCES users(id) ON DELETE SET NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        """
    )
    op.execute(
        'CREATE INDEX IF NOT EXISTS ix_saved_reports_created_by '
        'ON saved_reports(created_by)'
    )
    op.execute(
        'CREATE INDEX IF NOT EXISTS ix_saved_reports_type '
        'ON saved_reports(report_type)'
    )


def downgrade() -> None:
    op.execute('DROP INDEX IF EXISTS ix_saved_reports_type')
    op.execute('DROP INDEX IF EXISTS ix_saved_reports_created_by')
    op.execute('DROP TABLE IF EXISTS saved_reports')
