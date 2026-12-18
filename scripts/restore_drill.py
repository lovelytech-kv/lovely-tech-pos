#!/usr/bin/env python3
"""Thin CLI wrapper for the importable restore drill (Chunk 18b-fix).

The real implementation now lives in :mod:`app.backup.drill`, inside the
backend package. That is the same code ``POST /backup/run-drill`` imports, so
the drill behaves identically in development and in the packaged EXE (which
has no Python interpreter or ``scripts/`` folder).

This wrapper exists for operators and for backwards compatibility::

    python scripts/restore_drill.py
    python scripts/restore_drill.py --backup-file=C:/path/to/backup.ltbak
    python scripts/restore_drill.py --keep
    python scripts/restore_drill.py --force

Exit codes:
    0  DRILL PASS (restored DB dropped unless --keep)
    1  DRILL FAIL (restored DB kept for inspection)
    2  the drill could not start (bad arguments, missing tools/backup/DB)

IMPORTANT: a drill compares the restored backup with the *current* source
database.  Create a fresh verified backup immediately before running a drill,
otherwise rows added since that backup will show up as mismatches.  See
``docs/restore-drill.md``.
"""
from __future__ import annotations

import os
import sys
import time
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = REPO_ROOT / "backend"
os.environ.setdefault("LTPOS_ENV_FILE", str(BACKEND_DIR / ".env"))
sys.path.insert(0, str(BACKEND_DIR))

from app.backup import drill as _drill  # noqa: E402
from app.backup.drill import (  # noqa: E402,F401
    DROP_BASE_DELAY_SECONDS,
    DROP_MAX_ATTEMPTS,
    EXIT_FAIL,
    EXIT_PASS,
    EXIT_USAGE,
    PROTECTED_DB_NAME,
    REQUIRED_TOOLS,
    RESTORE_DB_NAME,
    SPOT_CHECK_ROWS,
    DrillConfigError,
    DrillFailure,
    DrillResult,
    _connect,
    _elapsed,
    _is_pg_dump_deparse_equivalent,
    _money,
    _normalise_constraint_definition,
    _print_header,
    _print_timings,
    app_user_can_create_database,
    assert_restore_target,
    build_maintenance_url,
    build_restore_url,
    build_superuser_maintenance_url,
    check_schema_drift,
    create_restore_database,
    createdb_permission_error,
    database_exists,
    database_name,
    find_latest_v2_backup,
    parse_args,
    record_drill_audit,
    resolve_maintenance_url,
    resolve_tools,
    restore_database_user_count,
    run_restore_drill,
    snapshot_source,
    superuser_credentials,
    validate_restored,
)

# Tests and older callers monkeypatch ``restore_drill._run`` / ``time.sleep``.
# Keep these names in this module and inject them at call time so monkeypatching
# still observes the retry behaviour.


def _run(cmd, *, timeout: int, label: str):
    return _drill._run(cmd, timeout=timeout, label=label)


def drop_restore_database(
    tools,
    maintenance_url,
    *,
    max_attempts: int = DROP_MAX_ATTEMPTS,
    base_delay: float = DROP_BASE_DELAY_SECONDS,
) -> None:
    return _drill.drop_restore_database(
        tools,
        maintenance_url,
        max_attempts=max_attempts,
        base_delay=base_delay,
        runner=_run,
        sleep_fn=time.sleep,
    )


def main(argv: list[str] | None = None) -> int:
    if hasattr(sys.stdout, "reconfigure"):
        try:
            sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        except Exception:  # pragma: no cover - best effort for Windows consoles
            pass
    try:
        args = parse_args(argv)
    except DrillConfigError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return EXIT_USAGE

    result = run_restore_drill(
        backup_file_path=args.backup_file,
        force=args.force,
        keep=args.keep,
        echo=print,
    )
    if result.ok:
        return EXIT_PASS
    return EXIT_USAGE if result.status == "ERROR" else EXIT_FAIL


if __name__ == "__main__":
    raise SystemExit(main())
