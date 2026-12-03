"""Shared safety guard for scripts that write to the database.

A seed/bootstrap/cleanup script must never silently target a production-like
database. The guard is deliberately conservative:

* a database whose name contains ``test`` is allowed;
* ``lovely_tech_pos`` (production-like) always requires
  ``LTPOS_ALLOW_NON_TEST_DB=1``;
* any other non-test / empty / unparseable database name also requires the flag.

Exit code 2 is used for a refused run, matching the other operator scripts.

This module used to live at ``scripts/_db_safety.py``. It moved into the
backend package so packaged builds do not depend on the repository's
``scripts/`` folder. ``scripts/_db_safety.py`` is now a thin re-export for
backwards compatibility.
"""
from __future__ import annotations

import os
import sys

from sqlalchemy.engine.url import make_url

ALLOW_ENV = "LTPOS_ALLOW_NON_TEST_DB"


def database_name(database_url: str) -> str:
    """Best-effort database name for operator-facing output."""
    raw = (database_url or "").strip()
    if not raw:
        return "(empty)"
    try:
        return make_url(raw).database or "(empty)"
    except Exception:
        return "(unparseable)"


def print_target(script_name: str, database_url: str) -> str:
    """Show which database the process will touch before it touches anything."""
    name = database_name(database_url)
    print(f"{script_name} - target DB: {name}")
    return name


def assert_safe_target(
    database_url: str,
    *,
    allow_non_test: bool | None = None,
    script_name: str = "script",
) -> None:
    """Refuse to continue against a non-test DB without explicit approval."""
    name = database_name(database_url)
    allow_flag = os.environ.get(ALLOW_ENV) == "1"
    allow = allow_flag or allow_non_test is True
    is_test_db = "test" in name.lower()
    is_production_db = "lovely_tech_pos" in name.lower() or (not is_test_db and not allow)

    if is_production_db and not allow:
        print(f"ERROR: Refusing to run against non-test DB: {name}")
        print(f"{script_name} writes data and MUST NOT run against a production")
        print("database without explicit approval.")
        print("")
        print(f"If this is INTENTIONAL, set {ALLOW_ENV}=1 and re-run.")
        print("For testing, use lovely_tech_test* databases only.")
        sys.exit(2)
