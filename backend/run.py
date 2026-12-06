"""PyInstaller entry point for the packaged Lovely Tech POS backend.

Development still uses ``uvicorn app.main:app`` directly; this file exists so a
frozen executable can start the same ASGI app with the bundle's own Alembic
configuration and a deployment ``.env`` outside the read-only bundle.

Alembic's ``script_location = alembic`` is relative to the current working
directory, so when frozen we ``chdir`` into ``sys._MEIPASS`` (the onedir
``_internal`` folder) where ``alembic.ini`` and the ``alembic/`` tree are
bundled. ``app.core.config`` resolves ``.env`` from an absolute
``LTPOS_ENV_FILE`` first, so the working-directory change cannot silently pick
up the wrong database (the 17b/17c incidents).

Chunk 30a — auto-migrate before serving traffic. A fresh shop install has an
empty database and no ``alembic_version`` row; previously the installer had to
run ``alembic upgrade head`` by hand, and a missed step crashed the POS on
missing tables. ``main`` now compares the database revision with the migration
head bundled in the EXE and upgrades only when needed. A failed migration is
fatal: serving HTTP against a half-migrated schema would corrupt real shop data.

A fresh upgrade is staged at 0049 first so the never-released ImportMapping
tables (which migration 0050 indexes but no migration creates) can be
pre-created from the schema snapshot; see ``app.db.import_bootstrap``.
"""
from __future__ import annotations

import logging
import os
import sys
from pathlib import Path

# When frozen, sys._MEIPASS is the extracted bundle directory (PyInstaller 6
# onedir: ``dist/lovely-tech-backend/_internal``).
if getattr(sys, "frozen", False):
    BASE_DIR = Path(getattr(sys, "_MEIPASS", Path(sys.executable).parent))
    os.chdir(BASE_DIR)
else:
    BASE_DIR = Path(__file__).resolve().parent


def _runtime_log_path() -> Path:
    """Durable log used when the windowed EXE has no console streams."""
    configured = os.environ.get("LTPOS_BACKEND_LOG")
    if configured and configured.strip():
        return Path(configured.strip())
    install_dir = os.environ.get("LTPOS_INSTALL_DIR", r"C:\ProgramData\LovelyTechPOS")
    return Path(install_dir) / "logs" / "backend.log"


def _ensure_console_streams() -> None:
    """Give ``console=False`` builds a place to write diagnostics.

    A PyInstaller windowed EXE has ``sys.stdout``/``sys.stderr`` set to
    ``None``. Unhandled logging calls either drop the message or, worse, hide
    the reason a fresh install refused to start. Point both streams at a
    per-install log file (never the read-only bundle) so startup and migration
    failures remain reportable by the shop operator.
    """
    if sys.stdout is not None and sys.stderr is not None:
        return

    try:
        path = _runtime_log_path()
        path.parent.mkdir(parents=True, exist_ok=True)
        stream = open(path, "a", encoding="utf-8", buffering=1)
    except OSError:
        # Last resort: never let a missing stream crash the backend.
        stream = open(os.devnull, "w", encoding="utf-8")

    if sys.stdout is None:
        sys.stdout = stream
    if sys.stderr is None:
        sys.stderr = stream


_ensure_console_streams()


def _handle_generate_env(argv: list[str]) -> None:
    """Support ``lovely-tech-backend.exe --generate-env`` from the installer.

    This runs before ``app.core.config`` is imported, so the freshly written
    file is the one the next start will read.
    """
    if "--generate-env" not in argv:
        return

    from app.core.env_bootstrap import ensure_default_env, env_file_path

    path = ensure_default_env(force="--force" in argv)
    if path is None:
        print(f"Failed to create .env at {env_file_path()}", file=sys.stderr)
        raise SystemExit(1)
    print(path)
    raise SystemExit(0)


_handle_generate_env(sys.argv)


def _bootstrap_deployment_env() -> None:
    """Point the app at the installer-created ProgramData ``.env``.

    Chunk 32/34 — a fresh SERVER install has a bundled PostgreSQL cluster but
    no hand-written environment file. Create the default one from the
    installer's credentials before ``app.core.config`` insists on
    ``DATABASE_URL``. This is what removes the last manual PowerShell step.

    An explicit ``LTPOS_ENV_FILE`` is never replaced. Creation is allowed when:
    * the installer wrote ``server-mode`` (provisioned SERVER),
    * a mode flag is set (diagnostics/tests), or
    * ``db_credentials.json`` exists (the installer got far enough to create
      the database role; the marker may have been lost after a failed hook).

    A bare source checkout with none of those signals is left alone: creating
    a file there could silently point a developer at ProgramData.
    """
    explicit = os.environ.get("LTPOS_ENV_FILE")
    if explicit:
        # The installer passes this path. Create it in place when missing so
        # the explicit path does not turn into a fatal "file not found".
        if Path(explicit).is_file():
            return
        from app.core.env_bootstrap import (
            credentials_path,
            ensure_default_env,
            server_provisioning_enabled,
        )

        if not (server_provisioning_enabled() or credentials_path().is_file()):
            return
        created = ensure_default_env()
        if created is None:
            return
        os.environ["LTPOS_ENV_FILE"] = str(created)
        return

    candidates = [
        Path(os.environ.get("LTPOS_INSTALL_DIR", r"C:\ProgramData\LovelyTechPOS")) / ".env",
        BASE_DIR / ".env",
    ]
    existing = next((candidate for candidate in candidates if candidate.is_file()), None)
    if existing is not None:
        os.environ.setdefault("LTPOS_ENV_FILE", str(existing))
        return

    from app.core.env_bootstrap import (
        credentials_path,
        ensure_default_env,
        server_provisioning_enabled,
    )

    if not (server_provisioning_enabled() or credentials_path().is_file()):
        return
    created = ensure_default_env()
    if created is not None:
        os.environ.setdefault("LTPOS_ENV_FILE", str(created))
        print(f"[env] created deployment environment at {created}", file=sys.stderr)


_bootstrap_deployment_env()

import uvicorn  # noqa: E402  (must come after the cwd/env setup)

from app.core.config import settings  # noqa: E402
from app.core.logging import configure_logging  # noqa: E402
from app.main import app  # noqa: E402

log = logging.getLogger("app.auto_migrate")

# Record for operators and tests: the actual SQL migration happens before the
# HTTP server starts, but ``app.main`` already configured JSON logging.
configure_logging()


def _alembic_config():
    """Return an Alembic ``Config`` pointing at the bundled migration tree.

    The ini keeps ``script_location = alembic`` (relative). When the process
    runs from a directory that does not contain the migration tree (for example
    ``python backend/run.py`` from the repo root) we resolve it against
    ``BASE_DIR`` explicitly. The frozen EXE changes into ``sys._MEIPASS``, so the
    relative value works there unchanged.
    """
    from alembic.config import Config

    ini_path = BASE_DIR / "alembic.ini"
    if not ini_path.is_file():
        raise FileNotFoundError(f"Bundled alembic.ini not found: {ini_path}")

    config = Config(str(ini_path))
    if not (Path.cwd() / "alembic").is_dir():
        config.set_main_option("script_location", str(BASE_DIR / "alembic"))
    return config


def _database_versions(connection) -> set[str]:
    """Current rows in ``alembic_version``; empty when the table is absent."""
    from sqlalchemy import inspect, text

    inspector = inspect(connection)
    if not inspector.has_table("alembic_version"):
        return set()
    return {str(row[0]) for row in connection.execute(text("SELECT version_num FROM alembic_version"))}


def _format_versions(versions: set[str]) -> str:
    return ",".join(sorted(versions)) if versions else "none"


def _create_engine():
    from sqlalchemy import create_engine
    from sqlalchemy.pool import NullPool

    return create_engine(
        settings.database_url,
        poolclass=NullPool,
        connect_args={"connect_timeout": 10},
    )


def _current_versions() -> set[str]:
    engine = _create_engine()
    try:
        with engine.connect() as connection:
            return _database_versions(connection)
    finally:
        engine.dispose()


def _is_at_or_before_0049(current: set[str], script: ScriptDirectory) -> bool:
    """True when the database has not yet applied migration 0050."""
    if not current:
        return True
    ancestors = {rev.revision for rev in script.walk_revisions("base", "0049_receipt_options")}
    return current.issubset(ancestors)


def run_auto_migrate() -> dict[str, str]:
    """Bring the database to the Alembic head shipped in this build.

    Returns a small result dict (also used by tests). Raises on connection or
    migration failure so ``main`` can exit before uvicorn binds the port.
    """
    from alembic import command
    from alembic.script import ScriptDirectory

    config = _alembic_config()
    script = ScriptDirectory.from_config(config)
    heads = set(script.get_heads())
    if not heads:
        raise RuntimeError("No Alembic migration heads found in the bundled alembic/versions")

    current = _current_versions()
    if current == heads:
        result = {
            "event": "auto_migrate",
            "status": "skipped",
            "version": _format_versions(current),
        }
        log.info("auto-migrate skipped: schema already at head", extra=result)
        return result

    previous = _format_versions(current)
    log.info(
        "auto-migrate starting",
        extra={
            "event": "auto_migrate",
            "status": "starting",
            "version": previous,
            "target": _format_versions(heads),
        },
    )

    # Migration 0050 indexes two tables that the never-released ImportMapping
    # feature owns; no migration creates them. Bring the schema to 0049 first,
    # pre-create those tables with the snapshot shape, then continue to head.
    if _is_at_or_before_0049(current, script):
        if current != {"0049_receipt_options"}:
            command.upgrade(config, "0049_receipt_options")
        engine = _create_engine()
        try:
            with engine.begin() as connection:
                from app.db.import_bootstrap import ensure_legacy_import_tables

                created = ensure_legacy_import_tables(connection)
        finally:
            engine.dispose()
        if created:
            log.info(
                "auto-migrate bootstrapped legacy import tables",
                extra={
                    "event": "auto_migrate_bootstrap",
                    "status": "success",
                    "tables": ",".join(created),
                },
            )

    command.upgrade(config, "head")

    migrated = _current_versions()
    result = {
        "event": "auto_migrate",
        "status": "success",
        "version": _format_versions(migrated),
    }
    log.info("auto-migrate complete", extra=result)
    return result


def _parent_pid() -> int | None:
    raw = os.environ.get("LTPOS_PARENT_PID", "").strip()
    if not raw:
        return None
    try:
        pid = int(raw)
    except ValueError:
        return None
    return pid if pid > 0 else None


def _parent_is_alive(pid: int) -> bool:
    """True when the desktop-shell process that spawned us is still running.

    ``os.kill(pid, 0)`` is unsafe on Windows (Python implements non-console
    signals with TerminateProcess), so query the process handle directly.
    """
    if sys.platform != "win32":
        return True
    import ctypes
    from ctypes import wintypes

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel32.OpenProcess.restype = wintypes.HANDLE
    kernel32.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    kernel32.WaitForSingleObject.restype = wintypes.DWORD
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel32.CloseHandle.restype = wintypes.BOOL

    synchronize = 0x00100000
    wait_timeout = 0x00000102
    error_access_denied = 5

    handle = kernel32.OpenProcess(synchronize, False, pid)
    if not handle:
        # Access denied still means the process exists.
        return ctypes.get_last_error() == error_access_denied
    try:
        return kernel32.WaitForSingleObject(handle, 0) == wait_timeout
    finally:
        kernel32.CloseHandle(handle)


def _start_parent_watchdog() -> None:
    """Exit the backend if the desktop shell crashes.

    Tauri calls ``stop_backend`` on a normal exit. An unhandled shell crash
    skips that hook, so the backend would otherwise keep the API port and
    PostgreSQL work alive as an orphan. The shell passes ``LTPOS_PARENT_PID``
    when it spawns this EXE (Task Scheduler starts have no parent id and are
    left alone).
    """
    pid = _parent_pid()
    if pid is None or sys.platform != "win32":
        return

    import threading
    import time

    def watch() -> None:
        misses = 0
        while True:
            time.sleep(2)
            if _parent_is_alive(pid):
                misses = 0
                continue
            misses += 1
            if misses >= 2:
                log.warning(
                    "desktop shell process %s exited; stopping orphaned backend",
                    pid,
                )
                try:
                    sys.stdout.flush()
                    sys.stderr.flush()
                except Exception:
                    pass
                os._exit(0)

    threading.Thread(target=watch, name="ltpos-parent-watchdog", daemon=True).start()


def main() -> None:
    try:
        run_auto_migrate()
    except Exception as exc:  # noqa: BLE001 — a broken schema must stop startup
        log.error(
            "auto-migrate failed; refusing to start uvicorn",
            extra={
                "event": "auto_migrate",
                "status": "failed",
                "error_type": type(exc).__name__,
                "error": str(exc)[:2000],
            },
        )
        # Flush stdout/stderr before exiting so the failure reaches the shop log.
        try:
            sys.stdout.flush()
            sys.stderr.flush()
        except Exception:
            pass
        sys.exit(1)

    # A crash of the Tauri shell must not orphan this process for the next
    # boot (the shell also kills us on a graceful exit).
    _start_parent_watchdog()

    uvicorn.run(
        app,
        host=os.environ.get("LTPOS_HOST", settings.api_host),
        port=int(os.environ.get("LTPOS_PORT", settings.api_port or 8000)),
        log_config=None,  # JSON logging is configured inside app.main
        access_log=False,  # RequestContextMiddleware logs access
    )


if __name__ == "__main__":
    main()
