"""Enforce one day session per branch and business date.

Revision ID: 0065_day_session_unique
Revises: 0064_receipt_warranty
Create Date: 2026-12-16

D-05: concurrent Day Start requests could both observe "no open session" and
insert two day_sessions rows for the same (branch_id, business_date).  This
migration adds a database unique constraint so the race cannot create duplicate
sessions.

Backward compatibility / data safety
------------------------------------
Existing duplicate rows are NOT deleted or rewritten.  The migration first
scans for duplicates.  If any exist it fails loudly, lists every duplicate
branch/date and day_session id, and tells the admin how to resolve them
manually before re-running the migration.  No historical data is touched.

The constraint is added idempotently so a partially-applied database (or one
that already has the constraint from a manual repair) can converge safely.
"""
from alembic import op
import sqlalchemy as sa

revision = "0065_day_session_unique"
down_revision = "0064_receipt_warranty"
branch_labels = None
depends_on = None

CONSTRAINT_NAME = "uq_day_sessions_branch_date"


def find_duplicate_day_sessions(connection) -> list[dict]:
    """Return duplicate (branch_id, business_date) groups with their row ids.

    Read-only helper shared by the migration and its regression tests.
    """
    rows = connection.execute(sa.text("""
        SELECT branch_id::text AS branch_id,
               business_date::text AS business_date,
               array_agg(id::text ORDER BY id::text) AS day_session_ids,
               COUNT(*)::int AS duplicate_count
        FROM day_sessions
        GROUP BY branch_id, business_date
        HAVING COUNT(*) > 1
        ORDER BY business_date, branch_id
    """)).mappings().all()
    return [dict(row) for row in rows]


def _raise_for_duplicates(duplicates: list[dict]) -> None:
    if not duplicates:
        return
    details = "; ".join(
        f"branch_id={row['branch_id']} business_date={row['business_date']} "
        f"ids=[{', '.join(row['day_session_ids'])}]"
        for row in duplicates
    )
    raise RuntimeError(
        "Cannot add unique constraint uq_day_sessions_branch_date: duplicate "
        "day_sessions rows exist for the same branch and business date. No data "
        "was deleted or modified. Resolve these duplicates manually (identify "
        "the authoritative session and archive/adjust the others with admin "
        "approval), then re-run the migration. Duplicates: " + details
    )


def upgrade() -> None:
    bind = op.get_bind()
    _raise_for_duplicates(find_duplicate_day_sessions(bind))
    bind.execute(sa.text(f"""
        DO $$
        BEGIN
          IF NOT EXISTS (
            SELECT 1 FROM pg_constraint WHERE conname = '{CONSTRAINT_NAME}'
          ) AND NOT EXISTS (
            SELECT 1 FROM pg_class
            WHERE relname = '{CONSTRAINT_NAME}' AND relkind = 'i'
          ) THEN
            ALTER TABLE day_sessions
            ADD CONSTRAINT {CONSTRAINT_NAME} UNIQUE (branch_id, business_date);
          END IF;
        END $$;
    """))


def downgrade() -> None:
    bind = op.get_bind()
    bind.execute(sa.text(f"""
        DO $$
        BEGIN
          IF EXISTS (
            SELECT 1 FROM pg_constraint WHERE conname = '{CONSTRAINT_NAME}'
          ) THEN
            ALTER TABLE day_sessions DROP CONSTRAINT {CONSTRAINT_NAME};
          END IF;
        END $$;
    """))
