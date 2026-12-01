"""Root-level test safety guard.

Tests must never write to a production-like database.  Two incidents happened
because a pytest run from the repo root resolved ``.env`` from the CWD, found
nothing, and fell back to a hard-coded ``lovely_tech_pos`` URL.

This module runs before test collection and:

1. points ``LTPOS_ENV_FILE`` at ``backend/.env`` when it exists, so
   ``app.core.config`` resolves the real test configuration from any CWD;
2. refuses to start when ``DATABASE_URL`` (process environment) names a
   non-test database;
3. re-checks the *effective* settings, covering values read from an env file.
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent
BACKEND_DIR = REPO_ROOT / "backend"

# Force backend/.env before any test imports app config.
_backend_env = BACKEND_DIR / ".env"
if _backend_env.exists() and "LTPOS_ENV_FILE" not in os.environ:
    os.environ["LTPOS_ENV_FILE"] = str(_backend_env)

from sqlalchemy.engine.url import make_url  # noqa: E402


def _assert_test_database(db_url: str, *, source: str) -> None:
    try:
        db_name = make_url(db_url).database or ""
    except Exception:  # noqa: BLE001 - unparseable is refused by the app itself
        return
    if "test" in db_name.lower():
        return
    raise RuntimeError(
        "SAFETY: Tests must run against a test database "
        f"(name containing 'test'). Configured DB = '{db_name}' from {source}. "
        "Refusing to run. Use lovely_tech_test* and point LTPOS_ENV_FILE at "
        "backend/.env."
    )


# 1. Explicit process-environment overrides (wins over the env file in settings).
_process_db_url = os.getenv("DATABASE_URL") or os.getenv("LTPOS_DATABASE_URL")
if _process_db_url:
    _assert_test_database(_process_db_url, source="the process environment")

# 2. Effective settings (covers values that came from backend/.env).
#    Importing config is intentional: a missing/unreadable .env must fail loudly
#    here, before a single test can touch a database.
sys.path.insert(0, str(BACKEND_DIR))
from app.core.config import database_name, settings  # noqa: E402

_assert_test_database(
    settings.database_url,
    source=f"the effective configuration (env file: {os.getenv('LTPOS_ENV_FILE', 'backend/.env')})",
)

# Exposed for diagnostics in test output.
TEST_DATABASE_NAME = database_name(settings.database_url)
