"""Backup schedule configuration (Chunk 18a).

The shop configures a local wall-clock time (default 23:00 Asia/Colombo).
``should_run_now`` answers "is it time, and has today's run not happened yet?".
``most_recent_scheduled_slot`` computes the newest scheduled slot that has
already passed; ``should_catch_up`` compares it with the last slot a successful
backup covered, so a machine that was switched off for one or more evenings
still takes a catch-up backup when it comes back. A 48-hour staleness check is
kept as a secondary safety net for a corrupted/never-created slot column.

All writes go through ``update_config`` so every change is audited
(``BACKUP_SCHEDULE_UPDATED``). Credentials never live here — rclone owns them
in its own config file.
"""
from __future__ import annotations

import re
import uuid
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.backup.gdrive_folder import validate_folder_path
from app.models.backup_schedule import BackupScheduleConfig
from app.models.master import Branch, User
from app.models.security import AuditLog

DEFAULT_TIMEZONE = "Asia/Colombo"
DEFAULT_SCHEDULE_TIME = "23:00"
DEFAULT_SCHEDULE_FREQUENCY = "daily"
DEFAULT_GDRIVE_SYNC_MODE = "folder"
DEFAULT_GDRIVE_REMOTE = "gdrive"
DEFAULT_GDRIVE_FOLDER = "Lovely Tech"
# Do not hammer a broken backup path: after a failed catch-up attempt wait an
# hour before trying again instead of retrying every 60-second tick.
CATCH_UP_RETRY_COOLDOWN_MINUTES = 60

_TIME_RE = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
_REMOTE_RE = re.compile(r"^[A-Za-z0-9._-]{1,64}$")


class BackupScheduleError(ValueError):
    """Invalid schedule configuration (safe to show to an admin)."""


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _zone(name: str):
    """ZoneInfo with a safe fallback (Windows may lack the IANA tzdata)."""
    try:
        return ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError, KeyError):
        if name == DEFAULT_TIMEZONE:
            # Sri Lanka has no DST; a fixed offset is exactly correct.
            return timezone(timedelta(hours=5, minutes=30), name=DEFAULT_TIMEZONE)
        return timezone.utc


def _as_utc(value: datetime | None) -> datetime | None:
    """SQLAlchemy may hand back a naive datetime on some drivers; treat it as UTC."""
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def validate_schedule_time(value: str) -> str:
    value = (value or "").strip()
    if not _TIME_RE.fullmatch(value):
        raise BackupScheduleError("Schedule time must be HH:MM between 00:00 and 23:59")
    return value


def validate_timezone(value: str) -> str:
    value = (value or "").strip()
    if not value or len(value) > 32:
        raise BackupScheduleError("Timezone must be a valid IANA name such as Asia/Colombo")
    try:
        ZoneInfo(value)
    except (ZoneInfoNotFoundError, ValueError, KeyError):
        if value == DEFAULT_TIMEZONE:
            return value  # fixed-offset fallback is exact for Asia/Colombo
        raise BackupScheduleError(f"Unknown timezone: {value}") from None
    return value


def validate_remote(value: str) -> str:
    value = (value or "").strip()
    if not value:
        raise BackupScheduleError("Google Drive remote name is required")
    if not _REMOTE_RE.fullmatch(value):
        raise BackupScheduleError(
            "Google Drive remote name may contain only letters, digits, dot, dash and underscore"
        )
    return value


def validate_folder(value: str) -> str:
    value = (value or "").strip().strip("/")
    if not value:
        raise BackupScheduleError("Google Drive folder is required")
    if len(value) > 128:
        raise BackupScheduleError("Google Drive folder is too long (max 128 characters)")
    if any(part in ("..", ".") for part in value.split("/")):
        raise BackupScheduleError("Google Drive folder must not contain '.' or '..' segments")
    return value


def validate_sync_mode(value: str) -> str:
    mode = (value or "").strip().lower()
    if mode not in ("folder", "rclone"):
        raise BackupScheduleError("Google Drive sync mode must be 'folder' or 'rclone'")
    return mode


def validate_frequency(value: str) -> str:
    freq = (value or "").strip().lower()
    if freq not in ("daily", "weekly"):
        raise BackupScheduleError("Schedule frequency must be 'daily' or 'weekly'")
    return freq


def validate_day_of_week(value: int | None) -> int | None:
    if value is None:
        return None
    try:
        day = int(value)
    except (TypeError, ValueError):
        raise BackupScheduleError("Day of week must be an integer between 0 (Monday) and 6 (Sunday)") from None
    if day < 0 or day > 6:
        raise BackupScheduleError("Day of week must be between 0 (Monday) and 6 (Sunday)")
    return day


def validate_retention_count(value: int | None) -> int | None:
    if value is None:
        return None
    try:
        count = int(value)
    except (TypeError, ValueError):
        raise BackupScheduleError("Drive retention count must be a whole number (0 to keep all)") from None
    if count < 0 or count > 365:
        raise BackupScheduleError("Drive retention count must be between 0 (keep all) and 365")
    return count


def validate_local_path(value: str | None) -> str | None:
    if value is None or not str(value).strip():
        return None
    try:
        return str(validate_folder_path(value))
    except ValueError as exc:
        raise BackupScheduleError(str(exc)) from None


def _default_timezone_name() -> str:
    return DEFAULT_TIMEZONE


def get_config(db: Session, branch_id: uuid.UUID | None = None) -> BackupScheduleConfig:
    """Return this branch's config, creating the disabled default on first use."""
    branch = None
    if branch_id is not None:
        branch = db.get(Branch, branch_id)
    else:
        branch = db.scalar(select(Branch).where(Branch.code == "MAIN").limit(1))
        if branch is None:
            branch = db.scalar(select(Branch).order_by(Branch.created_at).limit(1))
    if branch is None:
        raise BackupScheduleError("No branch exists yet; complete shop setup first")

    config = db.scalar(
        select(BackupScheduleConfig).where(BackupScheduleConfig.branch_id == branch.id)
    )
    if config is not None:
        return config

    config = BackupScheduleConfig(
        branch_id=branch.id,
        enabled=False,
        schedule_time=DEFAULT_SCHEDULE_TIME,
        schedule_frequency=DEFAULT_SCHEDULE_FREQUENCY,
        schedule_day_of_week=None,
        timezone=_default_timezone_name(),
        gdrive_enabled=False,
        gdrive_sync_mode=DEFAULT_GDRIVE_SYNC_MODE,
        gdrive_local_path=None,
        gdrive_retention_count=None,
        gdrive_remote=DEFAULT_GDRIVE_REMOTE,
        gdrive_folder=DEFAULT_GDRIVE_FOLDER,
        updated_at=_now(),
    )
    db.add(config)
    try:
        db.commit()
    except IntegrityError:
        # Another request (or the migration seed) won the race; read theirs.
        db.rollback()
        config = db.scalar(
            select(BackupScheduleConfig).where(BackupScheduleConfig.branch_id == branch.id)
        )
        if config is None:  # pragma: no cover - unique constraint guarantees a row
            raise
    return config


def _payload_dict(payload) -> dict:
    if isinstance(payload, dict):
        return dict(payload)
    if hasattr(payload, "model_dump"):
        return payload.model_dump(exclude_unset=True)
    return {key: value for key, value in vars(payload).items() if not key.startswith("_")}


def update_config(db: Session, payload, user: User | None,
                  branch_id: uuid.UUID | None = None) -> BackupScheduleConfig:
    """Validate and persist a config change. Raises BackupScheduleError on bad input."""
    data = _payload_dict(payload)
    data.pop("admin_password", None)
    data.pop("branch_id", None)
    config = get_config(db, branch_id=branch_id)

    before = {
        "enabled": config.enabled,
        "schedule_time": config.schedule_time,
        "schedule_frequency": config.schedule_frequency,
        "schedule_day_of_week": config.schedule_day_of_week,
        "timezone": config.timezone,
        "gdrive_enabled": config.gdrive_enabled,
        "gdrive_sync_mode": config.gdrive_sync_mode,
        "gdrive_local_path": config.gdrive_local_path,
        "gdrive_retention_count": config.gdrive_retention_count,
        "gdrive_remote": config.gdrive_remote,
        "gdrive_folder": config.gdrive_folder,
    }

    if "schedule_time" in data:
        config.schedule_time = validate_schedule_time(data["schedule_time"])
    if "schedule_frequency" in data:
        config.schedule_frequency = validate_frequency(data["schedule_frequency"])
    if "schedule_day_of_week" in data:
        config.schedule_day_of_week = validate_day_of_week(data["schedule_day_of_week"])
    if "timezone" in data:
        config.timezone = validate_timezone(data["timezone"])
    if "gdrive_sync_mode" in data:
        config.gdrive_sync_mode = validate_sync_mode(data["gdrive_sync_mode"])
    if "gdrive_local_path" in data:
        config.gdrive_local_path = validate_local_path(data["gdrive_local_path"])
    if "gdrive_retention_count" in data:
        config.gdrive_retention_count = validate_retention_count(data["gdrive_retention_count"])
    if "gdrive_remote" in data:
        config.gdrive_remote = validate_remote(data["gdrive_remote"])
    if "gdrive_folder" in data:
        config.gdrive_folder = validate_folder(data["gdrive_folder"])
    if "enabled" in data:
        config.enabled = bool(data["enabled"])
    if "gdrive_enabled" in data:
        config.gdrive_enabled = bool(data["gdrive_enabled"])

    if config.schedule_frequency == "weekly" and config.schedule_day_of_week is None:
        config.schedule_day_of_week = 6  # default Sunday

    # Turning Drive on without a usable target is a misconfiguration that
    # would only fail later with nobody watching. Reject it now.
    if config.gdrive_enabled:
        if config.gdrive_sync_mode == "folder":
            # Only require local path when caller is saving folder mode or already in folder mode
            # without explicitly passing legacy rclone remote fields.
            if not (config.gdrive_local_path or "").strip():
                if "gdrive_remote" in data and "gdrive_local_path" not in data:
                    # Backwards compatibility for legacy rclone API callers.
                    config.gdrive_sync_mode = "rclone"
                    validate_remote(config.gdrive_remote)
                    validate_folder(config.gdrive_folder)
                else:
                    raise BackupScheduleError(
                        "Google Drive folder path is required before enabling Google Drive backup."
                    )
        else:
            validate_remote(config.gdrive_remote)
            validate_folder(config.gdrive_folder)

    config.updated_at = _now()
    config.updated_by = user.id if user is not None else None

    after = {
        "enabled": config.enabled,
        "schedule_time": config.schedule_time,
        "schedule_frequency": config.schedule_frequency,
        "schedule_day_of_week": config.schedule_day_of_week,
        "timezone": config.timezone,
        "gdrive_enabled": config.gdrive_enabled,
        "gdrive_sync_mode": config.gdrive_sync_mode,
        "gdrive_local_path": config.gdrive_local_path,
        "gdrive_retention_count": config.gdrive_retention_count,
        "gdrive_remote": config.gdrive_remote,
        "gdrive_folder": config.gdrive_folder,
    }
    db.add(AuditLog(
        branch_id=config.branch_id,
        actor_user_id=user.id if user is not None else None,
        action_type="BACKUP_SCHEDULE_UPDATED",
        entity_type="BACKUP_SCHEDULE",
        entity_id=config.id,
        timestamp=_now(),
        before_json=before,
        after_json=after,
    ))
    db.commit()
    db.refresh(config)
    return config


def to_local(value: datetime | None, tz_name: str) -> datetime | None:
    value = _as_utc(value)
    if value is None:
        return None
    return value.astimezone(_zone(tz_name))


def should_run_now(config: BackupScheduleConfig, now_sri_lanka: datetime) -> bool:
    """True when today's scheduled local time has passed and today has not run yet."""
    if not config.enabled:
        return False
    try:
        target = time.fromisoformat(config.schedule_time)
    except ValueError:
        return False

    now_local = now_sri_lanka
    if now_local.tzinfo is None:
        now_local = now_local.replace(tzinfo=_zone(_default_timezone_name()))
    now_local = now_local.astimezone(_zone(config.timezone))

    freq = (getattr(config, "schedule_frequency", "daily") or "daily").lower()
    if freq == "weekly":
        target_dow = getattr(config, "schedule_day_of_week", None)
        if target_dow is None:
            target_dow = 6  # Sunday default
        if now_local.weekday() != int(target_dow):
            return False

    if (now_local.hour, now_local.minute) < (target.hour, target.minute):
        return False

    last_attempt = to_local(config.last_attempt_at, config.timezone)
    if last_attempt is not None and last_attempt.date() == now_local.date():
        return False
    return True


# Secondary safety net: if the slot column is unusable (corrupt schedule_time,
# missing migration), still protect a shop that has had no success for 2 days.
CATCH_UP_FALLBACK_SECONDS = 48 * 60 * 60


def most_recent_scheduled_slot(config: BackupScheduleConfig,
                               now: datetime) -> datetime | None:
    """Newest scheduled slot (in the shop timezone) that has already passed.

    Returns ``None`` when the schedule is disabled or its time is invalid.
    ``now`` may be any timezone-aware datetime; it is converted to the shop
    timezone before the comparison.
    """
    if not config.enabled:
        return None
    try:
        target = time.fromisoformat(config.schedule_time)
    except (TypeError, ValueError):
        return None

    zone = _zone(config.timezone)
    now_local = _as_utc(now) or _now()
    now_local = now_local.astimezone(zone)
    freq = (getattr(config, "schedule_frequency", "daily") or "daily").lower()
    if freq == "weekly":
        target_dow = getattr(config, "schedule_day_of_week", None)
        if target_dow is None:
            target_dow = 6
        days_back = (now_local.weekday() - int(target_dow)) % 7
        candidate_date = now_local.date() - timedelta(days=days_back)
        candidate_slot = datetime.combine(candidate_date, target, tzinfo=zone)
        if candidate_slot <= now_local:
            return candidate_slot
        return candidate_slot - timedelta(days=7)

    today_slot = datetime.combine(now_local.date(), target, tzinfo=zone)
    if now_local >= today_slot:
        return today_slot
    return today_slot - timedelta(days=1)


def should_catch_up(config: BackupScheduleConfig, now_utc: datetime) -> bool:
    """True when the newest scheduled slot has not been covered by a success.

    Slot-based detection replaces the old 24-hour proxy: a Monday 23:00 backup
    followed by the machine being off on Tuesday is caught up on Wednesday
    morning. When no slot can be computed, a 48-hour staleness check remains as
    a secondary safety net.
    """
    if not config.enabled:
        return False
    now_utc = _as_utc(now_utc) or _now()

    slot = most_recent_scheduled_slot(config, now_utc)
    if slot is not None:
        covered = _as_utc(config.last_scheduled_slot_at)
        return covered is None or covered < slot.astimezone(timezone.utc)

    # Fallback: schedule_time unusable (corruption) — protect against a long gap.
    last_success = _as_utc(config.last_backup_success_at)
    if last_success is None:
        return True
    return (now_utc - last_success) >= timedelta(seconds=CATCH_UP_FALLBACK_SECONDS)


def catch_up_allowed(config: BackupScheduleConfig, now_utc: datetime,
                     cooldown_minutes: int = CATCH_UP_RETRY_COOLDOWN_MINUTES) -> bool:
    """Catch-up is true *and* the last attempt is old enough to retry."""
    if not should_catch_up(config, now_utc):
        return False
    last_attempt = _as_utc(config.last_attempt_at)
    if last_attempt is None:
        return True
    return (_as_utc(now_utc) or _now()) - last_attempt >= timedelta(minutes=max(1, cooldown_minutes))


def local_date(config: BackupScheduleConfig, value: datetime | None = None) -> date | None:
    local = to_local(value or _now(), config.timezone)
    return local.date() if local else None
