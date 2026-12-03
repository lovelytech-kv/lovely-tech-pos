"""Backup deletion and age-based cleanup (Chunk 18c).

Deletion is a *soft delete* of the ``backup_points`` row: ``deleted_at`` is
set, the local file is removed and the Google Drive copy is removed
best-effort. The row and its audit trail are kept because ``restore_events``
and the append-only audit log reference the backup.

Safety rules enforced here, not only in the UI:
  * a backup whose upload queue row is ``IN_PROGRESS`` is never touched;
  * the only VERIFIED backup of a branch is never deleted;
  * the latest VERIFIED backup needs an explicit ``confirm_latest``;
  * queue rows for a deleted backup become ``CANCELLED`` (kept for audit), so
    the scheduler can never upload or revive a deleted backup.
"""
from __future__ import annotations

import logging
import os
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.backup.gdrive import delete_file
from app.core.config import settings as default_settings
from app.models.backup import BackupPoint
from app.models.backup_schedule import BackupUploadQueue
from app.models.master import User
from app.models.security import AuditLog

log = logging.getLogger(__name__)

MAX_CLEANUP_BATCH = 50
MIN_CLEANUP_DAYS = 7
MAX_CLEANUP_DAYS = 365


class BackupManagementError(Exception):
    """A safe, operator-facing failure. ``status_code`` maps to HTTP."""

    def __init__(self, message: str, *, status_code: int = 409):
        super().__init__(message)
        self.message = message
        self.status_code = status_code


@dataclass
class DeleteResult:
    backup_id: UUID
    filename: str
    local_deleted: bool
    local_error: str | None
    remote_attempted: bool
    remote_deleted: bool
    remote_error: str | None


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(value: datetime | None) -> str | None:
    return value.isoformat() if value is not None else None


def _point_path(point: BackupPoint) -> Path | None:
    """Local file path, refusing anything outside ``storage_target``."""
    try:
        base = Path(point.storage_target).resolve()
        path = (base / point.filename).resolve()
    except (OSError, ValueError):
        return None
    if path.parent != base:
        return None
    return path


def _latest_verified(db: Session, branch_id) -> BackupPoint | None:
    return db.scalar(
        select(BackupPoint)
        .where(
            BackupPoint.branch_id == branch_id,
            BackupPoint.state == 'VERIFIED',
            BackupPoint.deleted_at.is_(None),
        )
        .order_by(
            BackupPoint.verified_at.desc().nullslast(),
            BackupPoint.created_at.desc(),
        )
        .limit(1)
    )


def _verified_count(db: Session, branch_id) -> int:
    return int(db.scalar(
        select(func.count())
        .select_from(BackupPoint)
        .where(
            BackupPoint.branch_id == branch_id,
            BackupPoint.state == 'VERIFIED',
            BackupPoint.deleted_at.is_(None),
        )
    ) or 0)


def _queue_row(db: Session, backup_point_id, *, for_update: bool = False):
    statement = select(BackupUploadQueue).where(
        BackupUploadQueue.backup_point_id == backup_point_id
    )
    if for_update:
        statement = statement.with_for_update()
    return db.scalar(statement)


def _safe_size(path: Path | None) -> int | None:
    if path is None:
        return None
    try:
        return path.stat().st_size
    except OSError:
        return None


def delete_backup_point(
    db: Session,
    *,
    backup_id,
    user: User,
    confirm_latest: bool = False,
    enforce_latest: bool = True,
    protect_only_verified: bool = True,
    rclone_bin: str | None = None,
) -> DeleteResult:
    """Soft-delete one backup, its queue row and both file copies.

    The database change (``deleted_at`` + queue ``CANCELLED``) is committed
    before any file is touched. A failed remote delete therefore leaves a
    consistent "deleted locally, remote orphan" state and is reported, never
    silently retried by the scheduler.
    """
    now = _now()
    point = db.scalar(
        select(BackupPoint)
        .where(
            BackupPoint.id == backup_id,
            BackupPoint.branch_id == user.branch_id,
            BackupPoint.deleted_at.is_(None),
        )
        .with_for_update()
    )
    if point is None:
        raise BackupManagementError('Backup point not found', status_code=404)

    queue = _queue_row(db, point.id, for_update=True)
    if queue is not None and queue.status == 'IN_PROGRESS':
        raise BackupManagementError(
            'Backup is currently uploading; wait for the upload to finish or fail, then retry',
            status_code=409,
        )

    if protect_only_verified and point.state == 'VERIFIED':
        if _verified_count(db, point.branch_id) <= 1:
            raise BackupManagementError(
                'Cannot delete the only verified backup. Create another verified backup first.',
                status_code=409,
            )

    if enforce_latest and point.state == 'VERIFIED':
        latest = _latest_verified(db, point.branch_id)
        if latest is not None and latest.id == point.id and not confirm_latest:
            raise BackupManagementError(
                'This is the latest backup. Add confirm_latest=true to proceed.',
                status_code=409,
            )

    # Snapshot for the audit row before the values can be mutated.
    audit_before = {
        'filename': point.filename,
        'sha256': point.sha256,
        'size': _safe_size(_point_path(point)),
        'created_at': _iso(point.created_at),
        'deleted_at': now.isoformat(),
    }
    remote_path = (queue.remote_path if queue is not None else None) or point.remote_path
    cancelled_status = None
    if queue is not None and queue.status in ('PENDING', 'FAILED', 'ABANDONED'):
        cancelled_status = queue.status
        queue.status = 'CANCELLED'
        queue.next_attempt_at = now
        queue.updated_at = now
        # Keep the previous error for the audit trail; the status is enough.
    point.deleted_at = now
    point.updated_at = now
    db.commit()

    # The backup can no longer be listed, restored, uploaded or re-queued.
    local_deleted = False
    local_error: str | None = None
    path = _point_path(point)
    if path is not None:
        try:
            os.remove(path)
            local_deleted = True
        except FileNotFoundError:
            # The target state (no local copy) already holds.
            local_deleted = True
        except OSError as exc:
            local_error = ' '.join(str(exc).split())[:500]
            log.warning('Could not delete local backup %s: %s', path, local_error)
    else:
        local_error = 'Local backup path is outside the configured backup folder'
        log.warning('Refusing to delete suspicious local path for backup %s', point.id)

    remote_attempted = bool((remote_path or '').strip())
    remote_deleted = False
    remote_error: str | None = None
    if remote_attempted:
        remote_deleted, remote_error = delete_file(
            remote_path or '', rclone_bin or default_settings.rclone_bin
        )
        if not remote_deleted:
            # Best effort: the local copy is already gone. Keep the row deleted
            # and tell the operator which orphan file remains on Google Drive.
            log.warning(
                'Backup %s deleted locally but the Google Drive copy was not deleted: %s',
                point.id, remote_error,
            )

    try:
        db.add(AuditLog(
            branch_id=point.branch_id,
            actor_user_id=user.id,
            action_type='BACKUP_DELETED_MANUAL',
            entity_type='BACKUP_POINT',
            entity_id=point.id,
            timestamp=_now(),
            before_json={
                **audit_before,
                'remote_cleanup_ok': remote_deleted if remote_attempted else None,
                'remote_attempted': remote_attempted,
                'remote_path': remote_path,
                'remote_error': remote_error,
                'local_deleted': local_deleted,
                'local_error': local_error,
                'cancelled_queue_status': cancelled_status,
            },
            after_json={
                'deleted_at': _iso(point.deleted_at),
                'queue_status': queue.status if queue is not None else None,
            },
            source_transaction_id=point.id,
        ))
        db.commit()
    except Exception as exc:  # noqa: BLE001 - deletion already committed
        db.rollback()
        log.error('Could not write BACKUP_DELETED_MANUAL audit row for %s: %s',
                  point.id, exc)

    return DeleteResult(
        backup_id=point.id,
        filename=point.filename,
        local_deleted=local_deleted,
        local_error=local_error,
        remote_attempted=remote_attempted,
        remote_deleted=remote_deleted,
        remote_error=remote_error,
    )


def _cleanup_candidates(db: Session, *, branch_id, cutoff: datetime,
                        keep_latest_verified: bool) -> list[BackupPoint]:
    statement = select(BackupPoint).where(
        BackupPoint.branch_id == branch_id,
        BackupPoint.deleted_at.is_(None),
        BackupPoint.created_at < cutoff,
    )
    if keep_latest_verified:
        latest = _latest_verified(db, branch_id)
        if latest is not None:
            statement = statement.where(BackupPoint.id != latest.id)
    return list(db.scalars(statement.order_by(BackupPoint.created_at.asc())).all())


def _cutoff(days: int) -> datetime:
    if days < MIN_CLEANUP_DAYS or days > MAX_CLEANUP_DAYS:
        raise BackupManagementError(
            f'older_than_days must be between {MIN_CLEANUP_DAYS} and {MAX_CLEANUP_DAYS}',
            status_code=400,
        )
    return _now() - timedelta(days=days)


def preview_cleanup(db: Session, *, branch_id, older_than_days: int,
                    keep_latest_verified: bool = True) -> dict:
    """Read-only candidate list. No admin re-auth and no file/DB writes."""
    cutoff = _cutoff(older_than_days)
    points = _cleanup_candidates(
        db, branch_id=branch_id, cutoff=cutoff,
        keep_latest_verified=keep_latest_verified,
    )
    ids = [point.id for point in points]
    queues: dict = {}
    if ids:
        rows = db.scalars(
            select(BackupUploadQueue).where(BackupUploadQueue.backup_point_id.in_(ids))
        ).all()
        queues = {row.backup_point_id: row for row in rows}

    candidates = []
    total_size = 0
    for point in points:
        size = _safe_size(_point_path(point))
        total_size += size or 0
        queue = queues.get(point.id)
        remote_queued = bool(queue is not None and (
            queue.remote_path or queue.status in ('PENDING', 'IN_PROGRESS', 'SUCCESS')
        ))
        candidates.append({
            'backup_id': point.id,
            'filename': point.filename,
            'created_at': point.created_at,
            'size_bytes': size,
            'remote_queued': remote_queued,
        })

    latest = _latest_verified(db, branch_id)
    return {
        'candidates': candidates,
        'count': len(candidates),
        'total_size_bytes': total_size,
        'will_keep_latest_verified': bool(keep_latest_verified and latest is not None),
    }


def execute_cleanup(db: Session, *, user: User, older_than_days: int,
                    keep_latest_verified: bool = True,
                    rclone_bin: str | None = None) -> dict:
    """Delete up to ``MAX_CLEANUP_BATCH`` old backups; the caller repeats if
    ``more_remaining`` is non-zero.

    The latest-verified lock is bypassed here because ``keep_latest_verified``
    already excluded it (and the only-verified rule is still enforced). A
    backup that started uploading between preview and execute is skipped with
    an error, never raced.
    """
    cutoff = _cutoff(older_than_days)
    batch = _cleanup_candidates(
        db, branch_id=user.branch_id, cutoff=cutoff,
        keep_latest_verified=keep_latest_verified,
    )[:MAX_CLEANUP_BATCH]

    deleted: list[DeleteResult] = []
    failed: list[dict] = []
    for point in batch:
        point_id = point.id
        try:
            result = delete_backup_point(
                db,
                backup_id=point_id,
                user=user,
                confirm_latest=True,
                enforce_latest=False,
                protect_only_verified=True,
                rclone_bin=rclone_bin,
            )
            deleted.append(result)
        except BackupManagementError as exc:
            # No row was mutated: end the read transaction (releasing the
            # FOR UPDATE lock) without discarding previously deleted items.
            db.commit()
            failed.append({'backup_id': point_id, 'error': exc.message})
        except Exception as exc:  # noqa: BLE001 - one bad row must not stop the rest
            db.rollback()
            log.warning('Bulk backup delete failed for %s: %s', point_id, exc)
            failed.append({'backup_id': point_id,
                           'error': ' '.join(str(exc).split())[:500]})

    remaining = _cleanup_candidates(
        db, branch_id=user.branch_id, cutoff=cutoff,
        keep_latest_verified=keep_latest_verified,
    )
    summary = {
        'older_than_days': older_than_days,
        'keep_latest_verified': keep_latest_verified,
        'deleted_count': len(deleted),
        'failed': [
            {'backup_id': str(item['backup_id']), 'error': item['error']}
            for item in failed
        ],
        'remote_deleted_count': sum(1 for item in deleted if item.remote_deleted),
        'local_deleted_count': sum(1 for item in deleted if item.local_deleted),
        'more_remaining': len(remaining),
        'backup_ids': [str(item.backup_id) for item in deleted],
    }
    try:
        db.add(AuditLog(
            branch_id=user.branch_id,
            actor_user_id=user.id,
            action_type='BACKUP_DELETED_BULK',
            entity_type='BACKUP_POINT',
            entity_id=None,
            timestamp=_now(),
            after_json=summary,
        ))
        db.commit()
    except Exception as exc:  # noqa: BLE001 - per-item audits already exist
        db.rollback()
        log.error('Could not write BACKUP_DELETED_BULK audit row: %s', exc)

    return {
        'deleted_count': summary['deleted_count'],
        'failed': failed,
        'remote_deleted_count': summary['remote_deleted_count'],
        'local_deleted_count': summary['local_deleted_count'],
        'more_remaining': summary['more_remaining'],
    }
