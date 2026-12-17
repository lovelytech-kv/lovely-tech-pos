"""Prepare the isolated PostgreSQL database used by the Playwright E2E suite.

Target resolution (first hit wins):
  1. ``E2E_DATABASE_URL``
  2. ``DATABASE_URL`` / ``LTPOS_DATABASE_URL`` from the process environment
  3. ``DATABASE_URL`` / ``LTPOS_DATABASE_URL`` from ``backend/.env``
  ...with the database name replaced by ``lovely_tech_e2e_test`` for 2/3.

Safety:
  * The resolved database name must contain ``test``.
  * ``--reset`` additionally requires the name to contain both ``e2e`` and
    ``test``, so it can never drop ``lovely_tech_test15`` or production.
"""
from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys
from pathlib import Path

from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url

ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT / "backend"
DEFAULT_E2E_DB = "lovely_tech_e2e_test"
_SAFE_DB_NAME = re.compile(r"^[A-Za-z0-9_]+$")


def _read_env_file(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.is_file():
        return values
    for raw in path.read_text(encoding="utf-8", errors="replace").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        values[key.strip()] = value.strip().strip('"').strip("'")
    return values


def resolve_target_url() -> str:
    direct = (os.getenv("E2E_DATABASE_URL") or "").strip()
    if direct:
        url = direct
    else:
        env_file = _read_env_file(BACKEND / ".env")
        base = (
            os.getenv("DATABASE_URL")
            or os.getenv("LTPOS_DATABASE_URL")
            or env_file.get("DATABASE_URL")
            or env_file.get("LTPOS_DATABASE_URL")
        )
        if not base:
            raise SystemExit(
                "No database URL found. Set E2E_DATABASE_URL, provide DATABASE_URL, "
                "or create backend/.env with DATABASE_URL pointing at a test database."
            )
        url = make_url(base).set(database=DEFAULT_E2E_DB).render_as_string(hide_password=False)

    parsed = make_url(url)
    name = parsed.database or ""
    if not _SAFE_DB_NAME.match(name):
        raise SystemExit(f"SAFETY: Refusing unsafe E2E database name '{name}'.")
    if "test" not in name.lower():
        raise SystemExit(
            f"SAFETY: E2E database name must contain 'test'. Resolved database = '{name}'."
        )
    return url


def _database_exists(conn, name: str) -> bool:
    return conn.execute(
        text("SELECT 1 FROM pg_database WHERE datname = :name"), {"name": name}
    ).scalar() is not None


def _current_revision(url: str) -> str | None:
    engine = create_engine(url, pool_pre_ping=True)
    try:
        with engine.connect() as conn:
            has_table = conn.execute(
                text(
                    "SELECT 1 FROM information_schema.tables "
                    "WHERE table_schema = 'public' AND table_name = 'alembic_version'"
                )
            ).scalar()
            if not has_table:
                return None
            return conn.execute(text("SELECT version_num FROM alembic_version LIMIT 1")).scalar()
    finally:
        engine.dispose()


def _run_alembic(url: str, target: str) -> None:
    env = dict(os.environ)
    env["DATABASE_URL"] = url
    env["LTPOS_ALLOW_MISSING_ENV"] = "1"
    env.setdefault("APP_ENV", "test")
    env.pop("LTPOS_DATABASE_URL", None)
    subprocess.run(
        [sys.executable, "-m", "alembic", "upgrade", target],
        cwd=str(BACKEND),
        env=env,
        check=True,
    )


def _bootstrap_legacy_import_tables(url: str) -> None:
    """Create the legacy import_* tables expected by migration 0050 on fresh DBs.

    Mirrors backend/run.py's startup migrator: upgrade to 0049, pre-create the
    unreleased ImportMapping tables recorded in the schema snapshot, then let
    0050+ run normally.
    """
    if str(BACKEND) not in sys.path:
        sys.path.insert(0, str(BACKEND))
    from app.db.import_bootstrap import ensure_legacy_import_tables

    engine = create_engine(url)
    try:
        with engine.begin() as connection:
            created = ensure_legacy_import_tables(connection)
        if created:
            print(f"Bootstrapped legacy import tables: {', '.join(created)}")
    finally:
        engine.dispose()


def prepare_database(url: str, *, reset: bool) -> str:
    parsed = make_url(url)
    name = parsed.database or ""
    if reset and not ("e2e" in name.lower() and "test" in name.lower()):
        raise SystemExit(
            "SAFETY: --reset requires an E2E test database whose name contains both "
            f"'e2e' and 'test'. Resolved database = '{name}'."
        )

    maintenance_url = parsed.set(database="postgres")
    engine = create_engine(maintenance_url, isolation_level="AUTOCOMMIT")
    try:
        with engine.connect() as conn:
            if reset:
                conn.execute(
                    text(
                        "SELECT pg_terminate_backend(pid) FROM pg_stat_activity "
                        "WHERE datname = :name AND pid <> pg_backend_pid()"
                    ),
                    {"name": name},
                )
                conn.execute(text(f'DROP DATABASE IF EXISTS "{name}"'))
                conn.execute(text(f'CREATE DATABASE "{name}"'))
                print(f"Reset E2E database: {name}")
            elif not _database_exists(conn, name):
                conn.execute(text(f'CREATE DATABASE "{name}"'))
                print(f"Created E2E database: {name}")
            else:
                print(f"Using existing E2E database: {name}")
    finally:
        engine.dispose()

    current = _current_revision(url)
    if current is None or str(current) < "0050":
        _run_alembic(url, "0049_receipt_options")
        _bootstrap_legacy_import_tables(url)
    _run_alembic(url, "head")
    print(f"E2E database ready at migration head: {name}")
    return name


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--reset",
        action="store_true",
        help="Drop/recreate the E2E test database before migrating (requires 'e2e' and 'test' in its name).",
    )
    args = parser.parse_args()
    url = resolve_target_url()
    prepare_database(url, reset=args.reset)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
