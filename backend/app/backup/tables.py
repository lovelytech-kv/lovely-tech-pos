"""Tables compared by the restore drill.

Shared by the backup writer (which records append-only counts at dump start)
and ``scripts/restore_drill.py`` (which validates the restored copy), so the
two sides can never drift apart.
"""
from __future__ import annotations

# Business tables whose row counts are compared during a restore drill.
# ``login_events`` is included because it is append-only: a login during a
# backup would otherwise look like a missing row in the restored copy.
COUNT_TABLES = (
    "users",
    "sales",
    "sale_lines",
    "purchases",
    "purchase_lines",
    "ledger_entries",
    "audit_log",
    "invoice_templates",
    "items",
    "login_events",
)

# Tables that legitimately grow while a backup is running. Their restored
# count is allowed to differ from the count captured at dump start by this
# tolerance, and the live source is allowed to have grown since the backup.
APPEND_ONLY_COUNT_TABLES = frozenset({"audit_log", "login_events"})

# A backup taken at the same moment as the dump can gain a handful of audit /
# login rows before pg_dump takes its snapshot. Five rows is deliberately
# small: real data loss still fails the drill.
COUNT_TOLERANCE = 5
