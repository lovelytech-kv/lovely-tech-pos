"""Automatic backup schedule + Google Drive upload queue (Chunk 18a).

Two tables:
  * ``backup_schedule_config`` — one row per branch with the local wall-clock
    time the nightly backup should start and the rclone remote/folder used for
    the off-site copy.
  * ``backup_upload_queue`` — one row per verified backup that must be uploaded.
    Keeping the queue in PostgreSQL (not memory) means a power cut or a server
    restart never loses a pending upload.

The local backup file is never deleted by these tables or by the uploader.
"""
from __future__ import annotations

import uuid
from datetime import datetime, timezone

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, String, Text, UniqueConstraint, Uuid
from sqlalchemy.orm import Mapped, mapped_column

from app.db.session import Base
from app.models.common import TimestampMixin, UUIDPrimaryKeyMixin


class BackupScheduleConfig(UUIDPrimaryKeyMixin, Base):
    __tablename__ = "backup_schedule_config"

    branch_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("branches.id", ondelete="RESTRICT"), nullable=False
    )
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # HH:MM in the shop's local timezone (Asia/Colombo by default).
    schedule_time: Mapped[str] = mapped_column(String(5), nullable=False, default="23:00")
    timezone: Mapped[str] = mapped_column(String(32), nullable=False, default="Asia/Colombo")
    gdrive_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    gdrive_remote: Mapped[str] = mapped_column(String(64), nullable=False, default="gdrive")
    gdrive_folder: Mapped[str] = mapped_column(String(128), nullable=False, default="Lovely Tech")
    # Chunk 16h — Google Drive for desktop folder sync (default, no OAuth) + schedule options.
    gdrive_sync_mode: Mapped[str] = mapped_column(String(20), nullable=False, default="folder")
    gdrive_local_path: Mapped[str | None] = mapped_column(Text)
    schedule_frequency: Mapped[str] = mapped_column(String(16), nullable=False, default="daily")
    # 0 = Monday .. 6 = Sunday (used when schedule_frequency == 'weekly').
    schedule_day_of_week: Mapped[int | None] = mapped_column(Integer)
    # NULL or 0 = keep all Drive folder copies; N > 0 = keep newest N app copies.
    gdrive_retention_count: Mapped[int | None] = mapped_column(Integer)
    last_backup_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_backup_success_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_backup_error: Mapped[str | None] = mapped_column(Text)
    last_upload_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_upload_success_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_upload_error: Mapped[str | None] = mapped_column(Text)
    # Guards against running twice on the same shop-local day (and gives the
    # catch-up path a retry cooldown after a failed run).
    last_attempt_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # The most recent scheduled slot that a successful backup covered. Catch-up
    # compares this against ``most_recent_scheduled_slot`` so a machine that was
    # off for several evenings still takes exactly one catch-up per missed slot
    # instead of waiting for the 24-hour staleness proxy.
    last_scheduled_slot_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, default=lambda: datetime.now(timezone.utc)
    )
    updated_by: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), ForeignKey("users.id", ondelete="RESTRICT"))

    __table_args__ = (UniqueConstraint("branch_id", name="uq_backup_schedule_config_branch"),)


class BackupUploadQueue(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "backup_upload_queue"

    backup_point_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("backup_points.id", ondelete="RESTRICT"), nullable=False
    )
    branch_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("branches.id", ondelete="RESTRICT"), nullable=False
    )
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="PENDING")
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    next_attempt_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    last_error: Mapped[str | None] = mapped_column(Text)
    remote_path: Mapped[str | None] = mapped_column(Text)
    remote_sha256: Mapped[str | None] = mapped_column(String(64))

    __table_args__ = (UniqueConstraint("backup_point_id", name="uq_backup_upload_queue_backup_point"),)
