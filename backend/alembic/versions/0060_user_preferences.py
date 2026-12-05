"""Per-user UI preferences (Chunk 27).

Revision ID: 0060_user_preferences
Revises: 0059_error_logs
Create Date: 2026-12-05

A small key/value store attached to a user account.  The first consumer is the
Dashboard widget layout: an Admin can hide or show individual widgets and the
choice must follow that Admin to any laptop.  A generic ``value_json`` column
keeps future preferences (column widths, last report filter, ...) out of the
users table without a migration for every toggle.

Every statement is idempotent. Downgrade drops the index and table.
"""
from alembic import op

revision = '0060_user_preferences'
down_revision = '0059_error_logs'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS user_preferences (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            key VARCHAR(100) NOT NULL,
            value_json JSONB NOT NULL DEFAULT '{}'::jsonb,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            CONSTRAINT uq_user_preferences_user_key UNIQUE (user_id, key)
        )
        """
    )
    op.execute(
        'CREATE INDEX IF NOT EXISTS ix_user_preferences_user '
        'ON user_preferences(user_id)'
    )


def downgrade() -> None:
    op.execute('DROP INDEX IF EXISTS ix_user_preferences_user')
    op.execute('DROP TABLE IF EXISTS user_preferences')
