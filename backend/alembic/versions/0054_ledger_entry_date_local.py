"""Ledger entry_date uses the shop's local calendar day

Revision ID: 0054_ledger_entry_date_local
Revises: 0053_ledger_entries
Create Date: 2026-12-01

Chunk 17b (Q8=A). ``entry_date`` is the business date used by every report
window. It must be the shop's local date (Asia/Colombo, UTC+5:30), not the UTC
date: a movement at 02:00 local is still the previous day in UTC, so the old
UTC-based date pushed it into the wrong day's report.

This migration is a one-time backfill of historical rows. It is naturally
idempotent: re-running the same UPDATE on the same input produces the same
dates, so a partially applied migration converges safely. The ledger remains
append-only; this UPDATE only repairs the derived report-date column.
"""
from alembic import op
import sqlalchemy as sa

revision = '0054_ledger_entry_date_local'
down_revision = '0053_ledger_entries'
branch_labels = None
depends_on = None

LOCAL_EXPR = "(occurred_at AT TIME ZONE 'Asia/Colombo')::date"
UTC_EXPR = "(occurred_at AT TIME ZONE 'UTC')::date"


def upgrade() -> None:
    conn = op.get_bind()
    pending = conn.execute(
        sa.text(f"SELECT count(*) FROM ledger_entries WHERE entry_date <> {LOCAL_EXPR}")
    ).scalar()
    conn.execute(
        sa.text(f"UPDATE ledger_entries SET entry_date = {LOCAL_EXPR} WHERE entry_date <> {LOCAL_EXPR}")
    )
    print(f"0054: {pending} ledger row(s) moved to the Asia/Colombo local date")


def downgrade() -> None:
    conn = op.get_bind()
    pending = conn.execute(
        sa.text(f"SELECT count(*) FROM ledger_entries WHERE entry_date <> {UTC_EXPR}")
    ).scalar()
    conn.execute(
        sa.text(f"UPDATE ledger_entries SET entry_date = {UTC_EXPR} WHERE entry_date <> {UTC_EXPR}")
    )
    print(f"0054 downgrade: {pending} ledger row(s) reverted to the UTC date")
