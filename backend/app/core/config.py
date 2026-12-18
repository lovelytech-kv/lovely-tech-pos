"""Application settings.

Environment-file resolution is deliberately independent of the current working
directory.  Before this was hardened, ``env_file`` was the literal ``".env"``,
so running a command from the repo root silently fell back to a hard-coded
``lovely_tech_pos`` database URL.  Two production incidents (17b and 17c) came
from exactly that path.

Resolution order (first existing wins):

1. ``LTPOS_ENV_FILE`` (explicit). Absolute paths are used as-is; relative
   paths are tried against the CWD and then ``backend/``. A missing explicit
   file is an error — there is no silent fallback to another environment.
2. ``backend/.env`` (next to this package), found from ``__file__`` so it works
   from any working directory.
3. ``./.env`` (legacy CWD fallback) with a loud warning.
4. No file at all: refuse to start, unless ``LTPOS_ALLOW_MISSING_ENV=1`` is set
   for a deployment that supplies every value through the process environment.

``DATABASE_URL`` has no default. It must come from the environment file or the
process environment; there is no hard-coded database to fall back to.
"""
from __future__ import annotations

import json
import logging
import os
import re
from pathlib import Path

from pydantic import AliasChoices, Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from app.core.env_bootstrap import RELEASE_APP_VERSION

BACKEND_DIR = Path(__file__).resolve().parents[2]  # .../backend
ENV_FILE_VAR = "LTPOS_ENV_FILE"
ALLOW_MISSING_ENV_VAR = "LTPOS_ALLOW_MISSING_ENV"

log = logging.getLogger("app.config")


def resolve_env_file() -> Path | None:
    """Return the one environment file to load, or ``None`` when explicitly allowed."""
    explicit = os.getenv(ENV_FILE_VAR)
    if explicit:
        raw = Path(explicit).expanduser()
        if raw.is_absolute():
            path = raw
        else:
            # Accept both "backend/.env" (from the repo root) and ".env"
            # (from anywhere). Absolute paths are the recommended form.
            tried = [Path.cwd() / raw, (BACKEND_DIR / raw).resolve()]
            path = next((candidate for candidate in tried if candidate.is_file()), None)
            if path is None:
                raise RuntimeError(
                    f"{ENV_FILE_VAR} points to a file that does not exist. "
                    f"Tried: {', '.join(str(item) for item in tried)}. "
                    "Refusing to start with a half-configured environment."
                )
        if not path.is_file():
            raise RuntimeError(
                f"{ENV_FILE_VAR} points to a file that does not exist: {path}. "
                "Refusing to start with a half-configured environment."
            )
        return path

    backend_env = BACKEND_DIR / ".env"
    if backend_env.is_file():
        return backend_env

    cwd_env = Path.cwd() / ".env"
    if cwd_env.is_file():
        log.warning(
            "No backend/.env found; using legacy CWD environment file %s. "
            "Move it to backend/.env or set %s to an absolute path.",
            cwd_env,
            ENV_FILE_VAR,
        )
        return cwd_env

    if os.getenv(ALLOW_MISSING_ENV_VAR) == "1":
        log.warning(
            "No .env file found; %s=1 allows startup from the process "
            "environment only. DATABASE_URL must still be provided.",
            ALLOW_MISSING_ENV_VAR,
        )
        return None

    raise RuntimeError(
        "No .env file found. Expected backend/.env (or set LTPOS_ENV_FILE to an "
        "absolute path). Refusing to start so the application cannot silently "
        "connect to the wrong database. If the process environment already "
        f"provides DATABASE_URL, set {ALLOW_MISSING_ENV_VAR}=1 to acknowledge it."
    )


RESOLVED_ENV_FILE: Path | None = resolve_env_file()


class Settings(BaseSettings):
    app_name: str = "Lovely Tech POS System"
    app_env: str = "development"
    api_host: str = "0.0.0.0"
    api_port: int = 8000
    # No default on purpose: a missing DATABASE_URL must fail, never fall back.
    database_url: str = Field(
        ...,
        min_length=1,
        description="PostgreSQL URL, e.g. postgresql+psycopg://user:pass@host:5432/db",
    )
    secret_key: str = "development-only-change-me"
    session_timeout_admin_minutes: int = 5
    session_timeout_cashier_minutes: int = 60
    session_absolute_timeout_admin_hours: int = 12
    session_absolute_timeout_cashier_hours: int = 12
    critical_reauth_required: bool = True
    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173,tauri://localhost,http://tauri.localhost"
    # H7 — CLIENT machine join posts admin credentials. Plain HTTP is an accepted risk
    # only on a physically trusted shop LAN; set LTPOS_TRUST_LAN=false to require HTTPS.
    ltpos_trust_lan: bool = True
    # Independent developer branding phone printed in the LOCKED receipt footer.
    # Never use the shop/branch phone here — shops change their own number.
    ltpos_developer_phone: str = "0770290008"
    backup_root: str = "./backups"
    pg_dump_bin: str = "pg_dump"
    pg_restore_bin: str = "pg_restore"
    psql_bin: str = "psql"
    # Chunk 13c — restore drill maintenance connection. The installer's app
    # role does not have CREATEDB, so createdb/dropdb use a PostgreSQL
    # superuser (credentials from db_credentials.json when these are unset).
    pg_superuser: str = Field(
        default="",
        validation_alias=AliasChoices("LTPOS_PG_SUPERUSER", "PG_SUPERUSER"),
    )
    pg_superuser_password: str = Field(
        default="",
        validation_alias=AliasChoices(
            "LTPOS_PG_SUPERUSER_PASSWORD", "PG_SUPERUSER_PASSWORD"
        ),
    )
    google_drive_rclone_remote: str = ""
    google_drive_backup_path: str = "Lovely-Tech-POS"
    pos_emergency_key: str = ""
    # Empty means "resolve automatically": RCLONE_BIN/path, then rclone.exe next
    # to the packaged EXE / in the install dir, then PATH (development).
    rclone_bin: str = ""
    require_verified_backup_for_close: bool = True
    # Automatic backup at Shift End / Day End (the close runs only after a backup is verified).
    backup_close_max_attempts: int = 10          # automatic retries before the job reports FAILED
    backup_close_retry_max_delay_seconds: int = 30
    backup_close_reuse_seconds: int = 60         # a verified backup this fresh satisfies a close
    backup_upload_attempts: int = 3              # Google Drive upload tries per backup before falling back
    backup_alternate_target: str = ""            # separate folder (USB/external/network) used if Drive is unreachable
    backup_sync_retry_interval_seconds: int = 300  # background retry of PENDING_SYNC backups
    # Phase 16: measure clock drift only; never change the OS clock.
    ltpos_ntp_enabled: bool = True
    ltpos_ntp_servers: str = "pool.ntp.org,time.google.com"
    ltpos_ntp_interval_minutes: int = 60
    ltpos_clock_drift_warn_seconds: int = 300
    app_version: str = RELEASE_APP_VERSION
    protocol_version: str = "1.0.0"
    api_version: str = "1"
    branch_code: str = "MAIN"
    # Chunk 19 — per-machine (never per-shop) preferences such as Windows autostart.
    machine_prefs_file: str = Field(
        default="C:/ProgramData/LovelyTechPOS/machine_prefs.json",
        validation_alias=AliasChoices("MACHINE_PREFS_FILE", "LTPOS_MACHINE_PREFS_FILE"),
    )
    autostart_registry_key: str = r"Software\Microsoft\Windows\CurrentVersion\Run"
    autostart_client_value_name: str = "LovelyTechPOS"
    autostart_backend_value_name: str = "LovelyTechPOSBackend"
    # Chunk 30a — the SERVER backend is registered through Windows Task
    # Scheduler, not HKCU\...\Run. A backend running as SYSTEM has SYSTEM's
    # HKCU profile, so a per-user Run value would never start the shop server.
    autostart_task_name: str = Field(
        default="LovelyTechPOS-Backend",
        validation_alias=AliasChoices("AUTOSTART_TASK_NAME", "LTPOS_AUTOSTART_TASK_NAME"),
    )
    # Optional override for the account the ONLOGON task runs as. When empty the
    # current Windows user is used (SYSTEM when the backend itself runs as SYSTEM).
    autostart_task_user: str = Field(
        default="",
        validation_alias=AliasChoices("AUTOSTART_TASK_USER", "LTPOS_AUTOSTART_TASK_USER"),
    )
    # Optional absolute paths/commands for packaged or custom installs. When
    # empty, the default install path / running interpreter is used.
    autostart_client_exe: str = Field(
        default="",
        validation_alias=AliasChoices("AUTOSTART_CLIENT_EXE", "LTPOS_AUTOSTART_CLIENT_EXE"),
    )
    autostart_backend_cmd: str = ""
    # Chunk 19 — GitHub releases update check (public repo, no token).
    update_check_enabled: bool = Field(
        default=True,
        validation_alias=AliasChoices("UPDATE_CHECK_ENABLED", "LTPOS_UPDATE_CHECK_ENABLED"),
    )
    update_repo_url: str = "https://api.github.com/repos/lovelytech-kv/lovely-tech-pos/releases/latest"
    update_check_interval_hours: int = 6
    update_cache_ttl_hours: int = 6
    instance_id_file: str = "C:/ProgramData/LovelyTechPOS/server-data/instance.json"
    model_config = SettingsConfigDict(env_file=RESOLVED_ENV_FILE, extra="ignore")

    @field_validator("ltpos_developer_phone")
    @classmethod
    def _validate_developer_phone(cls, value: str) -> str:
        phone = (value or "").strip() or "0770290008"
        if not re.fullmatch(r"[0-9+()\-\s]{6,20}", phone):
            raise ValueError(
                "LTPOS_DEVELOPER_PHONE must contain only digits, spaces, +, -, parentheses"
            )
        return phone

    @field_validator("pg_dump_bin", "pg_restore_bin", "psql_bin")
    @classmethod
    def _resolve_bundled_pg_tool(cls, value: str) -> str:
        """Prefer the installer's portable PostgreSQL binaries (Chunk 42)."""
        from app.core.pg_tools import find_pg_tool

        raw = (value or "").strip() or "psql"
        resolved = find_pg_tool(raw, explicit=None) if "/" not in raw and "\\" not in raw else raw
        return resolved or raw


try:
    settings = Settings()
except Exception as exc:  # pydantic ValidationError / settings source errors
    raise RuntimeError(
        f"Invalid application configuration (env file: {RESOLVED_ENV_FILE}): {exc}"
    ) from exc


def database_name(database_url: str) -> str:
    """Database name only (never the URL/password) for safe startup logging."""
    try:
        from sqlalchemy.engine import make_url

        return make_url(database_url).database or "(none)"
    except Exception:  # noqa: BLE001 - logging must never break startup
        return "(unparseable)"


def log_resolved_settings() -> None:
    """Emit one JSON line so operators can verify the target before serving."""
    log.info(
        json.dumps(
            {
                "event": "settings_loaded",
                "env_file_resolved": str(RESOLVED_ENV_FILE) if RESOLVED_ENV_FILE else None,
                "database_name": database_name(settings.database_url),
            },
            sort_keys=True,
        )
    )


log_resolved_settings()


_KNOWN_ENVIRONMENTS = ("development", "test", "testing", "production")


def validate_production_settings() -> None:
    app_env = settings.app_env.strip().lower()
    if app_env not in _KNOWN_ENVIRONMENTS:
        raise RuntimeError(
            f"Unknown APP_ENV '{settings.app_env}'. Set APP_ENV to development, test or production."
        )
    if app_env != "production":
        return
    secret = settings.secret_key
    if secret == "development-only-change-me" or "change_me" in secret.lower() or len(secret) < 32:
        raise RuntimeError("Production SECRET_KEY must be changed (unique, at least 32 characters)")
    db_url = settings.database_url.strip()
    if not db_url or "change_me" in db_url.lower():
        raise RuntimeError("Production DATABASE_URL must be configured")
