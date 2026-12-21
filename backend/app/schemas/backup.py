"""Schemas for the automatic backup schedule + Google Drive status (Chunk 18a).

The field names are the frontend contract for 18b. Optional update fields let
the UI send only what changed; the server validates the merged result.
"""
from __future__ import annotations

from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


class BackupScheduleUpdateIn(BaseModel):
    enabled: bool | None = None
    schedule_time: str | None = Field(default=None, description="HH:MM, shop-local 24h time")
    schedule_frequency: str | None = Field(default=None, description="daily | weekly")
    schedule_day_of_week: int | None = Field(default=None, ge=0, le=6, description="0=Mon .. 6=Sun")
    timezone: str | None = None
    gdrive_enabled: bool | None = None
    gdrive_sync_mode: str | None = Field(default=None, description="folder | rclone")
    gdrive_local_path: str | None = Field(default=None, max_length=1000)
    gdrive_retention_count: int | None = Field(default=None, ge=0, le=365)
    gdrive_remote: str | None = None
    gdrive_folder: str | None = None
    admin_password: str | None = Field(default=None, description="Admin re-auth, never stored")


class BackupScheduleOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    branch_id: UUID
    enabled: bool
    schedule_time: str
    schedule_frequency: str = "daily"
    schedule_day_of_week: int | None = None
    timezone: str
    gdrive_enabled: bool
    gdrive_sync_mode: str = "folder"
    gdrive_local_path: str | None = None
    gdrive_retention_count: int | None = None
    gdrive_remote: str
    gdrive_folder: str
    last_backup_at: datetime | None = None
    last_backup_success_at: datetime | None = None
    last_backup_error: str | None = None
    last_upload_at: datetime | None = None
    last_upload_success_at: datetime | None = None
    last_upload_error: str | None = None
    last_attempt_at: datetime | None = None
    last_scheduled_slot_at: datetime | None = None
    updated_at: datetime | None = None
    updated_by: UUID | None = None


class GDriveFolderTestIn(BaseModel):
    path: str = Field(min_length=1, max_length=1000)


class GDriveFolderTestOut(BaseModel):
    ok: bool
    path: str | None = None
    error: str | None = None


class GDriveTestOut(BaseModel):
    ok: bool
    error: str | None = None
    remote: str


class UploadQueueCounts(BaseModel):
    pending: int = 0
    in_progress: int = 0
    success: int = 0
    failed: int = 0
    abandoned: int = 0


class GDriveStatusOut(BaseModel):
    configured: bool
    rclone_installed: bool
    sync_mode: str = "folder"
    local_path: str | None = None
    retention_count: int | None = None
    suggested_paths: list[str] = Field(default_factory=list)
    remote: str | None = None
    folder: str | None = None
    last_upload_at: datetime | None = None
    last_upload_success_at: datetime | None = None
    last_upload_error: str | None = None
    queue: UploadQueueCounts


class BackupRunNowOut(BaseModel):
    backup_id: UUID
    filename: str
    sha256: str | None = None
    state: str
    remote_path: str | None = None
    upload_ok: bool | None = None


class BackupUploadRetryOut(BaseModel):
    ok: bool
    queue_id: UUID
    status: str
    next_attempt_at: datetime


class BackupUploadRetryBulkOut(BaseModel):
    count_reset: int
    queue_ids: list[UUID]


class RestoreDrillRunOut(BaseModel):
    """Result of an admin-triggered restore drill (POST /backup/run-drill)."""

    ok: bool
    status: str  # PASS | FAIL
    elapsed_seconds: float
    log_excerpt: str
    failure_reason: str | None = None


# ---------------------------------------------------------------------------
# Chunk 18c - backup management (single delete + age-based cleanup)
# ---------------------------------------------------------------------------
class BackupDeleteOut(BaseModel):
    ok: bool
    backup_id: UUID
    filename: str
    local_deleted: bool
    local_error: str | None = None
    # ``remote_deleted`` is only meaningful when ``remote_attempted`` is true.
    # A point that was never uploaded is local-only, not a remote failure.
    remote_attempted: bool = False
    remote_deleted: bool = False
    remote_error: str | None = None


class BackupCleanupPreviewIn(BaseModel):
    older_than_days: int = Field(default=30, ge=7, le=365)
    keep_latest_verified: bool = True


class BackupCleanupCandidate(BaseModel):
    backup_id: UUID
    filename: str
    created_at: datetime
    size_bytes: int | None = None
    remote_queued: bool = False


class BackupCleanupPreviewOut(BaseModel):
    candidates: list[BackupCleanupCandidate]
    count: int
    total_size_bytes: int
    will_keep_latest_verified: bool


class BackupCleanupExecuteIn(BackupCleanupPreviewIn):
    admin_password: str


class BackupCleanupFailure(BaseModel):
    backup_id: UUID
    error: str


class BackupCleanupExecuteOut(BaseModel):
    deleted_count: int
    failed: list[BackupCleanupFailure]
    remote_deleted_count: int
    local_deleted_count: int
    more_remaining: int = 0
