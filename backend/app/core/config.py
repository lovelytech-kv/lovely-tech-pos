import os
import re
from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

class Settings(BaseSettings):
    app_name: str = "Lovely Tech POS System"
    app_env: str = "development"
    api_host: str = "0.0.0.0"
    api_port: int = 8000
    database_url: str = "postgresql+psycopg://lovely_pos:change_me@localhost:5432/lovely_tech_pos"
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
    google_drive_rclone_remote: str = ""
    google_drive_backup_path: str = "Lovely-Tech-POS"
    pos_emergency_key: str = ""
    rclone_bin: str = "rclone"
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
    app_version: str = "0.6.0"
    protocol_version: str = "1.0.0"
    api_version: str = "1"
    branch_code: str = "MAIN"
    instance_id_file: str = "C:/ProgramData/LovelyTechPOS/server-data/instance.json"
    model_config = SettingsConfigDict(env_file=os.getenv("LTPOS_ENV_FILE", ".env"), extra="ignore")

    @field_validator("ltpos_developer_phone")
    @classmethod
    def _validate_developer_phone(cls, value: str) -> str:
        phone = (value or "").strip() or "0770290008"
        if not re.fullmatch(r"[0-9+()\-\s]{6,20}", phone):
            raise ValueError(
                "LTPOS_DEVELOPER_PHONE must contain only digits, spaces, +, -, parentheses"
            )
        return phone

settings = Settings()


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
