import asyncio
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
import re
from fastapi import APIRouter, Depends, HTTPException, File, UploadFile
from sqlalchemy import func, select
from sqlalchemy.orm import Session
from app.api.deps import db_session, require_permission, current_user
from app.backup.auto import create_verified_backup
from app.backup.drill import run_restore_drill as _run_drill_service
from app.backup.gdrive import rclone_installed, test_connection as gdrive_test_connection
from app.backup.gdrive_folder import (
    copy_backup_to_folder,
    detect_suggested_gdrive_paths,
    is_gdrive_configured,
    prune_old_copies,
    test_folder as gdrive_test_folder,
)
from app.backup.scheduled import BackupAlreadyRunning, run_backup_now
from app.backup.service import create_postgres_dump, decrypt_backup_file, restore_postgres_backup, sync_backup_to_google_drive, BackupError
from app.core.config import settings
from app.security.reauth import require_admin_reauth
from app.models.backup import BackupPoint, RestoreEvent
from app.models.backup_schedule import BackupUploadQueue
from app.models.machine_identity import MachineIdentity
from app.models.master import User
from app.models.security import AuditLog
from app.schemas.api import BackupCreateIn, BackupOut, DrillStatusOut
from app.schemas.backup import (
    BackupCleanupExecuteIn,
    BackupCleanupExecuteOut,
    BackupCleanupPreviewIn,
    BackupCleanupPreviewOut,
    BackupDeleteOut,
    BackupRunNowOut,
    BackupScheduleOut,
    BackupScheduleUpdateIn,
    BackupUploadRetryBulkOut,
    BackupUploadRetryOut,
    GDriveFolderTestIn,
    GDriveFolderTestOut,
    GDriveStatusOut,
    GDriveTestOut,
    RestoreDrillRunOut,
    UploadQueueCounts,
)
from app.services.backup_management import (
    BackupManagementError,
    delete_backup_point as delete_backup_point_service,
    execute_cleanup,
    preview_cleanup,
)
from app.services.backup_schedule import BackupScheduleError, get_config, update_config

router=APIRouter(prefix='/backup',tags=['backup'])

DRILL_ACTION_TYPES = ('RESTORE_DRILL_PASS', 'RESTORE_DRILL_FAIL')
DRILL_TIMEOUT_SECONDS = 60
DRILL_LOG_LIMIT = 4000


def _require_admin(user: User) -> None:
    if user.role.code.upper() != 'ADMIN':
        raise HTTPException(403, 'Admin only')


def _require_server_role(db: Session) -> None:
    """Scheduling and the upload queue belong to the authoritative SERVER."""
    machine = db.scalar(select(MachineIdentity).limit(1))
    if machine is not None and (machine.machine_role or '').upper() == 'CLIENT':
        raise HTTPException(503, 'Backup scheduling runs on SERVER only')


def _queue_counts(db: Session, branch_id) -> UploadQueueCounts:
    rows = db.execute(
        select(BackupUploadQueue.status, func.count())
        .where(BackupUploadQueue.branch_id == branch_id)
        .group_by(BackupUploadQueue.status)
    ).all()
    counts = {status: int(count) for status, count in rows}
    return UploadQueueCounts(
        pending=counts.get('PENDING', 0),
        in_progress=counts.get('IN_PROGRESS', 0),
        success=counts.get('SUCCESS', 0),
        failed=counts.get('FAILED', 0),
        abandoned=counts.get('ABANDONED', 0),
    )


def _latest_drill_row(db: Session, branch_id):
    """Newest drill audit row for this branch (drill rows may be branch-less)."""
    return db.scalar(
        select(AuditLog)
        .where(
            AuditLog.action_type.in_(DRILL_ACTION_TYPES),
            (AuditLog.branch_id == branch_id) | (AuditLog.branch_id.is_(None)),
        )
        .order_by(AuditLog.timestamp.desc())
        .limit(1)
    )


def _drill_payload(row: AuditLog | None) -> dict:
    if row is None:
        return {'status': 'NEVER', 'timestamp': None, 'duration_seconds': None,
                'backup_filename': None, 'failure_reason': None}
    data = row.after_json or {}
    return {
        'status': 'PASS' if row.action_type == 'RESTORE_DRILL_PASS' else 'FAIL',
        'timestamp': row.timestamp,
        'duration_seconds': data.get('duration_seconds'),
        'backup_filename': data.get('backup_filename'),
        'failure_reason': data.get('failure_reason'),
    }


def _upload_queue_for_points(db: Session, point_ids) -> dict:
    """Queue rows keyed by backup_point_id (one row per point by UNIQUE)."""
    ids = list(point_ids)
    if not ids:
        return {}
    rows = db.scalars(
        select(BackupUploadQueue).where(BackupUploadQueue.backup_point_id.in_(ids))
    ).all()
    return {row.backup_point_id: row for row in rows}


def _backup_out(point: BackupPoint, queue: BackupUploadQueue | None) -> BackupOut:
    return BackupOut(
        backup_id=point.id,
        state=point.state,
        filename=point.filename,
        sha256=point.sha256,
        created_at=point.created_at,
        verified_at=point.verified_at,
        sync_state=point.sync_state,
        remote_path=point.remote_path,
        deleted_at=point.deleted_at,
        queue_id=queue.id if queue else None,
        upload_status=queue.status if queue else None,
        upload_attempts=queue.attempts if queue else None,
        upload_error=queue.last_error if queue else None,
        upload_next_attempt_at=queue.next_attempt_at if queue else None,
    )


def _drill_failure_reason(logs: str) -> str | None:
    """Last actionable error line from the drill log (never the whole log)."""
    for line in reversed([line.strip() for line in logs.splitlines()]):
        if line.startswith('ERROR:') or line.startswith('- '):
            return line[:2000]
    return None


def _audit_manual_drill(db: Session, *, user: User, ok: bool,
                        elapsed_seconds: float, returncode: int | None) -> None:
    db.add(AuditLog(
        branch_id=user.branch_id,
        actor_user_id=user.id,
        action_type='RESTORE_DRILL_MANUAL_RUN',
        entity_type='BACKUP_POINT',
        entity_id=None,
        timestamp=datetime.now(timezone.utc),
        after_json={
            'ok': ok,
            'elapsed_seconds': round(elapsed_seconds, 2),
            'returncode': returncode,
        },
    ))
    db.commit()

@router.post('/create',response_model=BackupOut)
def create(payload:BackupCreateIn,user:User=Depends(require_permission('BACKUP_MANAGE')),db:Session=Depends(db_session)):
    try:
        point=create_verified_backup(db,branch_id=user.branch_id,user_id=user.id,filename=payload.filename)
    except BackupError as exc:
        if str(exc)=='Invalid backup filename': raise HTTPException(400,'Invalid backup filename')
        raise HTTPException(500,f'PostgreSQL backup failed: {exc}')
    return BackupOut(backup_id=point.id,state=point.state,filename=point.filename,sha256=point.sha256,created_at=point.created_at,verified_at=point.verified_at,sync_state=point.sync_state,remote_path=point.remote_path)

@router.get('/status')
def backup_status(user:User=Depends(current_user),db:Session=Depends(db_session)):
    latest=db.scalar(select(BackupPoint).where(BackupPoint.branch_id==user.branch_id,BackupPoint.state=='VERIFIED',BackupPoint.deleted_at.is_(None)).order_by(BackupPoint.verified_at.desc()).limit(1))
    out = {
        'status': 'VERIFIED' if latest else 'NO_VERIFIED_BACKUP',
        'last_backup_time': latest.verified_at if latest else None,
    }
    out['last_drill'] = _drill_payload(_latest_drill_row(db, user.branch_id))
    if user.role.code.upper() == 'ADMIN':     # Requirements 15: Cashier sees Backup Status + Last Backup Time only
        out['sync_state'] = latest.sync_state if latest else None
        out['filename'] = latest.filename if latest else None
    return out

@router.get('/points',response_model=list[BackupOut])
def points(include_deleted: bool = False,
           user:User=Depends(require_permission('BACKUP_MANAGE')),
           db:Session=Depends(db_session)):
    """Active backups by default. Admins may request deleted rows for audit."""
    if include_deleted:
        _require_admin(user)
    statement = select(BackupPoint).where(
        (BackupPoint.branch_id==user.branch_id)|(BackupPoint.branch_id.is_(None))
    )
    if not include_deleted:
        statement = statement.where(BackupPoint.deleted_at.is_(None))
    rows=db.scalars(statement.order_by(BackupPoint.verified_at.desc().nullslast()).limit(100)).all()
    queues = _upload_queue_for_points(db, (x.id for x in rows))
    return [_backup_out(x, queues.get(x.id)) for x in rows]


@router.delete('/points/{backup_id}', response_model=BackupDeleteOut)
def delete_backup_point(backup_id: uuid.UUID, confirm_latest: bool = False,
                        admin_password: str | None = None,
                        user: User = Depends(require_permission('BACKUP_MANAGE')),
                        db: Session = Depends(db_session)):
    """Delete a backup's local file and Google Drive copy (admin, SERVER only).

    The row is soft-deleted so restore history and audit references survive.
    The only VERIFIED backup can never be deleted; the latest VERIFIED backup
    additionally requires ``confirm_latest=true``.
    """
    require_admin_reauth(user=user, password=admin_password, db=db,
                         action='backup deletion')
    _require_server_role(db)
    try:
        result = delete_backup_point_service(
            db, backup_id=backup_id, user=user, confirm_latest=confirm_latest,
        )
    except BackupManagementError as exc:
        raise HTTPException(exc.status_code, exc.message)
    return BackupDeleteOut(
        ok=True,
        backup_id=result.backup_id,
        filename=result.filename,
        local_deleted=result.local_deleted,
        local_error=result.local_error,
        remote_attempted=result.remote_attempted,
        remote_deleted=result.remote_deleted,
        remote_error=result.remote_error,
    )


@router.post('/cleanup/preview', response_model=BackupCleanupPreviewOut)
def cleanup_preview(payload: BackupCleanupPreviewIn,
                    user: User = Depends(require_permission('BACKUP_MANAGE')),
                    db: Session = Depends(db_session)):
    """Read-only list of backups older than N days (admin, no re-auth)."""
    _require_admin(user)
    _require_server_role(db)
    try:
        result = preview_cleanup(
            db, branch_id=user.branch_id,
            older_than_days=payload.older_than_days,
            keep_latest_verified=payload.keep_latest_verified,
        )
    except BackupManagementError as exc:
        raise HTTPException(exc.status_code, exc.message)
    return BackupCleanupPreviewOut(**result)


@router.post('/cleanup/execute', response_model=BackupCleanupExecuteOut)
def cleanup_execute(payload: BackupCleanupExecuteIn,
                    user: User = Depends(require_permission('BACKUP_MANAGE')),
                    db: Session = Depends(db_session)):
    """Delete old backups in batches of 50 (admin re-auth, SERVER only)."""
    require_admin_reauth(user=user, password=payload.admin_password, db=db,
                         action='bulk backup cleanup')
    _require_server_role(db)
    try:
        result = execute_cleanup(
            db, user=user, older_than_days=payload.older_than_days,
            keep_latest_verified=payload.keep_latest_verified,
        )
    except BackupManagementError as exc:
        raise HTTPException(exc.status_code, exc.message)
    return BackupCleanupExecuteOut(**result)

@router.get('/last-drill',response_model=DrillStatusOut)
def last_drill(user:User=Depends(current_user),db:Session=Depends(db_session)):
    """Latest restore-drill result. Read-only; also available to cashiers."""
    return DrillStatusOut(**_drill_payload(_latest_drill_row(db, user.branch_id)))

def _safe_audit_manual_drill(db: Session, **kwargs) -> None:
    try:
        _audit_manual_drill(db, **kwargs)
    except Exception:
        # The drill result is the important output; a failed audit write must
        # not turn a real PASS/FAIL into an unexplained HTTP 500.
        db.rollback()


def _create_fresh_backup_for_drill(db: Session, user: User):
    """Create + verify a new backup immediately before a drill.

    The drill compares a restored backup with the live source. A backup taken
    hours ago will look "stale" as soon as a sale is recorded, so the UI offers
    this option. The backup is a normal verified point (BACKUP_VERIFIED is
    written by ``create_verified_backup``); a BACKUP_CREATED audit row records
    that it was requested by the drill flow.
    """
    filename = (
        'drill-fresh-'
        + datetime.now(timezone.utc).strftime('%Y%m%d-%H%M%S')
        + '-'
        + uuid.uuid4().hex[:6]
        + '.ltbak'
    )
    point = create_verified_backup(db, branch_id=user.branch_id,
                                   user_id=user.id, filename=filename)
    try:
        db.add(AuditLog(
            branch_id=user.branch_id,
            actor_user_id=user.id,
            action_type='BACKUP_CREATED',
            entity_type='BACKUP_POINT',
            entity_id=point.id,
            timestamp=datetime.now(timezone.utc),
            after_json={
                'filename': point.filename,
                'sha256': point.sha256,
                'manual': True,
                'fresh_before_drill': True,
            },
            source_transaction_id=point.id,
        ))
        db.commit()
    except Exception:
        # The verified backup already exists; an audit failure must not make
        # the drill look like it failed to prepare.
        db.rollback()
    return point


@router.post('/run-drill', response_model=RestoreDrillRunOut)
async def run_restore_drill(admin_password: str | None = None,
                            create_fresh_backup_before: bool = False,
                            user: User = Depends(require_permission('BACKUP_MANAGE')),
                            db: Session = Depends(db_session)):
    """Run the restore drill from the UI (admin, re-auth, SERVER only).

    The drill is imported from ``app.backup.drill`` and called directly. This
    works in development and in the packaged EXE: unlike the old implementation
    it never launches ``sys.executable`` with a ``scripts/`` path (in a
    PyInstaller build that is the POS application itself).

    ``create_fresh_backup_before`` is optional and defaults to False for
    backwards compatibility. When true a fresh verified backup is created
    first; if that fails the drill is not attempted.
    """
    require_admin_reauth(user=user, password=admin_password, db=db,
                         action='restore drill')
    _require_server_role(db)

    started = time.perf_counter()
    fresh_note = ''
    if create_fresh_backup_before:
        try:
            point = _create_fresh_backup_for_drill(db, user)
            fresh_note = f'Created fresh verified backup {point.filename}.\n'
        except Exception as exc:
            elapsed = round(time.perf_counter() - started, 2)
            reason = f'Fresh backup before the drill failed: {str(exc)[:1500]}'
            _safe_audit_manual_drill(db, user=user, ok=False,
                                     elapsed_seconds=elapsed, returncode=None)
            return RestoreDrillRunOut(
                ok=False,
                status='FAIL',
                elapsed_seconds=elapsed,
                log_excerpt=(fresh_note + reason)[-DRILL_LOG_LIMIT:],
                failure_reason=reason,
            )

    try:
        result = await asyncio.wait_for(
            asyncio.to_thread(_run_drill_service, None, True),
            timeout=DRILL_TIMEOUT_SECONDS,
        )
    except asyncio.TimeoutError:
        elapsed = round(time.perf_counter() - started, 2)
        reason = f'Restore drill timed out after {DRILL_TIMEOUT_SECONDS} seconds'
        logs = fresh_note + reason
        _safe_audit_manual_drill(db, user=user, ok=False,
                                 elapsed_seconds=elapsed, returncode=None)
        return RestoreDrillRunOut(ok=False, status='FAIL', elapsed_seconds=elapsed,
                                  log_excerpt=logs[-DRILL_LOG_LIMIT:],
                                  failure_reason=reason)
    except Exception as exc:
        elapsed = round(time.perf_counter() - started, 2)
        _safe_audit_manual_drill(db, user=user, ok=False,
                                 elapsed_seconds=elapsed, returncode=None)
        raise HTTPException(500, f'Could not run the restore drill: {exc}')

    elapsed = round(time.perf_counter() - started, 2)
    logs = fresh_note + result.log_text
    ok = bool(result.ok)
    reason = None
    if not ok:
        reason = (
            _drill_failure_reason(result.log_text)
            or (result.validation_issues[0] if result.validation_issues else None)
            or f'Restore drill ended with status {result.status}'
        )
    _safe_audit_manual_drill(db, user=user, ok=ok, elapsed_seconds=elapsed,
                             returncode=0 if ok else 1)
    return RestoreDrillRunOut(
        ok=ok,
        status='PASS' if ok else 'FAIL',
        elapsed_seconds=elapsed,
        log_excerpt=logs[-DRILL_LOG_LIMIT:],
        failure_reason=reason,
    )

@router.post('/verify/{backup_id}')
def verify(backup_id:str,user:User=Depends(require_permission('BACKUP_MANAGE')),db:Session=Depends(db_session)):
    point=db.scalar(select(BackupPoint).where(BackupPoint.id==backup_id,BackupPoint.branch_id==user.branch_id,BackupPoint.deleted_at.is_(None)).with_for_update())
    if not point: raise HTTPException(404,'Backup point not found')
    path=Path(point.storage_target)/point.filename
    try:
        meta,_=decrypt_backup_file(path,secret=__import__('app.core.config',fromlist=['settings']).settings.secret_key)
    except Exception as exc: point.state='FAILED'; point.failure_reason=str(exc); db.commit(); raise HTTPException(400,str(exc))
    point.state='VERIFIED'; point.sha256=meta['sha256']; point.verified_at=datetime.now(timezone.utc); point.failure_reason=None; db.commit()
    return {'backup_id':str(point.id),'state':point.state,'sha256':point.sha256}

@router.post('/import-file')
def import_file(
    file: UploadFile = File(...),
    user: User = Depends(require_permission('BACKUP_MANAGE')),
    db: Session = Depends(db_session),
):
    """Import a .ltbak/.sql file. State='IMPORTED'. Use /backup/verify then /backup/restore."""
    from app.backup.backup_import import (
        validate_upload, read_and_hash, inspect_metadata, save_import_file,
    )
    from app.core.config import settings

    try:
        validate_upload(file)
        data, sha256 = read_and_hash(file)
        metadata = inspect_metadata(data, secret=settings.secret_key)
        dest = save_import_file(data, file.filename or "backup.ltbak", backup_root=settings.backup_root)

        point = BackupPoint(
            branch_id=user.branch_id,
            state='IMPORTED',
            storage_target=str(dest.parent),
            filename=dest.name,
            sha256=sha256,
            created_by=user.id,
            sync_state='LOCAL_ONLY',
            imported_at=datetime.now(timezone.utc),
            imported_by=user.id,
            source_filename=file.filename,
            source_metadata=metadata,
        )
        db.add(point)
        db.flush()

        db.add(AuditLog(
            branch_id=user.branch_id,
            actor_user_id=user.id,
            action_type='BACKUP_IMPORTED',
            entity_type='BACKUP_POINT',
            entity_id=point.id,
            timestamp=datetime.now(timezone.utc),
            after_json={
                'filename': file.filename,
                'sha256': sha256,
                'size': len(data),
                'format': metadata.get('format'),
            },
            source_transaction_id=point.id,
        ))
        db.commit()

        return {
            'backup_id': str(point.id),
            'filename': dest.name,
            'original_filename': file.filename,
            'sha256': sha256,
            'size': len(data),
            'imported_at': point.imported_at.isoformat(),
            'metadata': metadata,
        }
    except BackupError as exc:
        db.rollback()
        raise HTTPException(400, str(exc))
    except Exception as exc:
        db.rollback()
        raise HTTPException(500, f'Import failed: {exc}')

@router.post('/restore/{backup_id}')
def restore(backup_id:str, confirm:bool=False, admin_password:str|None=None, user:User=Depends(require_permission('BACKUP_MANAGE')), db:Session=Depends(db_session)):
    require_admin_reauth(user=user,password=admin_password,db=db,action='database restore')
    if not confirm: raise HTTPException(400,'Restore requires explicit confirm=true')
    point=db.scalar(select(BackupPoint).where(BackupPoint.id==backup_id,BackupPoint.branch_id==user.branch_id,BackupPoint.deleted_at.is_(None)).with_for_update())
    if not point or point.state!='VERIFIED': raise HTTPException(400,'Only VERIFIED backup points can be restored')
    settings=__import__('app.core.config',fromlist=['settings']).settings
    event=RestoreEvent(branch_id=user.branch_id,backup_point_id=point.id,actor_user_id=user.id,status='STARTED',reason='Admin restore started')
    db.add(event); db.add(AuditLog(branch_id=user.branch_id,actor_user_id=user.id,action_type='RESTORE_STARTED',entity_type='BACKUP_POINT',entity_id=point.id,timestamp=datetime.now(timezone.utc),after_json={'status':'STARTED'},source_transaction_id=point.id)); db.commit()
    # H13 — capture the Engine before closing the request session so the pool
    # can be disposed before pg_restore --clean touches the live database.
    engine = db.get_bind()
    db.close()
    try:
        backup_path=Path(point.storage_target)/point.filename
        safety=Path(settings.backup_root)/f'pre-restore-{datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")}.ltbak'
        restore_postgres_backup(pg_dump=settings.pg_dump_bin,pg_restore=settings.pg_restore_bin,psql=settings.psql_bin,database_url=settings.database_url,encrypted_backup=backup_path,safety_output=safety,secret=settings.secret_key,engine=engine)
        journal=Path(settings.backup_root)/'restore-journal.log'; journal.parent.mkdir(parents=True,exist_ok=True); journal.open('a',encoding='utf-8').write(f"{datetime.now(timezone.utc).isoformat()} RESTORE_SUCCEEDED backup={backup_id} actor={user.id} safety={safety}\n")
        return {'backup_id':str(point.id),'status':'SUCCEEDED','safety_backup':str(safety)}
    except Exception as exc:
        journal=Path(settings.backup_root)/'restore-journal.log'; journal.parent.mkdir(parents=True,exist_ok=True); journal.open('a',encoding='utf-8').write(f"{datetime.now(timezone.utc).isoformat()} RESTORE_FAILED backup={backup_id} actor={user.id} error={str(exc)[:500]}\n")
        raise HTTPException(500,f'Restore failed and was not reported successful: {exc}')

@router.post('/sync/{backup_id}')
def sync_backup(backup_id:str,user:User=Depends(require_permission('BACKUP_MANAGE')),db:Session=Depends(db_session)):
    cfg=__import__('app.core.config',fromlist=['settings']).settings
    point=db.scalar(select(BackupPoint).where(BackupPoint.id==backup_id,BackupPoint.branch_id==user.branch_id,BackupPoint.state=='VERIFIED',BackupPoint.deleted_at.is_(None)).with_for_update())
    if not point: raise HTTPException(404,'Verified backup point not found')

    config = None
    try:
        config = get_config(db, branch_id=user.branch_id)
    except BackupScheduleError:
        config = None

    local_file = Path(point.storage_target) / point.filename

    # Chunk 16h — preferred: Google Drive for desktop folder sync (no OAuth/rclone needed).
    if config is not None and (config.gdrive_sync_mode or 'folder').lower() == 'folder' and (config.gdrive_local_path or '').strip():
        now = datetime.now(timezone.utc)
        ok, dest_path, error = copy_backup_to_folder(local_file, config.gdrive_local_path)
        if ok:
            if config.gdrive_retention_count and int(config.gdrive_retention_count) > 0:
                prune_old_copies(
                    config.gdrive_local_path,
                    int(config.gdrive_retention_count),
                    protected_filename=point.filename,
                )
            point.remote_path = dest_path
            point.sync_state = 'SYNCED'
            point.failure_reason = None
            queue = db.scalar(select(BackupUploadQueue).where(BackupUploadQueue.backup_point_id == point.id))
            if queue is None:
                queue = BackupUploadQueue(
                    backup_point_id=point.id,
                    branch_id=user.branch_id,
                    status='SUCCESS',
                    attempts=1,
                    next_attempt_at=now,
                    remote_path=dest_path,
                    remote_sha256=point.sha256,
                    last_error=None,
                )
                db.add(queue)
            else:
                queue.status = 'SUCCESS'
                queue.remote_path = dest_path
                queue.remote_sha256 = point.sha256
                queue.last_error = None
                queue.updated_at = now
            config.last_upload_at = now
            config.last_upload_success_at = now
            config.last_upload_error = None
            config.updated_at = now
            db.add(AuditLog(
                branch_id=user.branch_id,
                actor_user_id=user.id,
                action_type='BACKUP_SYNCED',
                entity_type='BACKUP_POINT',
                entity_id=point.id,
                timestamp=now,
                after_json={'remote_path': dest_path, 'method': 'folder'},
                source_transaction_id=point.id,
            ))
            db.commit()
            return {'backup_id': str(point.id), 'sync_state': point.sync_state, 'remote_path': dest_path}
        point.sync_state = 'PENDING_SYNC'
        point.failure_reason = (error or 'Copy failed')[:2000]
        config.last_upload_at = now
        config.last_upload_error = (error or 'Copy failed')[:2000]
        config.updated_at = now
        db.commit()
        raise HTTPException(500, f'Google Drive copy failed: {error}')

    # Legacy rclone fallback.
    rclone_remote = None
    rclone_folder = cfg.google_drive_backup_path
    if config is not None and (config.gdrive_sync_mode or '').lower() == 'rclone' and (config.gdrive_remote or '').strip():
        rclone_remote = config.gdrive_remote
        rclone_folder = config.gdrive_folder or cfg.google_drive_backup_path
    elif cfg.google_drive_rclone_remote:
        rclone_remote = cfg.google_drive_rclone_remote

    if not rclone_remote:
        raise HTTPException(
            400,
            'Google Drive folder is not configured. Open Backup Settings below to set your Google Drive folder path.',
        )
    try:
        remote=sync_backup_to_google_drive(rclone_bin=cfg.rclone_bin,remote=rclone_remote,remote_path=rclone_folder,local_file=local_file)
        point.remote_path=remote; point.sync_state='SYNCED'; point.failure_reason=None; db.add(AuditLog(branch_id=user.branch_id,actor_user_id=user.id,action_type='BACKUP_SYNCED',entity_type='BACKUP_POINT',entity_id=point.id,timestamp=datetime.now(timezone.utc),after_json={'remote_path':remote,'method':'rclone'},source_transaction_id=point.id)); db.commit()
        return {'backup_id':str(point.id),'sync_state':point.sync_state,'remote_path':remote}
    except Exception as exc:
        point.sync_state='PENDING_SYNC'; point.failure_reason=str(exc)[:2000]; db.commit(); raise HTTPException(500,f'Google Drive sync failed: {exc}')


# ---------------------------------------------------------------------------
# Chunk 18a — automatic backup schedule + Google Drive queue
# ---------------------------------------------------------------------------
@router.get('/schedule', response_model=BackupScheduleOut)
def get_backup_schedule(user: User = Depends(require_permission('BACKUP_MANAGE')),
                        db: Session = Depends(db_session)):
    """Current automatic-backup configuration (admin only)."""
    _require_admin(user)
    _require_server_role(db)
    try:
        config = get_config(db, branch_id=user.branch_id)
    except BackupScheduleError as exc:
        raise HTTPException(400, str(exc))
    return BackupScheduleOut.model_validate(config)


@router.put('/schedule', response_model=BackupScheduleOut)
def put_backup_schedule(payload: BackupScheduleUpdateIn,
                        user: User = Depends(require_permission('BACKUP_MANAGE')),
                        db: Session = Depends(db_session)):
    """Update the schedule. Sensitive: admin re-authentication is required."""
    require_admin_reauth(user=user, password=payload.admin_password, db=db,
                         action='backup schedule change')
    _require_server_role(db)
    try:
        config = update_config(db, payload, user, branch_id=user.branch_id)
    except BackupScheduleError as exc:
        db.rollback()
        raise HTTPException(400, str(exc))
    return BackupScheduleOut.model_validate(config)


@router.post('/gdrive/test-folder', response_model=GDriveFolderTestOut)
def test_gdrive_folder(payload: GDriveFolderTestIn,
                       user: User = Depends(require_permission('BACKUP_MANAGE')),
                       db: Session = Depends(db_session)):
    """Verify a local Google Drive for desktop folder exists and is writable."""
    _require_admin(user)
    _require_server_role(db)
    ok, normalized, error = gdrive_test_folder(payload.path)
    return GDriveFolderTestOut(ok=ok, path=normalized, error=error)


@router.post('/gdrive/disconnect', response_model=BackupScheduleOut)
def disconnect_gdrive(admin_password: str | None = None,
                      user: User = Depends(require_permission('BACKUP_MANAGE')),
                      db: Session = Depends(db_session)):
    """Clear the Google Drive backup link without deleting any remote/local files."""
    require_admin_reauth(user=user, password=admin_password, db=db,
                         action='disconnect Google Drive backup')
    _require_server_role(db)
    try:
        config = get_config(db, branch_id=user.branch_id)
    except BackupScheduleError as exc:
        raise HTTPException(400, str(exc))
    before = {
        'gdrive_enabled': config.gdrive_enabled,
        'gdrive_sync_mode': config.gdrive_sync_mode,
        'gdrive_local_path': config.gdrive_local_path,
    }
    config.gdrive_enabled = False
    config.gdrive_local_path = None
    config.updated_at = datetime.now(timezone.utc)
    config.updated_by = user.id
    db.add(AuditLog(
        branch_id=user.branch_id,
        actor_user_id=user.id,
        action_type='BACKUP_GDRIVE_DISCONNECTED',
        entity_type='BACKUP_SCHEDULE',
        entity_id=config.id,
        timestamp=datetime.now(timezone.utc),
        before_json=before,
        after_json={'gdrive_enabled': False, 'gdrive_local_path': None},
    ))
    db.commit()
    db.refresh(config)
    return BackupScheduleOut.model_validate(config)


@router.post('/gdrive/test-connection', response_model=GDriveTestOut)
def test_gdrive_connection(admin_password: str | None = None,
                           user: User = Depends(require_permission('BACKUP_MANAGE')),
                           db: Session = Depends(db_session)):
    """Run `rclone lsd <remote>:` with a 15s timeout. Credentials stay in rclone."""
    require_admin_reauth(user=user, password=admin_password, db=db,
                         action='Google Drive connection test')
    _require_server_role(db)
    try:
        config = get_config(db, branch_id=user.branch_id)
    except BackupScheduleError as exc:
        raise HTTPException(400, str(exc))
    ok, error = gdrive_test_connection(config.gdrive_remote, settings.rclone_bin)
    db.add(AuditLog(
        branch_id=user.branch_id,
        actor_user_id=user.id,
        action_type='BACKUP_GDRIVE_TEST',
        entity_type='BACKUP_SCHEDULE',
        entity_id=config.id,
        timestamp=datetime.now(timezone.utc),
        after_json={'ok': ok, 'remote': config.gdrive_remote, 'error': (error or '')[:1000] or None},
    ))
    db.commit()
    return GDriveTestOut(ok=ok, error=error, remote=config.gdrive_remote)


@router.get('/gdrive/status', response_model=GDriveStatusOut)
def gdrive_status(user: User = Depends(require_permission('BACKUP_MANAGE')),
                  db: Session = Depends(db_session)):
    """Upload queue + last upload result for the guided setup screen (admin)."""
    _require_admin(user)
    _require_server_role(db)
    try:
        config = get_config(db, branch_id=user.branch_id)
    except BackupScheduleError as exc:
        raise HTTPException(400, str(exc))
    return GDriveStatusOut(
        configured=is_gdrive_configured(config),
        rclone_installed=rclone_installed(settings.rclone_bin),
        sync_mode=(config.gdrive_sync_mode or 'folder'),
        local_path=config.gdrive_local_path,
        retention_count=config.gdrive_retention_count,
        suggested_paths=detect_suggested_gdrive_paths(),
        remote=config.gdrive_remote,
        folder=config.gdrive_folder,
        last_upload_at=config.last_upload_at,
        last_upload_success_at=config.last_upload_success_at,
        last_upload_error=config.last_upload_error,
        queue=_queue_counts(db, config.branch_id),
    )


@router.get('/status/plus')
def backup_status_plus(user: User = Depends(current_user), db: Session = Depends(db_session)):
    """Existing /backup/status plus a backup_schedule block.

    Cashiers see health/status only; configuration details and error text stay
    admin-only because they can reveal local paths or remote names.
    """
    latest = db.scalar(
        select(BackupPoint)
        .where(BackupPoint.branch_id == user.branch_id, BackupPoint.state == 'VERIFIED',
               BackupPoint.deleted_at.is_(None))
        .order_by(BackupPoint.verified_at.desc())
        .limit(1)
    )
    out = {
        'status': 'VERIFIED' if latest else 'NO_VERIFIED_BACKUP',
        'last_backup_time': latest.verified_at if latest else None,
        'last_drill': _drill_payload(_latest_drill_row(db, user.branch_id)),
    }
    try:
        config = get_config(db, branch_id=user.branch_id)
    except BackupScheduleError:
        config = None

    is_admin = user.role.code.upper() == 'ADMIN'
    if config is None:
        out['backup_schedule'] = {'configured': False}
    elif is_admin:
        out['backup_schedule'] = {
            'configured': True,
            'enabled': config.enabled,
            'schedule_time': config.schedule_time,
            'schedule_frequency': config.schedule_frequency or 'daily',
            'schedule_day_of_week': config.schedule_day_of_week,
            'timezone': config.timezone,
            'gdrive_enabled': config.gdrive_enabled,
            'gdrive_configured': is_gdrive_configured(config),
            'gdrive_sync_mode': config.gdrive_sync_mode or 'folder',
            'gdrive_local_path': config.gdrive_local_path,
            'gdrive_retention_count': config.gdrive_retention_count,
            'gdrive_remote': config.gdrive_remote,
            'gdrive_folder': config.gdrive_folder,
            'last_backup_at': config.last_backup_at,
            'last_backup_success_at': config.last_backup_success_at,
            'last_backup_error': config.last_backup_error,
            'last_upload_at': config.last_upload_at,
            'last_upload_success_at': config.last_upload_success_at,
            'last_upload_error': config.last_upload_error,
            'queue': _queue_counts(db, config.branch_id).model_dump(),
        }
    else:
        counts = _queue_counts(db, config.branch_id)
        out['backup_schedule'] = {
            'configured': True,
            'last_backup_at': config.last_backup_at,
            'last_backup_success_at': config.last_backup_success_at,
            'upload_pending': counts.pending + counts.in_progress,
            'upload_problem': counts.abandoned > 0,
            'healthy': config.enabled and config.last_backup_error is None,
            # Chunk 18b - safe read-only dashboard fields for cashiers. No local
            # paths, remote names or raw error text are exposed.
            'auto_enabled': config.enabled,
            'gdrive_configured': is_gdrive_configured(config),
            'last_upload_success_at': config.last_upload_success_at,
            'upload_failed': counts.failed,
            'upload_abandoned': counts.abandoned,
        }
    if is_admin:
        out['sync_state'] = latest.sync_state if latest else None
        out['filename'] = latest.filename if latest else None
    return out


@router.post('/run-now', response_model=BackupRunNowOut)
def backup_run_now(admin_password: str | None = None,
                   user: User = Depends(require_permission('BACKUP_MANAGE')),
                   db: Session = Depends(db_session)):
    """Take a backup immediately (and upload it if Drive is enabled).

    Bypasses the schedule but still respects the PostgreSQL advisory lock, so a
    manual run can never race the scheduler.
    """
    require_admin_reauth(user=user, password=admin_password, db=db,
                         action='manual backup run')
    _require_server_role(db)
    try:
        result = run_backup_now(db, user=user, branch_id=user.branch_id)
    except BackupAlreadyRunning as exc:
        raise HTTPException(409, str(exc))
    except BackupError as exc:
        raise HTTPException(500, f'Backup failed: {exc}')
    except Exception as exc:
        raise HTTPException(500, f'Backup failed: {str(exc)[:500]}')
    return BackupRunNowOut(**result)


@router.post('/upload/retry/{queue_id}', response_model=BackupUploadRetryOut)
def retry_upload(queue_id: str, admin_password: str | None = None,
                 user: User = Depends(require_permission('BACKUP_MANAGE')),
                 db: Session = Depends(db_session)):
    """Put one FAILED/ABANDONED upload back to PENDING after a config fix."""
    require_admin_reauth(user=user, password=admin_password, db=db,
                         action='manual upload retry')
    _require_server_role(db)
    row = db.scalar(
        select(BackupUploadQueue)
        .where(BackupUploadQueue.id == queue_id,
               BackupUploadQueue.branch_id == user.branch_id)
        .with_for_update()
    )
    if row is None:
        raise HTTPException(404, 'Upload queue row not found')
    previous = row.status
    if previous not in ('FAILED', 'ABANDONED'):
        raise HTTPException(
            409,
            f'Upload queue row is {previous}; only FAILED or ABANDONED can be retried',
        )
    now = datetime.now(timezone.utc)
    row.status = 'PENDING'
    row.attempts = 0
    row.next_attempt_at = now
    row.last_error = None
    row.updated_at = now
    db.add(AuditLog(
        branch_id=row.branch_id,
        actor_user_id=user.id,
        action_type='BACKUP_UPLOAD_RETRY_MANUAL',
        entity_type='BACKUP_POINT',
        entity_id=row.backup_point_id,
        timestamp=now,
        after_json={
            'queue_id': str(row.id),
            'previous_status': previous,
            'attempts': 0,
            'next_attempt_at': now.isoformat(),
        },
        source_transaction_id=row.backup_point_id,
    ))
    db.commit()
    return BackupUploadRetryOut(ok=True, queue_id=row.id, status=row.status,
                                next_attempt_at=row.next_attempt_at)


@router.post('/upload/retry-all-abandoned', response_model=BackupUploadRetryBulkOut)
def retry_all_abandoned(admin_password: str | None = None,
                        user: User = Depends(require_permission('BACKUP_MANAGE')),
                        db: Session = Depends(db_session)):
    """Reset every ABANDONED upload for this branch to PENDING."""
    require_admin_reauth(user=user, password=admin_password, db=db,
                         action='bulk upload retry')
    _require_server_role(db)
    rows = db.scalars(
        select(BackupUploadQueue)
        .where(BackupUploadQueue.status == 'ABANDONED',
               BackupUploadQueue.branch_id == user.branch_id)
        .order_by(BackupUploadQueue.created_at)
        .with_for_update()
    ).all()
    now = datetime.now(timezone.utc)
    for row in rows:
        row.status = 'PENDING'
        row.attempts = 0
        row.next_attempt_at = now
        row.last_error = None
        row.updated_at = now
    db.add(AuditLog(
        branch_id=user.branch_id,
        actor_user_id=user.id,
        action_type='BACKUP_UPLOAD_RETRY_BULK',
        entity_type='BACKUP_UPLOAD_QUEUE',
        entity_id=None,
        timestamp=now,
        after_json={
            'count_reset': len(rows),
            'queue_ids': [str(row.id) for row in rows],
        },
    ))
    db.commit()
    return BackupUploadRetryBulkOut(count_reset=len(rows),
                                    queue_ids=[row.id for row in rows])
