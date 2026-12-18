"""Create the deployment ``.env`` for a bundled SERVER install.

The NSIS installer provisions a portable PostgreSQL cluster and writes its
credentials to ``C:\\ProgramData\\LovelyTechPOS\\db_credentials.json``. The
backend EXE then needs a matching ``.env`` before ``app.core.config`` is
imported. Requiring an operator to hand-write that file was the remaining
"double-click" gap in v1.0.0.

This module is deliberately dependency free (standard library only) and must
not import ``app.core.config``: it runs *before* settings are loaded.
"""
from __future__ import annotations

import json
import logging
import os
import secrets
import sys
from pathlib import Path
from urllib.parse import quote

log = logging.getLogger("app.env_bootstrap")

DEFAULT_INSTALL_DIR = Path(r"C:\ProgramData\LovelyTechPOS")
ENV_FILENAME = ".env"
CREDENTIALS_FILENAME = "db_credentials.json"
SERVER_MARKER_FILENAME = "server-mode"

DB_HOST = "127.0.0.1"
DB_PORT = 5432
DB_NAME = "lovely_tech_pos"
DB_USER = "lovely_pos"

# Written by the installer into the portable PostgreSQL folder.
DEFAULT_APP_DIR = Path(r"C:\Program Files\Lovely Tech POS")

# Single code-level source of truth for the release version (stdlib-only so
# env_bootstrap can stay independent of app.core.config).
RELEASE_APP_VERSION = "1.1.0"


def install_dir() -> Path:
    """ProgramData root used by the installer, service and desktop shell."""
    configured = os.environ.get("LTPOS_INSTALL_DIR")
    if configured and configured.strip():
        return Path(configured.strip())
    return DEFAULT_INSTALL_DIR


def env_file_path() -> Path:
    """The one deployment ``.env`` this process should create."""
    explicit = os.environ.get("LTPOS_ENV_FILE")
    if explicit and explicit.strip():
        return Path(explicit.strip())
    return install_dir() / ENV_FILENAME


def credentials_path() -> Path:
    return install_dir() / CREDENTIALS_FILENAME


def server_marker_path() -> Path:
    return install_dir() / SERVER_MARKER_FILENAME


def _truthy(value: str | None) -> bool | None:
    if value is None:
        return None
    normalized = value.strip().lower()
    if normalized in {"1", "true", "yes", "on", "server"}:
        return True
    if normalized in {"0", "false", "no", "off", "client"}:
        return False
    return None


def server_provisioning_enabled() -> bool:
    """Whether this process may create a default SERVER ``.env`` by itself.

    * An explicit ``LTPOS_EMBEDDED_BACKEND`` / ``LTPOS_SERVER_MODE`` flag wins.
    * The installer's ``server-mode`` marker means the bundled PostgreSQL
      cluster was provisioned for this machine.
    * A frozen build is assumed to be a SERVER install on first launch; the
      installer always writes the marker, this is only a safety net.

    Source checkouts never auto-create a file: that would silently point a
    developer at the production ProgramData database.
    """
    marker = server_marker_path()
    for variable in ("LTPOS_SERVER_MODE", "LTPOS_EMBEDDED_BACKEND"):
        parsed = _truthy(os.environ.get(variable))
        if parsed is not None:
            return parsed
    if marker.is_file():
        return True
    return bool(getattr(sys, "frozen", False))


def _read_credentials() -> dict:
    path = credentials_path()
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def stored_credentials() -> dict:
    """Read the installer-written credentials file without side effects."""
    return _read_credentials()


def _random_secret(nbytes: int = 32) -> str:
    return secrets.token_urlsafe(nbytes)


def database_password() -> str:
    """Password shared with the PostgreSQL role created by the installer."""
    configured = os.environ.get("LTPOS_DB_PASSWORD")
    if configured:
        return configured

    stored = _read_credentials().get("password")
    if isinstance(stored, str) and stored:
        return stored

    # No installer credentials: generate one and persist it so a later run can
    # still authenticate. The role must already have this password; the
    # installer path always writes db_credentials.json first.
    password = _random_secret(24)
    _write_credentials(
        {
            "version": 1,
            "host": DB_HOST,
            "port": DB_PORT,
            "user": DB_USER,
            "password": password,
            "database": DB_NAME,
            "superuser": "postgres",
        }
    )
    return password


def _write_credentials(payload: dict) -> None:
    path = credentials_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    _atomic_write(path, json.dumps(payload, indent=2) + "\n")


def _atomic_write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f"{path.name}.tmp")
    temporary.write_text(text, encoding="utf-8", newline="\n")
    os.replace(temporary, path)


def app_dir() -> Path:
    """Folder that holds the desktop EXE, the backend and ``pgsql/``."""
    configured = os.environ.get("LTPOS_APP_DIR")
    if configured and configured.strip():
        return Path(configured.strip())
    if getattr(sys, "frozen", False):
        # <install>/backend/lovely-tech-backend.exe -> <install>
        return Path(sys.executable).resolve().parent.parent
    return DEFAULT_APP_DIR


def postgres_bin_dir() -> Path:
    configured = os.environ.get("LTPOS_PG_BIN")
    if configured and configured.strip():
        return Path(configured.strip())
    return app_dir() / "pgsql" / "bin"


def build_env_text(password: str) -> str:
    """Values required by a self-hosted SERVER install."""
    secret_key = _random_secret(32)
    emergency_key = _random_secret(32)
    pg_bin = postgres_bin_dir()
    db_url = (
        f"postgresql+psycopg://{DB_USER}:{quote(password, safe='')}"
        f"@{DB_HOST}:{DB_PORT}/{DB_NAME}"
    )

    lines = [
        "# Generated by Lovely Tech POS installer / generate_env.py.",
        "# Edit only if you move PostgreSQL off this machine.",
        "APP_ENV=production",
        "API_HOST=0.0.0.0",
        "API_PORT=8000",
        f"DATABASE_URL={db_url}",
        f"SECRET_KEY={secret_key}",
        f"POS_EMERGENCY_KEY={emergency_key}",
        "SESSION_TIMEOUT_ADMIN_MINUTES=5",
        "SESSION_TIMEOUT_CASHIER_MINUTES=60",
        "SESSION_ABSOLUTE_TIMEOUT_ADMIN_HOURS=12",
        "SESSION_ABSOLUTE_TIMEOUT_CASHIER_HOURS=12",
        "CRITICAL_REAUTH_REQUIRED=true",
        "CORS_ORIGINS=tauri://localhost,http://tauri.localhost",
        f"BACKUP_ROOT={(install_dir() / 'backups').as_posix()}",
        f"MACHINE_PREFS_FILE={(install_dir() / 'machine_prefs.json').as_posix()}",
        f"INSTANCE_ID_FILE={(install_dir() / 'server-data' / 'instance.json').as_posix()}",
        f"PG_DUMP_BIN={(pg_bin / 'pg_dump.exe').as_posix()}",
        f"PG_RESTORE_BIN={(pg_bin / 'pg_restore.exe').as_posix()}",
        f"PSQL_BIN={(pg_bin / 'psql.exe').as_posix()}",
        "GOOGLE_DRIVE_RCLONE_REMOTE=",
        "GOOGLE_DRIVE_BACKUP_PATH=Lovely-Tech-POS",
        "RCLONE_BIN=rclone",
        "REQUIRE_VERIFIED_BACKUP_FOR_CLOSE=true",
        "BACKUP_CLOSE_MAX_ATTEMPTS=10",
        "BACKUP_CLOSE_REUSE_SECONDS=60",
        "BACKUP_UPLOAD_ATTEMPTS=3",
        "BACKUP_ALTERNATE_TARGET=",
        "BACKUP_SYNC_RETRY_INTERVAL_SECONDS=300",
        "LTPOS_NTP_ENABLED=true",
        "LTPOS_NTP_SERVERS=pool.ntp.org,time.google.com",
        "LTPOS_NTP_INTERVAL_MINUTES=60",
        "LTPOS_CLOCK_DRIFT_WARN_SECONDS=300",
        f"APP_VERSION={RELEASE_APP_VERSION}",
        "PROTOCOL_VERSION=1.0.0",
        "API_VERSION=1",
        "BRANCH_CODE=MAIN",
        "LTPOS_SERVER_MODE=1",
        "",
    ]
    return "\n".join(lines)


def update_env_app_version(path: Path, version: str = RELEASE_APP_VERSION) -> bool:
    """Update only ``APP_VERSION=`` in an existing ``.env`` file.

    Preserves every other line (``DATABASE_URL``, secrets, comments, blank
    lines). When no ``APP_VERSION=`` line is present, the file is left
    untouched so minimal/custom env files stay intact.
    """
    try:
        raw = path.read_text(encoding="utf-8")
    except OSError as exc:
        log.error("could not read deployment .env at %s: %s", path, exc)
        return False

    lines = raw.splitlines()
    changed = False
    new_lines: list[str] = []
    for line in lines:
        stripped = line.strip()
        if stripped.startswith("APP_VERSION="):
            current = stripped.split("=", 1)[1].strip()
            if current != version:
                new_lines.append(f"APP_VERSION={version}")
                changed = True
            else:
                new_lines.append(line)
        else:
            new_lines.append(line)

    if not changed:
        return False

    trailing_newline = "\n" if raw.endswith(("\n", "\r\n")) else ""
    try:
        _atomic_write(path, "\n".join(new_lines) + trailing_newline)
    except OSError as exc:
        log.error("could not update APP_VERSION in %s: %s", path, exc)
        return False
    return True


def ensure_default_env(force: bool = False) -> Path | None:
    """Create the deployment ``.env`` if it does not exist.

    When an existing ``.env`` contains an older ``APP_VERSION=`` line, only
    that key is updated to ``RELEASE_APP_VERSION`` while all other values
    (``DATABASE_URL``, secrets, etc.) are preserved verbatim.

    Returns the file path when it exists (created or already present), or
    ``None`` when creation was not possible. Errors are logged, never raised:
    losing the ability to write ProgramData should surface as a normal
    configuration failure with a readable path, not an installer crash.
    """
    path = env_file_path()
    if path.is_file() and not force:
        update_env_app_version(path)
        return path

    try:
        password = database_password()
        _atomic_write(path, build_env_text(password))
    except OSError as exc:
        log.error(
            "could not write deployment .env at %s: %s",
            path,
            exc,
        )
        return None
    return path


def main(argv: list[str] | None = None) -> int:
    """``python -m app.core.env_bootstrap`` / ``--generate-env`` helper."""
    args = list(sys.argv[1:] if argv is None else argv)
    force = "--force" in args
    path = ensure_default_env(force=force)
    if path is None:
        print(
            f"Could not create deployment .env under {install_dir()}",
            file=sys.stderr,
        )
        return 1
    print(path)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
