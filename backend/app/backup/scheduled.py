"""Scheduled backup runner (Chunk 18a).

Every 60 seconds the runner:
  1. takes a PostgreSQL advisory lock so two app instances (or a manual run)
     can never create a backup at the same time;
  2. re-queues verified backups that a crash left without an upload row;
  3. checks whether the shop-local schedule time has arrived, or whether a
     scheduled slot has not been covered by a successful backup (the power-cut
     catch-up path);
  4. otherwise drains up to three pending Google Drive uploads.

Advisory lock id 77018: 77 = Lovely Tech, 018 = Chunk 18. Any other component
using advisory locks must avoid this id. The lock is session-scoped and is
always released in a ``finally`` block; if the unlock itself fails the pooled
connection is invalidated so PostgreSQL closes it and releases the lock.

Local backups are never deleted. Upload failures only move the queue row's
retry time forward.
"""
from __future__ import annotations

import asyncio
import logging
import uuid
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path

from sqlalchemy import select, text, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from app.backup.auto import create_verified_backup
from app.backup.gdrive import upload_file
from app.backup.gdrive_folder import copy_backup_to_folder, prune_old_copies
from app.backup.service import hash_file_streaming
from app.core.config import settings as default_settings
from app.db.session import get_session_factory
from app.models.backup import BackupPoint
from app.models.backup_schedule import BackupScheduleConfig, BackupUploadQueue
from app.models.security import AuditLog
from app.services.backup_schedule import (
    CATCH_UP_RETRY_COOLDOWN_MINUTES,
    catch_up_allowed,
    get_config,
    most_recent_scheduled_slot,
    should_run_now,
)

log = logging.getLogger(__name__)

# See module docstring. Do not reuse.
ADVISORY_LOCK_ID = 77018
UPLOAD_BACKOFF_MINUTES = [5, 15, 30, 60, 120, 240, 480, 960, 1440, 1440]
MAX_UPLOAD_ATTEMPTS = 10
QUEUE_BATCH_SIZE = 3
TICK_SECONDS = 60
# A process killed mid-upload leaves IN_PROGRESS rows behind. After this long,
# they are put back to PENDING so a power cut can never strand an upload.
STALE_UPLOAD_MINUTES = 15
# create_verified_backup() commits the backup point before the queue row is
# inserted; a crash in between would leave a VERIFIED backup that is never
# uploaded. Only backups older than this are treated as orphans so a run that is
# still finishing is never grabbed mid-transaction.
ORPHAN_MIN_AGE_MINUTES = 60
# Never flood the queue after a long outage.
ORPHAN_MAX_PER_TICK = 5
# Older backups were probably deliberately local-only before Drive was enabled.
ORPHAN_MAX_AGE_DAYS = 30


class BackupAlreadyRunning(RuntimeError):
    """Another backup job holds the advisory lock."""


def _now() -> datetime:
    return datetime.now(timezone.utc)


@contextmanager
def advisory_lock(engine):
    """PostgreSQL session advisory lock held for the duration of the block.

    Yields True when acquired, False when another process holds it. The lock is
    released even when the body raises.
    """
    connection = engine.connect()
    acquired = False
    try:
        acquired = bool(connection.execute(
            text("SELECT pg_try_advisory_lock(:lock_id)"), {"lock_id": ADVISORY_LOCK_ID}
        ).scalar())
        yield acquired
    finally:
        if acquired:
            try:
                connection.execute(
                    text("SELECT pg_advisory_unlock(:lock_id)"), {"lock_id": ADVISORY_LOCK_ID}
                )
                connection.commit()
            except Exception as exc:  # noqa: BLE001 - release must never mask the job error
                log.warning("Could not release backup advisory lock: %s", exc)
                try:
                    connection.rollback()
                except Exception:
                    pass
                # Returning this connection to the pool could leak the lock to
                # the next checkout. Invalidate it so the DB closes the session.
                try:
                    connection.invalidate()
                except Exception:
                    pass
        try:
            connection.close()
        except Exception:
            pass


def _describe(exc: Exception) -> str:
    return " ".join(str(exc).split())[:2000]


def _point_size(point: BackupPoint) -> int | None:
    try:
        return (Path(point.storage_target) / point.filename).stat().st_size
    except OSError:
        return None


class ScheduledBackupRunner:
    def __init__(self, *, session_factory=None, cfg=None, interval_seconds: int = TICK_SECONDS):
        self.session_factory = session_factory or get_session_factory()
        self.cfg = cfg or default_settings
        self.interval_seconds = max(5, int(interval_seconds))
        self._stop = asyncio.Event()

    # ------------------------------------------------------------------ loop
    async def run(self) -> None:
        log.info('{"event":"ScheduledBackupRunner started"}')
        # Let startup (migrations check, discovery) settle first.
        await asyncio.sleep(2)
        while not self._stop.is_set():
            try:
                await self._tick()
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001 - the loop must never die
                log.warning('{"event":"ScheduledBackupRunner tick failed","error":"%s"}', _describe(exc))
            try:
                await asyncio.wait_for(self._stop.wait(), timeout=self.interval_seconds)
            except asyncio.TimeoutError:
                pass

    async def stop(self) -> None:
        self._stop.set()

    async def _tick(self) -> None:
        # All DB/rclone work is synchronous; keep it off the event loop.
        await asyncio.to_thread(self._tick_sync)

    def _tick_sync(self) -> None:
        db: Session = self.session_factory()
        try:
            engine = db.get_bind()
            with advisory_lock(engine) as acquired:
                if not acquired:
                    log.info('{"event":"backup_tick_skipped","reason":"advisory_lock_held"}')
                    return
                try:
                    config = get_config(db)
                except Exception as exc:  # no branch yet (pre-setup) — nothing to do
                    log.info('{"event":"backup_tick_skipped","reason":"no_config","error":"%s"}',
                             _describe(exc))
                    return

                self._recover_stale_uploads(db)
                self._reconcile_orphan_uploads(db, config)

                now_utc = _now()
                try:
                    from zoneinfo import ZoneInfo
                    local_zone = ZoneInfo(config.timezone)
                except Exception:  # pragma: no cover - validated config; tzdata missing
                    from datetime import timezone as _timezone
                    local_zone = _timezone.utc
                now_local = now_utc.astimezone(local_zone)
                if should_run_now(config, now_local):
                    try:
                        self._run_backup_job(db, config, catch_up=False)
                    except Exception as exc:  # recorded on config by _run_backup_job
                        log.warning('{"event":"scheduled_backup_failed","error":"%s"}', _describe(exc))
                elif catch_up_allowed(config, now_utc,
                                      cooldown_minutes=CATCH_UP_RETRY_COOLDOWN_MINUTES):
                    try:
                        self._run_backup_job(db, config, catch_up=True)
                    except Exception as exc:
                        log.warning('{"event":"catch_up_backup_failed","error":"%s"}', _describe(exc))
                else:
                    self._process_queue(db, config)
        finally:
            db.close()

    # ------------------------------------------------------------- backup job
    def _backup_cfg(self):
        """Copy of settings with the legacy env-driven Drive sync disabled.

        ``create_verified_backup`` uploads immediately when
        GOOGLE_DRIVE_RCLONE_REMOTE is set. Scheduled runs use the durable queue
        instead, so the same backup must not be uploaded twice.
        """
        cfg = self.cfg
        try:
            return cfg.model_copy(update={"google_drive_rclone_remote": ""})
        except AttributeError:  # pragma: no cover - non-pydantic test double
            return cfg

    def _run_backup_job(self, db: Session, config: BackupScheduleConfig, *,
                        catch_up: bool, user_id=None, manual: bool = False) -> BackupPoint:
        started = _now()
        config_id = config.id
        branch_id = config.branch_id
        config.last_attempt_at = started
        config.updated_at = started
        db.commit()

        prefix = "manual" if manual else ("catchup" if catch_up else "scheduled")
        filename = f"{prefix}-{started.strftime('%Y%m%d-%H%M%S')}-{uuid.uuid4().hex[:6]}.ltbak"
        try:
            point = create_verified_backup(
                db,
                branch_id=branch_id,
                user_id=user_id,
                filename=filename,
                cfg=self._backup_cfg(),
            )
            size = _point_size(point)
            created_at = _now()
            if config.gdrive_enabled:
                # Idempotent: UNIQUE(backup_point_id) + ON CONFLICT DO NOTHING.
                db.execute(
                    pg_insert(BackupUploadQueue)
                    .values(
                        backup_point_id=point.id,
                        branch_id=branch_id,
                        status="PENDING",
                        attempts=0,
                        next_attempt_at=created_at,
                        created_at=created_at,
                        updated_at=created_at,
                    )
                    .on_conflict_do_nothing(index_elements=["backup_point_id"])
                )
            db.add(AuditLog(
                branch_id=branch_id,
                actor_user_id=user_id,
                action_type="BACKUP_CREATED",
                entity_type="BACKUP_POINT",
                entity_id=point.id,
                timestamp=created_at,
                after_json={
                    "filename": point.filename,
                    "sha256": point.sha256,
                    "size": size,
                    "catch_up": catch_up,
                    "manual": manual,
                    "gdrive_queued": bool(config.gdrive_enabled),
                },
                source_transaction_id=point.id,
            ))
            config.last_backup_at = created_at
            config.last_backup_success_at = created_at
            # Mark the newest scheduled slot this success covers. For a normal
            # 23:00 run that is today's slot; for a morning catch-up it is the
            # most recent missed evening, so each missed slot is caught up once.
            slot = most_recent_scheduled_slot(config, created_at)
            if slot is not None:
                config.last_scheduled_slot_at = slot
            config.last_backup_error = None
            config.updated_at = created_at
            db.commit()
            log.info('{"event":"backup_created","backup_id":"%s","catch_up":%s,"manual":%s}',
                     point.id, str(catch_up).lower(), str(manual).lower())
            return point
        except Exception as exc:
            db.rollback()
            reason = _describe(exc)
            try:
                fresh = db.get(BackupScheduleConfig, config_id)
                if fresh is not None:
                    fresh.last_backup_at = _now()
                    fresh.last_backup_error = reason
                    fresh.updated_at = _now()
                    db.add(AuditLog(
                        branch_id=fresh.branch_id,
                        actor_user_id=user_id,
                        action_type="BACKUP_CREATED",
                        entity_type="BACKUP_SCHEDULE",
                        entity_id=fresh.id,
                        timestamp=_now(),
                        after_json={
                            "status": "FAILED",
                            "catch_up": catch_up,
                            "manual": manual,
                            "error": reason,
                        },
                    ))
                    db.commit()
            except Exception:  # noqa: BLE001 - never hide the original failure
                db.rollback()
            raise

    # ----------------------------------------------------------------- upload
    def _recover_stale_uploads(self, db: Session) -> int:
        """Reset uploads abandoned by a crash so they retry after restart."""
        now = _now()
        cutoff = now - timedelta(minutes=STALE_UPLOAD_MINUTES)
        result = db.execute(
            update(BackupUploadQueue)
            .where(
                BackupUploadQueue.status == "IN_PROGRESS",
                BackupUploadQueue.updated_at < cutoff,
            )
            .values(status="PENDING", next_attempt_at=now, updated_at=now)
        )
        db.commit()
        count = int(result.rowcount or 0)
        if count:
            log.info('{"event":"backup_upload_queue_recovered","rows":%d}', count)
        return count

    def _reconcile_orphan_uploads(self, db: Session,
                                  config: BackupScheduleConfig) -> int:
        """Re-queue verified backups that have no live/terminal upload row.

        ``create_verified_backup`` deliberately commits the backup point in its
        own transaction before the runner inserts the queue row. A crash in that
        window used to leave a VERIFIED backup that would never reach Google
        Drive. This wrapper closes the atomicity gap without changing the
        backup transaction boundary. Only the last 30 days are considered, and
        at most five rows are added per tick.
        """
        if not config.gdrive_enabled:
            return 0
        now = _now()
        oldest = now - timedelta(days=ORPHAN_MAX_AGE_DAYS)
        newest = now - timedelta(minutes=ORPHAN_MIN_AGE_MINUTES)
        queued = select(BackupUploadQueue.backup_point_id).where(
            BackupUploadQueue.status.in_(("PENDING", "IN_PROGRESS", "SUCCESS"))
        )
        points = db.scalars(
            select(BackupPoint)
            .where(
                BackupPoint.branch_id == config.branch_id,
                BackupPoint.state == "VERIFIED",
                BackupPoint.created_at >= oldest,
                BackupPoint.created_at < newest,
                BackupPoint.deleted_at.is_(None),
                ~BackupPoint.id.in_(queued),
            )
            .order_by(BackupPoint.created_at)
            .limit(ORPHAN_MAX_PER_TICK)
        ).all()

        requeued = 0
        for point in points:
            inserted = db.execute(
                pg_insert(BackupUploadQueue)
                .values(
                    backup_point_id=point.id,
                    branch_id=point.branch_id,
                    status="PENDING",
                    attempts=0,
                    next_attempt_at=now,
                    created_at=now,
                    updated_at=now,
                )
                .on_conflict_do_nothing(index_elements=["backup_point_id"])
                .returning(BackupUploadQueue.id)
            ).first()
            if inserted is None:
                # A row exists in another state (e.g. ABANDONED). Leave it for
                # the explicit admin retry endpoint instead of silently reviving.
                continue
            db.add(AuditLog(
                branch_id=point.branch_id,
                actor_user_id=None,
                action_type="BACKUP_ORPHAN_REQUEUED",
                entity_type="BACKUP_POINT",
                entity_id=point.id,
                timestamp=now,
                after_json={
                    "filename": point.filename,
                    "sha256": point.sha256,
                    "created_at": point.created_at.isoformat() if point.created_at else None,
                },
                source_transaction_id=point.id,
            ))
            log.info(
                '{"event":"orphan_backup_requeued","backup_id":"%s","created_at":"%s"}',
                point.id, point.created_at.isoformat() if point.created_at else None,
            )
            requeued += 1
        if requeued:
            db.commit()
        return requeued

    def _process_queue(self, db: Session, config: BackupScheduleConfig,
                       limit: int = QUEUE_BATCH_SIZE) -> int:
        now = _now()
        rows = db.scalars(
            select(BackupUploadQueue)
            .where(
                BackupUploadQueue.status == "PENDING",
                BackupUploadQueue.next_attempt_at <= now,
            )
            .order_by(BackupUploadQueue.next_attempt_at)
            .limit(limit)
            .with_for_update(skip_locked=True)
        ).all()
        done = 0
        for row in rows:
            try:
                if self._process_upload(db, row, config):
                    done += 1
            except Exception as exc:  # noqa: BLE001 - one bad row must not stop the rest
                db.rollback()
                log.warning('{"event":"backup_upload_error","queue_id":"%s","error":"%s"}',
                            row.id, _describe(exc))
        return done

    def _process_upload(self, db: Session, row: BackupUploadQueue,
                        config: BackupScheduleConfig | None = None) -> bool:
        # The queue only selects PENDING rows, but ``process_new_backup_upload``
        # can be handed a row directly. Never revive a CANCELLED/terminal row
        # (e.g. one cancelled because its backup was deleted).
        if row.status not in ("PENDING", "IN_PROGRESS"):
            return False
        now = _now()
        row.status = "IN_PROGRESS"
        row.updated_at = now
        db.commit()

        config = config or get_config(db, branch_id=row.branch_id)
        point = db.get(BackupPoint, row.backup_point_id)
        error: str | None = None
        remote_path = ""
        local_sha: str | None = None

        if point is None:
            error = "Backup point no longer exists"
        elif point.deleted_at is not None:
            # A delete that raced a queued upload must never upload the file.
            error = "Backup was deleted; upload refused"
        elif point.state != "VERIFIED":
            error = f"Backup point is not verified (state={point.state}); upload refused"
        else:
            path = Path(point.storage_target) / point.filename
            try:
                local_sha = hash_file_streaming(path)
            except OSError as exc:
                error = f"Local backup file is unavailable: {_describe(exc)}"
            if error is None:
                mode = (getattr(config, "gdrive_sync_mode", "rclone") or "folder").strip().lower()
                if mode == "folder" and (getattr(config, "gdrive_local_path", None) or "").strip():
                    ok, remote_path, error = copy_backup_to_folder(
                        path,
                        config.gdrive_local_path,
                    )
                    if ok:
                        retention = getattr(config, "gdrive_retention_count", None)
                        if retention and int(retention) > 0:
                            prune_old_copies(
                                config.gdrive_local_path,
                                int(retention),
                                protected_filename=path.name,
                            )
                    else:
                        error = error or "Google Drive folder copy failed"
                else:
                    ok, remote_path, error = upload_file(
                        path,
                        config.gdrive_remote,
                        config.gdrive_folder,
                        local_sha,
                        created_at=point.created_at,
                        rclone_bin=self.cfg.rclone_bin,
                    )
                    if not ok:
                        error = error or "Google Drive upload failed"

        if error is None:
            row.status = "SUCCESS"
            row.remote_path = remote_path
            row.remote_sha256 = local_sha
            row.last_error = None
            row.updated_at = _now()
            point.sync_state = "SYNCED"
            point.remote_path = remote_path
            point.failure_reason = None
            config.last_upload_at = _now()
            config.last_upload_success_at = _now()
            config.last_upload_error = None
            config.updated_at = _now()
            db.add(AuditLog(
                branch_id=row.branch_id,
                actor_user_id=None,
                action_type="BACKUP_UPLOAD_SUCCESS",
                entity_type="BACKUP_POINT",
                entity_id=row.backup_point_id,
                timestamp=_now(),
                after_json={
                    "remote_path": remote_path,
                    "sha256": local_sha,
                    "attempts": row.attempts,
                },
                source_transaction_id=row.backup_point_id,
            ))
            db.commit()
            log.info('{"event":"backup_upload_success","backup_id":"%s"}', row.backup_point_id)
            return True

        row.attempts = int(row.attempts or 0) + 1
        row.last_error = error[:2000]
        row.updated_at = _now()
        abandoned = row.attempts >= MAX_UPLOAD_ATTEMPTS
        if abandoned:
            row.status = "ABANDONED"
            row.next_attempt_at = _now()
        else:
            delay = UPLOAD_BACKOFF_MINUTES[min(row.attempts - 1, len(UPLOAD_BACKOFF_MINUTES) - 1)]
            row.status = "PENDING"
            row.next_attempt_at = _now() + timedelta(minutes=delay)
        config.last_upload_at = _now()
        config.last_upload_error = error[:2000]
        config.updated_at = _now()
        db.add(AuditLog(
            branch_id=row.branch_id,
            actor_user_id=None,
            action_type="BACKUP_UPLOAD_FAILED",
            entity_type="BACKUP_POINT",
            entity_id=row.backup_point_id,
            timestamp=_now(),
            after_json={
                "attempts": row.attempts,
                "abandoned": abandoned,
                "next_attempt_at": row.next_attempt_at.isoformat() if row.next_attempt_at else None,
                "error": error[:1000],
            },
            source_transaction_id=row.backup_point_id,
        ))
        db.commit()
        log.warning('{"event":"backup_upload_failed","backup_id":"%s","attempts":%d,"abandoned":%s}',
                    row.backup_point_id, row.attempts, str(abandoned).lower())
        return False

    def process_new_backup_upload(self, db: Session, backup_point_id,
                                  config: BackupScheduleConfig) -> bool:
        """Immediate upload for a manual run (scheduled runs drain on next tick)."""
        row = db.scalar(
            select(BackupUploadQueue).where(BackupUploadQueue.backup_point_id == backup_point_id)
        )
        if row is None:
            return False
        return self._process_upload(db, row, config)


def run_backup_now(db: Session, *, user, branch_id=None) -> dict:
    """Manual backup + immediate upload. Bypasses the schedule, respects the lock."""
    engine = db.get_bind()
    with advisory_lock(engine) as acquired:
        if not acquired:
            raise BackupAlreadyRunning("A backup is already running; try again shortly")
        config = get_config(db, branch_id=branch_id or user.branch_id)
        config_id = config.id
        config_branch_id = config.branch_id
        runner = ScheduledBackupRunner(session_factory=lambda: db, cfg=default_settings)

        db.add(AuditLog(
            branch_id=config_branch_id,
            actor_user_id=user.id,
            action_type="BACKUP_MANUAL_RUN",
            entity_type="BACKUP_SCHEDULE",
            entity_id=config_id,
            timestamp=_now(),
            after_json={"status": "STARTED"},
        ))
        db.commit()

        try:
            point = runner._run_backup_job(db, config, catch_up=False,
                                           user_id=user.id, manual=True)
        except Exception as exc:
            db.rollback()
            try:
                db.add(AuditLog(
                    branch_id=config_branch_id,
                    actor_user_id=user.id,
                    action_type="BACKUP_MANUAL_RUN",
                    entity_type="BACKUP_SCHEDULE",
                    entity_id=config_id,
                    timestamp=_now(),
                    after_json={"status": "FAILED", "error": _describe(exc)},
                ))
                db.commit()
            except Exception:
                db.rollback()
            raise

        config = db.scalar(select(BackupScheduleConfig).where(BackupScheduleConfig.id == config_id)) or config
        upload_ok = None
        remote_path = None
        if config.gdrive_enabled:
            upload_ok = runner.process_new_backup_upload(db, point.id, config)
            row = db.scalar(
                select(BackupUploadQueue).where(BackupUploadQueue.backup_point_id == point.id)
            )
            if row is not None:
                remote_path = row.remote_path

        db.add(AuditLog(
            branch_id=config_branch_id,
            actor_user_id=user.id,
            action_type="BACKUP_MANUAL_RUN",
            entity_type="BACKUP_POINT",
            entity_id=point.id,
            timestamp=_now(),
            after_json={
                "status": "SUCCEEDED",
                "sha256": point.sha256,
                "filename": point.filename,
                "gdrive_enabled": bool(config.gdrive_enabled),
                "upload_ok": upload_ok,
                "remote_path": remote_path,
            },
            source_transaction_id=point.id,
        ))
        db.commit()
        return {
            "backup_id": str(point.id),
            "filename": point.filename,
            "sha256": point.sha256,
            "state": point.state,
            "remote_path": remote_path,
            "upload_ok": upload_ok,
        }
