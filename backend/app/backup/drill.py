"""Importable disaster-recovery restore drill.

This is the packaged-build-safe implementation of the drill that used to live
only in ``scripts/restore_drill.py``. It restores the newest ``.ltbak`` backup
into a throw-away database (``lovely_tech_restore_test``), validates it against
the configured source database, then drops it again. The source database is only
ever read (``default_transaction_read_only=on``); ``lovely_tech_pos`` is never a
valid restore target.

The module deliberately contains **no** import or subprocess reference to
``scripts/``. External binaries (``createdb``, ``dropdb``, ``pg_restore``) are
still executed through subprocess because they are PostgreSQL tools, not Python:

* development: ``python scripts/restore_drill.py`` is a thin CLI wrapper around
  :func:`run_restore_drill`;
* packaged EXE: ``POST /backup/run-drill`` imports this module and calls
  :func:`run_restore_drill` directly, so the app never re-launches itself.

What is validated
-----------------
1. Row counts for users, sales, sale_lines, purchases, purchase_lines,
   ledger_entries, audit_log, invoice_templates and items.
2. Five random sales (invoice_no -> grand_total) and five random ledger
   entries (id -> amount, movement_kind, source_id).
3. ``alembic_version`` in the restored DB equals the source DB.
4. The bundled expected schema snapshot reports CLEAN against the restored DB
   (skipped with a log line when the snapshot is not bundled).
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import tempfile
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path
from typing import Callable

import psycopg
from sqlalchemy.engine import URL, make_url

from app.backup import schema_drift
from app.backup.service import MAGIC_V2, BackupError, decrypt_backup_file, libpq_url
from app.backup.tables import APPEND_ONLY_COUNT_TABLES, COUNT_TABLES, COUNT_TOLERANCE
from app.core.config import settings

RESTORE_DB_NAME = "lovely_tech_restore_test"  # deliberately not configurable
PROTECTED_DB_NAME = "lovely_tech_pos"          # never a valid restore target
SPOT_CHECK_ROWS = 5
REQUIRED_TOOLS = ("psql", "createdb", "dropdb", "pg_restore")

EXIT_PASS = 0
EXIT_FAIL = 1
EXIT_USAGE = 2

DROP_MAX_ATTEMPTS = 3
DROP_BASE_DELAY_SECONDS = 0.5


class DrillConfigError(RuntimeError):
    """The drill cannot start (bad arguments or environment). Exit code 2."""


class DrillFailure(RuntimeError):
    """The drill started but a step/validation failed. Exit code 1."""


@dataclass
class DrillResult:
    """Structured result shared by the CLI and the HTTP endpoint."""

    ok: bool
    status: str  # PASS | FAIL | ERROR
    elapsed_seconds: float
    stages: dict[str, float] = field(default_factory=dict)
    validation_issues: list[str] = field(default_factory=list)
    log_lines: list[str] = field(default_factory=list)
    restore_db_kept: bool = False
    backup_path: str | None = None

    @property
    def log_text(self) -> str:
        return "\n".join(self.log_lines)


# ---------------------------------------------------------------------------
# Safety / URL helpers
# ---------------------------------------------------------------------------
def assert_restore_target(name: str) -> None:
    """Refuse anything except the single hard-coded drill database name."""
    lowered = (name or "").strip().lower()
    if lowered == PROTECTED_DB_NAME:
        raise DrillConfigError(
            f"REFUSING TO TOUCH {PROTECTED_DB_NAME}: it is the production-like database. "
            "A restore drill only ever writes to "
            f"{RESTORE_DB_NAME}."
        )
    if PROTECTED_DB_NAME in lowered:
        raise DrillConfigError(
            f"REFUSING TO TOUCH a database whose name contains {PROTECTED_DB_NAME!r}: {name!r}"
        )
    if lowered != RESTORE_DB_NAME:
        raise DrillConfigError(
            f"Restore target must be exactly {RESTORE_DB_NAME!r} (got {name!r}). "
            "The name is fixed on purpose so a typo can never overwrite real data."
        )


def database_name(database_url: str) -> str:
    try:
        return make_url(database_url).database or ""
    except Exception:  # noqa: BLE001 - operator-facing output only
        return ""


def build_restore_url(source_url: str) -> str:
    """Same server/credentials as the source, different database name."""
    url = make_url(source_url)
    restore_url = url.set(database=RESTORE_DB_NAME)
    # Keep the original driver prefix; psql helpers get libpq_url() below.
    return restore_url.render_as_string(hide_password=False)


def build_maintenance_url(source_url: str) -> str:
    """Connection URL for createdb/dropdb (the always-present postgres DB)."""
    return make_url(source_url).set(database="postgres").render_as_string(hide_password=False)


def superuser_credentials() -> tuple[str, str | None]:
    """Resolve the PostgreSQL superuser used for createdb/dropdb.

    Resolution order for the user name: ``LTPOS_PG_SUPERUSER``/``PG_SUPERUSER``
    settings, then the installer's ``db_credentials.json`` ``superuser`` key,
    then ``postgres``. For the password: settings, then the installer's
    ``superuser_password`` key, then ``None`` so local trust auth / pgpass can
    authenticate without a password.
    """
    username = (getattr(settings, "pg_superuser", "") or "").strip()
    password = (getattr(settings, "pg_superuser_password", "") or "").strip()
    if not username or not password:
        try:
            from app.core.env_bootstrap import stored_credentials

            credentials = stored_credentials()
        except Exception:  # noqa: BLE001 - missing credentials file is normal in dev
            credentials = {}
        if not username:
            stored_user = credentials.get("superuser")
            if isinstance(stored_user, str) and stored_user.strip():
                username = stored_user.strip()
        if not password:
            stored_password = credentials.get("superuser_password")
            if isinstance(stored_password, str) and stored_password:
                password = stored_password
    return username or "postgres", password or None


def build_superuser_maintenance_url(source_url: str) -> str:
    """Maintenance URL that connects as the configured PostgreSQL superuser."""
    url = make_url(source_url)
    username, password = superuser_credentials()
    superuser_url = URL.create(
        drivername=url.drivername,
        username=username,
        password=password,
        host=url.host,
        port=url.port,
        database="postgres",
        query=url.query,
    )
    return superuser_url.render_as_string(hide_password=False)


def _probe_maintenance_url(url: str) -> None:
    with _connect(url, autocommit=True) as conn:
        conn.execute("SELECT 1")


def app_user_can_create_database(maintenance_url: str) -> bool:
    """Whether the app role has CREATEDB/SUPERUSER for the restore drill."""
    try:
        with _connect(maintenance_url, autocommit=True) as conn:
            row = conn.execute(
                "SELECT rolsuper OR rolcreatedb FROM pg_roles WHERE rolname = current_user"
            ).fetchone()
        return bool(row and row[0])
    except Exception:  # noqa: BLE001 - caller reports the actionable error
        return False


def createdb_permission_error(source_url: str) -> str:
    """Actionable error for an app role that cannot create the drill DB."""
    parsed = make_url(source_url)
    app_user = parsed.username or "lovely_pos"
    return (
        f"Restore drill cannot create/drop {RESTORE_DB_NAME}: PostgreSQL role "
        f"'{app_user}' does not have CREATEDB and the superuser connection is "
        f"unavailable. Grant the privilege with: ALTER ROLE {app_user} CREATEDB; "
        "or configure superuser access in backend/.env "
        "(LTPOS_PG_SUPERUSER / LTPOS_PG_SUPERUSER_PASSWORD) or in "
        r"C:\ProgramData\LovelyTechPOS\db_credentials.json"
        " (superuser / superuser_password)."
    )


def resolve_maintenance_url(
    source_url: str,
    *,
    probe: Callable[[str], None] | None = None,
) -> tuple[str, bool]:
    """Pick the maintenance connection for createdb/dropdb.

    Prefer the ``postgres`` superuser (settings, installer credentials or local
    trust auth); if that connection is unavailable, fall back to the
    application role. Returns ``(maintenance_url, using_superuser)``.
    """
    probe = probe or _probe_maintenance_url
    superuser_url = build_superuser_maintenance_url(source_url)
    try:
        probe(superuser_url)
        return superuser_url, True
    except Exception:  # noqa: BLE001 - fall back to the app role below
        pass
    return build_maintenance_url(source_url), False


def _is_permission_failure(exc: BaseException) -> bool:
    detail = str(exc).lower()
    return any(
        phrase in detail
        for phrase in (
            "permission denied",
            "must be owner",
            "insufficient privilege",
            "not permitted",
        )
    )


def _connect(url: str, *, read_only: bool = False, autocommit: bool = False):
    options = "-c default_transaction_read_only=on" if read_only else None
    try:
        conn = psycopg.connect(
            libpq_url(url),
            connect_timeout=10,
            options=options,
            autocommit=autocommit,
        )
    except psycopg.Error as exc:
        raise DrillConfigError(f"Cannot connect to database {database_name(url)!r}: {exc}") from exc
    return conn


def record_drill_audit(
    source_url: str,
    *,
    passed: bool,
    duration_seconds: float,
    backup_path: Path | None,
    failure_reason: str | None = None,
    emit: Callable[[str], None] | None = None,
) -> None:
    """Write RESTORE_DRILL_PASS/FAIL to the source audit_log (best-effort).

    The drill's own validation never writes to the source database. This one
    audit row is the exception: it lets the Backup screen show when the last
    drill ran and whether it passed. A failure here is reported as a warning
    and never changes the drill's result.
    """
    payload = {
        "status": "PASS" if passed else "FAIL",
        "duration_seconds": round(duration_seconds, 2),
        "backup_filename": backup_path.name if backup_path else None,
        "backup_path": str(backup_path) if backup_path else None,
        "restored_database": RESTORE_DB_NAME,
    }
    if failure_reason:
        payload["failure_reason"] = failure_reason[:2000]
    try:
        with _connect(source_url, autocommit=True) as conn:
            conn.execute(
                "INSERT INTO audit_log "
                "(id, action_type, entity_type, timestamp, after_json) "
                "VALUES (%s, %s, 'RESTORE_DRILL', %s, %s::json)",
                (
                    uuid.uuid4(),
                    "RESTORE_DRILL_PASS" if passed else "RESTORE_DRILL_FAIL",
                    datetime.now(timezone.utc),
                    json.dumps(payload),
                ),
            )
    except Exception as exc:  # noqa: BLE001 - audit must never fail the drill
        if emit is not None:
            emit(f" WARNING: could not write restore-drill audit row: {exc}")


# ---------------------------------------------------------------------------
# PostgreSQL CLI helpers
# ---------------------------------------------------------------------------
def resolve_tools() -> dict[str, str]:
    tools: dict[str, str] = {}
    missing: list[str] = []
    from app.core.pg_tools import find_pg_tool, searched_pg_locations

    for name in REQUIRED_TOOLS:
        # Chunk 13c — prefer the installer's bundled PostgreSQL binaries
        # (auto-detected relative to the EXE), then PATH, then a system
        # PostgreSQL installation so a packaged install never depends on a
        # manual PATH edit.
        path = find_pg_tool(name)
        if path:
            tools[name] = path
        else:
            missing.append(name)
    if missing:
        checked = ", ".join(searched_pg_locations())
        raise DrillConfigError(
            "pg tools not found in bundled path or PATH. "
            f"Checked: [{checked}]. Missing: {', '.join(missing)}. "
            "Install the PostgreSQL client tools (or add the install's "
            "pgsql\\bin folder to PATH) and retry."
        )
    return tools


def _run(cmd: list[str], *, timeout: int, label: str) -> subprocess.CompletedProcess:
    try:
        proc = subprocess.run(cmd, env=os.environ.copy(), capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired as exc:
        raise DrillFailure(f"{label} timed out after {timeout}s") from exc
    if proc.returncode != 0:
        detail = (proc.stderr or proc.stdout or "").strip()
        raise DrillFailure(f"{label} failed (exit {proc.returncode}): {detail}")
    return proc


def database_exists(source_url: str) -> bool:
    with _connect(source_url, read_only=True) as conn:
        row = conn.execute("SELECT 1 FROM pg_database WHERE datname = %s", (RESTORE_DB_NAME,)).fetchone()
    return row is not None


def restore_database_user_count(restore_url: str) -> int:
    """Rows in the existing drill DB; 0 when it has no users table yet.

    A connection failure is *not* treated as "empty": if we cannot inspect the
    existing database we must refuse rather than drop something unknown.
    """
    with _connect(restore_url, autocommit=True) as conn:
        try:
            row = conn.execute("SELECT count(*) FROM users").fetchone()
        except psycopg.errors.UndefinedTable:
            return 0
        return int(row[0]) if row else 0


def drop_restore_database(
    tools: dict[str, str],
    maintenance_url: str,
    *,
    max_attempts: int = DROP_MAX_ATTEMPTS,
    base_delay: float = DROP_BASE_DELAY_SECONDS,
    runner: Callable[..., object] | None = None,
    sleep_fn: Callable[[float], None] | None = None,
) -> None:
    """Drop the drill DB, retrying briefly while autovacuum releases its connection.

    ``dropdb --force`` can fail with "permission denied to terminate process"
    when autovacuum reconnects between the terminate and drop steps. That is
    transient; retrying 3 times (0.5s, 1.0s backoff) avoids turning a validated
    PASS into a false failure. A real, persistent failure still fails after the
    final attempt so the drill never loops forever.
    """
    assert_restore_target(RESTORE_DB_NAME)
    runner = runner or _run
    sleep_fn = sleep_fn or time.sleep
    cmd = [
        tools["dropdb"],
        "--if-exists",
        "--force",
        "--maintenance-db",
        libpq_url(maintenance_url),
        RESTORE_DB_NAME,
    ]
    last_error = ""
    for attempt in range(1, max_attempts + 1):
        try:
            runner(cmd, timeout=120, label="drop restore database")
            return
        except DrillFailure as exc:
            last_error = str(exc)
            if attempt >= max_attempts:
                break
            delay = base_delay * (2 ** (attempt - 1))
            print(
                f"  dropdb attempt {attempt}/{max_attempts} failed ({last_error}); "
                f"retrying in {delay:.1f}s..."
            )
            sleep_fn(delay)
    raise DrillFailure(
        f"drop restore database failed after {max_attempts} attempt(s): {last_error}"
    )


def create_restore_database(
    tools: dict[str, str],
    maintenance_url: str,
    *,
    owner: str | None = None,
) -> None:
    assert_restore_target(RESTORE_DB_NAME)
    cmd = [tools["createdb"], "--maintenance-db", libpq_url(maintenance_url)]
    if owner:
        # When createdb runs as the postgres superuser, hand the throw-away DB
        # to the application role so pg_restore/validation can keep using the
        # source credentials and own the restored objects.
        cmd.append(f"--owner={owner}")
    cmd.append(RESTORE_DB_NAME)
    _run(cmd, timeout=120, label="create restore database")


# ---------------------------------------------------------------------------
# Backup selection
# ---------------------------------------------------------------------------
def _is_v2_backup(path: Path) -> bool:
    try:
        with path.open("rb") as handle:
            return handle.read(len(MAGIC_V2)) == MAGIC_V2
    except OSError:
        return False


def find_latest_v2_backup(backup_dir: Path) -> Path:
    if not backup_dir.is_dir():
        raise DrillConfigError(f"Backup folder not found: {backup_dir}")
    candidates = sorted(
        (p for p in backup_dir.glob("*.ltbak") if p.is_file()),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    for candidate in candidates:
        if _is_v2_backup(candidate):
            return candidate
    raise DrillConfigError(
        f"No .ltbak V2 backup found in {backup_dir}. "
        "Create a backup first (Shift End / Day End, or POST /api/v1/backup/create)."
    )


# ---------------------------------------------------------------------------
# Source snapshot + validation
# ---------------------------------------------------------------------------
def _money(value) -> Decimal:
    return Decimal(str(value))


def snapshot_source(source_url: str) -> dict:
    """Read the source once, read-only, before the restore starts."""
    with _connect(source_url, read_only=True) as conn:
        counts = {
            table: int(conn.execute(f"SELECT count(*) FROM {table}").fetchone()[0])
            for table in COUNT_TABLES
        }
        sales = conn.execute(
            "SELECT invoice_no, grand_total FROM sales "
            "WHERE invoice_no IS NOT NULL ORDER BY random() LIMIT %s",
            (SPOT_CHECK_ROWS,),
        ).fetchall()
        ledger = conn.execute(
            "SELECT id, amount, movement_kind, source_id FROM ledger_entries "
            "ORDER BY random() LIMIT %s",
            (SPOT_CHECK_ROWS,),
        ).fetchall()
        versions = sorted(row[0] for row in conn.execute("SELECT version_num FROM alembic_version").fetchall())
    return {"counts": counts, "sales": sales, "ledger": ledger, "alembic": versions}


_CAST_RE = re.compile(r"::\s*[A-Za-z_][A-Za-z0-9_]*(?:\s+[A-Za-z_][A-Za-z0-9_]*)*(?:\[\])?")


def _normalise_constraint_definition(sql: str) -> str:
    """Loose normalisation used only to tolerate pg_dump cast/deparse rewrites.

    pg_dump writes the source expression, but PostgreSQL re-parses it on restore
    and deparses it with explicit per-element casts, e.g.::

        source   : ... ANY ((ARRAY['80mm'::character varying])::text[])
        restored : ... ANY (ARRAY[('80mm'::character varying)::text])

    These are the same constraint.  Stripping casts, parentheses and whitespace
    makes the two forms comparable; anything that still differs is real drift.
    """
    text = _CAST_RE.sub("", sql or "")
    return re.sub(r"[\s()]+", "", text)


def _is_pg_dump_deparse_equivalent(item: dict) -> bool:
    """True only when a constraint definition or partial-index WHERE predicate
    differs solely by PostgreSQL pg_dump/pg_restore cast & parenthesis deparsing.
    """
    kind = item.get("kind")
    changes = item.get("changes") or {}
    if kind == "constraint_diff" and set(changes) == {"definition"}:
        pair = changes["definition"]
    elif kind == "index_diff" and set(changes) == {"where"}:
        pair = changes["where"]
    else:
        return False
    expected = pair.get("expected")
    actual = pair.get("actual")
    if not expected or not actual:
        return False
    return _normalise_constraint_definition(expected) == _normalise_constraint_definition(actual)


def check_schema_drift(
    restore_url: str,
    *,
    emit: Callable[[str], None] | None = None,
) -> list[str]:
    """Compare the restored DB with the bundled expected schema snapshot.

    The snapshot is optional in a packaged build. If it is not present the
    drill logs that the extra check was skipped and still validates row counts,
    spot checks and the alembic version. No Python subprocess is ever spawned.
    """
    emit = emit or (lambda _line: None)
    expected_path = schema_drift.default_expected_path()
    if expected_path is None:
        emit("  Schema drift check: skipped (expected_schema.json not bundled)")
        return []
    try:
        expected = schema_drift.load_expected_schema(expected_path)
    except Exception as exc:  # noqa: BLE001 - operator-facing diagnostic
        emit(f"  Schema drift check: skipped (cannot read {expected_path.name}: {exc})")
        return []
    if expected is None:
        emit("  Schema drift check: skipped (expected_schema.json not bundled)")
        return []

    try:
        actual = schema_drift.collect_live_schema(restore_url)
    except Exception as exc:  # noqa: BLE001
        return [f"schema drift check could not inspect the restored DB: {exc}"]

    drift = schema_drift.compare_schemas(expected, actual)
    tolerated = [item for item in drift if _is_pg_dump_deparse_equivalent(item)]
    remaining = [item for item in drift if not _is_pg_dump_deparse_equivalent(item)]

    emit(f"  Schema drift check ({expected_path.name}):")
    if drift:
        emit(f"    DRIFT: {len(drift)} difference(s)")
        for item in remaining:
            emit(f"      {schema_drift.format_drift_line(item)}")
        for item in tolerated:
            emit(
                f"      {schema_drift.format_drift_line(item)}"
                "  [tolerated: semantically identical, pg_dump deparse only]"
            )
    else:
        emit("    DRIFT: none")

    failures: list[str] = []
    if remaining:
        failures.append(f"schema drift check: {len(remaining)} real schema difference(s)")
    if not drift:
        emit("    RESULT: CLEAN")
    elif not remaining:
        emit(f"    RESULT: CLEAN ({len(tolerated)} pg_dump deparse-only difference(s) tolerated)")
    else:
        emit("    RESULT: DRIFT DETECTED")
    return failures


def validate_restored(
    *,
    restore_url: str,
    source_snapshot: dict,
    backup_metadata: dict | None = None,
    emit: Callable[[str], None] | None = None,
) -> list[str]:
    """Return a list of human-readable failures (empty means everything matched)."""
    emit = emit or (lambda _line: None)
    failures: list[str] = []
    captured_counts = (backup_metadata or {}).get("counts_at_dump_start") or {}

    # autocommit: one missing/broken table must not abort the rest of the checks.
    with _connect(restore_url, autocommit=True) as conn:
        emit("  Row counts (restored vs captured-at-dump-start / source):")
        for table in COUNT_TABLES:
            source_expected = source_snapshot["counts"][table]
            captured = captured_counts.get(table)
            append_only = table in APPEND_ONLY_COUNT_TABLES
            if append_only:
                expected = int(captured) if captured is not None else source_expected
                label = "captured" if captured is not None else "source"
            else:
                expected = source_expected
                label = "source"
            try:
                actual = int(conn.execute(f"SELECT count(*) FROM {table}").fetchone()[0])
            except psycopg.Error as exc:
                failures.append(f"{table}: cannot count rows in restored DB ({exc})")
                emit(f"    {table:<18} {label}={expected:>7} restored=  ERROR   FAIL")
                continue
            if append_only:
                # Append-only tables can grow between the pre-dump count and the
                # pg_dump snapshot. The restored copy must still contain at
                # least the rows that existed when the backup started.
                ok = actual >= expected - COUNT_TOLERANCE
                if not ok:
                    origin = "captured_at_dump_start" if captured is not None else "source"
                    failures.append(
                        f"{table}: {origin}={expected} restored={actual} "
                        f"(tolerance {COUNT_TOLERANCE})"
                    )
                # The live source must not have lost rows the backup captured.
                if captured is not None and source_expected < expected - COUNT_TOLERANCE:
                    failures.append(
                        f"{table}: source has fewer rows than the backup captured "
                        f"(source={source_expected} captured={expected})"
                    )
                counts = (
                    f"captured={expected:>7} source={source_expected:>7}"
                    if captured is not None
                    else f"source={expected:>7}"
                )
                emit(
                    f"    {table:<18} {counts} restored={actual:>7} "
                    f"{'OK' if ok else 'MISMATCH'}"
                )
            else:
                ok = expected == actual
                if not ok:
                    failures.append(f"{table}: source={expected} restored={actual}")
                emit(
                    f"    {table:<18} source={expected:>7} restored={actual:>7} "
                    f"{'OK' if ok else 'MISMATCH'}"
                )

        emit(f"  Spot-check {len(source_snapshot['sales'])} random sales (invoice_no -> grand_total):")
        if not source_snapshot["sales"]:
            emit("    (no sales rows in source - skipped)")
        for invoice_no, expected_total in source_snapshot["sales"]:
            try:
                rows = conn.execute(
                    "SELECT grand_total FROM sales WHERE invoice_no = %s", (invoice_no,)
                ).fetchall()
            except psycopg.Error as exc:
                failures.append(f"sales spot-check could not run: {exc}")
                emit(f"    (sales spot-check aborted: {exc})")
                break
            if len(rows) != 1:
                failures.append(f"sale {invoice_no}: expected 1 row in restored DB, found {len(rows)}")
                emit(f"    {invoice_no:<22} FAIL (found {len(rows)} row(s))")
                continue
            actual_total = rows[0][0]
            ok = _money(expected_total) == _money(actual_total)
            if not ok:
                failures.append(
                    f"sale {invoice_no}: grand_total source={expected_total} restored={actual_total}"
                )
            emit(f"    {invoice_no:<22} {str(actual_total):>12} {'OK' if ok else 'MISMATCH'}")

        emit(f"  Spot-check {len(source_snapshot['ledger'])} random ledger entries (id -> amount/movement_kind/source_id):")
        if not source_snapshot["ledger"]:
            emit("    (no ledger rows in source - skipped)")
        for entry_id, expected_amount, expected_kind, expected_source in source_snapshot["ledger"]:
            try:
                rows = conn.execute(
                    "SELECT amount, movement_kind, source_id FROM ledger_entries WHERE id = %s",
                    (entry_id,),
                ).fetchall()
            except psycopg.Error as exc:
                failures.append(f"ledger spot-check could not run: {exc}")
                emit(f"    (ledger spot-check aborted: {exc})")
                break
            if len(rows) != 1:
                failures.append(f"ledger {entry_id}: expected 1 row in restored DB, found {len(rows)}")
                emit(f"    {str(entry_id):<38} FAIL (found {len(rows)} row(s))")
                continue
            actual_amount, actual_kind, actual_source = rows[0]
            ok = (
                _money(expected_amount) == _money(actual_amount)
                and expected_kind == actual_kind
                and expected_source == actual_source
            )
            if not ok:
                failures.append(
                    f"ledger {entry_id}: source=({expected_amount}, {expected_kind}, {expected_source}) "
                    f"restored=({actual_amount}, {actual_kind}, {actual_source})"
                )
            emit(f"    {str(entry_id):<38} {str(actual_amount):>12} {'OK' if ok else 'MISMATCH'}")

        try:
            restored_versions = sorted(
                row[0] for row in conn.execute("SELECT version_num FROM alembic_version").fetchall()
            )
        except psycopg.Error as exc:
            failures.append(f"alembic_version could not be read from restored DB: {exc}")
            restored_versions = [f"<error: {exc}>"]
        versions_ok = restored_versions == source_snapshot["alembic"]
        if not versions_ok:
            failures.append(
                f"alembic_version: source={source_snapshot['alembic']} restored={restored_versions}"
            )
        emit(
            "  Alembic version:   "
            f"source={source_snapshot['alembic']} restored={restored_versions} "
            f"{'OK' if versions_ok else 'MISMATCH'}"
        )

    failures.extend(check_schema_drift(restore_url, emit=emit))

    return failures


# ---------------------------------------------------------------------------
# CLI arguments (kept here so the script wrapper stays thin)
# ---------------------------------------------------------------------------
def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Restore the latest .ltbak V2 backup into a throw-away database and validate it.",
    )
    parser.add_argument(
        "--backup-file",
        type=Path,
        default=None,
        help="specific .ltbak file (default: newest V2 backup in BACKUP_ROOT)",
    )
    parser.add_argument(
        "--keep",
        action="store_true",
        help=f"keep {RESTORE_DB_NAME} after a PASS (debugging)",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help=f"drop an existing {RESTORE_DB_NAME} that already contains data",
    )
    args = parser.parse_args(argv)
    if args.backup_file is not None:
        args.backup_file = args.backup_file.expanduser()
        if not args.backup_file.exists():
            raise DrillConfigError(f"Backup file not found: {args.backup_file}")
        if not args.backup_file.is_file():
            raise DrillConfigError(f"--backup-file is not a file: {args.backup_file}")
    return args


def _print_header(emit: Callable[[str], None], *, source_url: str, backup_path: Path) -> None:
    emit("=" * 64)
    emit(" LOVELY TECH POS - RESTORE DRILL")
    emit("=" * 64)
    emit(f" Source DB (read-only) : {database_name(source_url)}")
    emit(f" Restore target        : {RESTORE_DB_NAME}")
    emit(f" Never a restore target: {PROTECTED_DB_NAME}")
    emit(f" Backup file           : {backup_path}")
    emit("=" * 64)


def _elapsed(timings: dict[str, float], label: str, started: float) -> None:
    timings[label] = timings.get(label, 0.0) + (time.perf_counter() - started)


def _print_timings(emit: Callable[[str], None], timings: dict[str, float], total: float) -> None:
    emit("-" * 64)
    emit(" Elapsed:")
    for label in ("decrypt", "source snapshot", "drop existing DB", "create DB", "restore", "validation", "cleanup"):
        if label in timings:
            emit(f"   {label:<18} {timings[label]:8.2f}s")
    emit(f"   {'TOTAL':<18} {total:8.2f}s")


# ---------------------------------------------------------------------------
# Drill
# ---------------------------------------------------------------------------
def run_restore_drill(
    backup_file_path: Path | None = None,
    force: bool = False,
    keep: bool = False,
    *,
    echo: Callable[[str], None] | None = None,
) -> DrillResult:
    """Run the complete restore drill and return a structured result.

    ``backup_file_path`` defaults to the newest V2 backup in ``BACKUP_ROOT``.
    ``force`` replaces an existing drill database that already contains data.
    ``keep`` leaves the restored database behind after a PASS for inspection.

    This function never raises for an expected drill/config failure; callers
    inspect ``DrillResult.ok`` / ``status`` instead. ``echo`` (optional) receives
    each log line as it is produced (the CLI passes ``print``).
    """
    lines: list[str] = []

    def emit(line: str = "") -> None:
        lines.append(str(line))
        if echo is not None:
            echo(str(line))

    started_total = time.perf_counter()
    timings: dict[str, float] = {}
    restore_created = False
    restore_url: str | None = None
    source_url: str | None = None
    backup_path: Path | None = None
    audit_written = False
    validation_issues: list[str] = []
    tools: dict[str, str] | None = None

    try:
        tools = resolve_tools()
        source_url = settings.database_url
        source_name = database_name(source_url)
        if not source_name:
            raise DrillConfigError("DATABASE_URL in backend/.env does not name a database")
        if source_name.lower() == RESTORE_DB_NAME:
            raise DrillConfigError(
                f"DATABASE_URL points at the drill database itself ({RESTORE_DB_NAME}); "
                "point it at the real source database."
            )

        restore_url = build_restore_url(source_url)
        assert_restore_target(database_name(restore_url))
        maintenance_url, using_superuser = resolve_maintenance_url(source_url)
        if not using_superuser and not app_user_can_create_database(maintenance_url):
            raise DrillConfigError(createdb_permission_error(source_url))

        if backup_file_path is not None:
            backup_path = Path(backup_file_path).expanduser()
            if not backup_path.exists():
                raise DrillConfigError(f"Backup file not found: {backup_path}")
            if not backup_path.is_file():
                raise DrillConfigError(f"Backup file is not a file: {backup_path}")
        else:
            backup_path = find_latest_v2_backup(Path(settings.backup_root))
        _print_header(emit, source_url=source_url, backup_path=backup_path)

        t0 = time.perf_counter()
        try:
            meta, raw_dump = decrypt_backup_file(backup_path, secret=settings.secret_key)
        except BackupError as exc:
            raise DrillConfigError(f"Cannot read backup file: {exc}") from exc
        _elapsed(timings, "decrypt", t0)

        legacy = bool(meta.get("_legacy"))
        emit(
            f" Backup format         : {meta.get('format')}"
            f"{' (LEGACY V1)' if legacy else ''}"
        )
        emit(f" Backup created        : {meta.get('created_at')}")
        emit(f" Decrypted dump size   : {len(raw_dump):,} bytes")
        if legacy:
            emit(" NOTE: V1 backup - no outer SHA-256 fast-fail; inner SHA-256 verified.")
        emit("-" * 64)

        t0 = time.perf_counter()
        source_snapshot = snapshot_source(source_url)
        _elapsed(timings, "source snapshot", t0)
        emit(
            f" Source snapshot       : {source_snapshot['counts']['sales']} sales, "
            f"{source_snapshot['counts']['ledger_entries']} ledger rows, "
            f"alembic={source_snapshot['alembic']}"
        )

        if database_exists(source_url):
            users = restore_database_user_count(restore_url)
            if users > 0 and not force:
                raise DrillConfigError(
                    f"{RESTORE_DB_NAME} already exists and contains {users} user row(s). "
                    "It may hold someone else's drill data. Re-run with --force to replace it, "
                    "or inspect/drop it manually first."
                )
            t0 = time.perf_counter()
            try:
                drop_restore_database(tools, maintenance_url)
            except DrillFailure as exc:
                if not using_superuser and _is_permission_failure(exc):
                    raise DrillConfigError(createdb_permission_error(source_url)) from exc
                raise
            _elapsed(timings, "drop existing DB", t0)
            emit(f" Existing drill DB     : dropped (users={users})")
        else:
            emit(" Existing drill DB     : none")

        t0 = time.perf_counter()
        app_db_user = make_url(source_url).username
        try:
            create_restore_database(
                tools,
                maintenance_url,
                owner=(app_db_user if using_superuser and app_db_user else None),
            )
        except DrillFailure as exc:
            if not using_superuser and _is_permission_failure(exc):
                raise DrillConfigError(createdb_permission_error(source_url)) from exc
            raise
        restore_created = True
        _elapsed(timings, "create DB", t0)
        emit(f" Created               : {RESTORE_DB_NAME}  ({timings['create DB']:.2f}s)")

        t0 = time.perf_counter()
        with tempfile.TemporaryDirectory(prefix="ltpos-restore-drill-") as temp_dir:
            dump_path = Path(temp_dir) / "restore.dump"
            dump_path.write_bytes(raw_dump)
            _run(
                [
                    tools["pg_restore"],
                    "--no-owner",
                    "--no-privileges",
                    "--exit-on-error",
                    "--dbname",
                    libpq_url(restore_url),
                    str(dump_path),
                ],
                timeout=900,
                label="pg_restore",
            )
        _elapsed(timings, "restore", t0)
        emit(f" Restored              : pg_restore OK  ({timings['restore']:.2f}s)")

        t0 = time.perf_counter()
        emit("-" * 64)
        failures = validate_restored(
            restore_url=restore_url,
            source_snapshot=source_snapshot,
            backup_metadata=meta,
            emit=emit,
        )
        validation_issues = failures
        _elapsed(timings, "validation", t0)

        if failures:
            emit("-" * 64)
            emit(f" VALIDATION FAILED ({len(failures)} issue(s)):")
            for failure in failures:
                emit(f"   - {failure}")
            if any("cannot count rows" in f for f in failures):
                emit(
                    " HINT: row-count mismatches against the live source usually mean the "
                    "backup predates recent changes. Create a fresh backup immediately "
                    "before running the drill."
                )
            record_drill_audit(
                source_url,
                passed=False,
                duration_seconds=time.perf_counter() - started_total,
                backup_path=backup_path,
                failure_reason="; ".join(failures),
                emit=emit,
            )
            audit_written = True
            raise DrillFailure("validation failed")

        if keep:
            emit(f" Keeping               : {RESTORE_DB_NAME} (--keep)")
        else:
            t0 = time.perf_counter()
            try:
                drop_restore_database(tools, maintenance_url)
            except DrillFailure as exc:
                if not using_superuser and _is_permission_failure(exc):
                    raise DrillConfigError(createdb_permission_error(source_url)) from exc
                raise
            restore_created = False
            _elapsed(timings, "cleanup", t0)
            emit(f" Cleanup               : dropped {RESTORE_DB_NAME}  ({timings['cleanup']:.2f}s)")

        total = time.perf_counter() - started_total
        record_drill_audit(
            source_url,
            passed=True,
            duration_seconds=total,
            backup_path=backup_path,
            emit=emit,
        )
        audit_written = True
        _print_timings(emit, timings, total)
        emit("=" * 64)
        emit(f" DRILL PASS in {total:.2f}s")
        return DrillResult(
            ok=True,
            status="PASS",
            elapsed_seconds=round(total, 2),
            stages=timings,
            validation_issues=[],
            log_lines=lines,
            restore_db_kept=restore_created,
            backup_path=str(backup_path) if backup_path else None,
        )

    except DrillConfigError as exc:
        total = time.perf_counter() - started_total
        emit("=" * 64)
        emit(f" ERROR: {exc}")
        emit(" DRILL NOT STARTED")
        return DrillResult(
            ok=False,
            status="ERROR",
            elapsed_seconds=round(total, 2),
            stages=timings,
            validation_issues=validation_issues,
            log_lines=lines,
            restore_db_kept=restore_created,
            backup_path=str(backup_path) if backup_path else None,
        )
    except DrillFailure as exc:
        total = time.perf_counter() - started_total
        if not audit_written and source_url:
            record_drill_audit(
                source_url,
                passed=False,
                duration_seconds=total,
                backup_path=backup_path,
                failure_reason="; ".join(validation_issues) or str(exc),
                emit=emit,
            )
        _print_timings(emit, timings, total)
        emit("=" * 64)
        emit(f" ERROR: {exc}")
        emit(" DRILL FAIL - see above")
        kept = restore_created and not keep
        if kept:
            emit(f" Restore DB kept for inspection: {RESTORE_DB_NAME}")
            emit(" Drop it manually with: dropdb --force " + RESTORE_DB_NAME)
        return DrillResult(
            ok=False,
            status="FAIL",
            elapsed_seconds=round(total, 2),
            stages=timings,
            validation_issues=validation_issues,
            log_lines=lines,
            restore_db_kept=kept,
            backup_path=str(backup_path) if backup_path else None,
        )
    except Exception as exc:  # noqa: BLE001 - never leave an unexplained failure
        total = time.perf_counter() - started_total
        if not audit_written and source_url:
            record_drill_audit(
                source_url,
                passed=False,
                duration_seconds=total,
                backup_path=backup_path,
                failure_reason=f"{type(exc).__name__}: {exc}",
                emit=emit,
            )
        _print_timings(emit, timings, total)
        emit("=" * 64)
        emit(f" ERROR: unexpected failure: {type(exc).__name__}: {exc}")
        emit(" DRILL FAIL - see above")
        kept = restore_created and not keep
        if kept:
            emit(f" Restore DB kept for inspection: {RESTORE_DB_NAME}")
        return DrillResult(
            ok=False,
            status="ERROR",
            elapsed_seconds=round(total, 2),
            stages=timings,
            validation_issues=validation_issues,
            log_lines=lines,
            restore_db_kept=kept,
            backup_path=str(backup_path) if backup_path else None,
        )
