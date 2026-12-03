"""Chunk 18c — backup delete, bulk cleanup, soft-delete guards.

DB tests run inside a transaction that is rolled back; the HTTP test uses its
own rows and removes them in ``finally``. rclone is always mocked: no test
talks to Google Drive.
"""
from __future__ import annotations

import hashlib
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, delete, select, text
from sqlalchemy.orm import Session, sessionmaker

from app.api.routes import backup as backup_routes
from app.core.config import settings
from app.main import app
from app.models.auth import UserSession
from app.models.backup import BackupPoint
from app.models.backup_schedule import BackupScheduleConfig, BackupUploadQueue
from app.models.master import Branch, Role, User
from app.models.security import AuditLog
from app.security.passwords import hash_password
from app.services import backup_management as svc


def _db_available() -> bool:
    try:
        with create_engine(settings.database_url).connect() as conn:
            conn.execute(text("SELECT 1"))
        return True
    except Exception:
        return False


pytestmark = pytest.mark.skipif(not _db_available(), reason="PostgreSQL is not reachable")


@pytest.fixture()
def rollback_db(tmp_path):
    engine = create_engine(settings.database_url)
    conn = engine.connect()
    trans = conn.begin()
    factory = sessionmaker(bind=conn, autoflush=False, expire_on_commit=False)
    db: Session = factory()
    suffix = uuid.uuid4().hex[:8]
    branch = Branch(code=f"DEL{suffix}", name=f"Delete test {suffix}", is_active=True)
    role = Role(code=f"DEL_{suffix}", name="Delete role", is_system=False)
    db.add_all([branch, role])
    db.flush()
    user = User(username=f"del_{suffix}", password_hash="x", display_name="DEL",
                role_id=role.id, branch_id=branch.id)
    db.add(user)
    db.commit()
    try:
        yield {"db": db, "branch": branch, "user": user, "tmp": tmp_path,
               "factory": factory, "engine": engine}
    finally:
        db.close()
        trans.rollback()
        conn.close()
        engine.dispose()


def _point(db, branch_id, tmp_path, name=None, *, state='VERIFIED',
           created_at=None) -> BackupPoint:
    name = name or f"point-{uuid.uuid4().hex[:10]}.ltbak"
    path = Path(tmp_path) / name
    path.write_bytes(b"backup-bytes-" + name.encode())
    point = BackupPoint(
        branch_id=branch_id, state=state, storage_target=str(tmp_path),
        filename=name, sha256=hashlib.sha256(path.read_bytes()).hexdigest(),
        verified_at=(created_at or datetime.now(timezone.utc))
        if state == 'VERIFIED' else None,
        sync_state='LOCAL_ONLY',
        created_at=created_at or datetime.now(timezone.utc),
    )
    db.add(point)
    db.commit()
    return point


def _queue(db, point, branch_id, status='PENDING', remote_path=None) -> BackupUploadQueue:
    row = BackupUploadQueue(
        backup_point_id=point.id, branch_id=branch_id, status=status,
        attempts=0, next_attempt_at=datetime.now(timezone.utc),
        remote_path=remote_path,
    )
    db.add(row)
    db.commit()
    return row


def _audit(db, action, entity_id):
    return db.scalar(select(AuditLog).where(
        AuditLog.action_type == action, AuditLog.entity_id == entity_id))


# --------------------------------------------------------------------------- single delete
def test_local_delete_failure_is_reported_but_the_row_stays_deleted(rollback_db, monkeypatch):
    db, branch, user, tmp = (rollback_db["db"], rollback_db["branch"],
                             rollback_db["user"], rollback_db["tmp"])
    old = _point(db, branch.id, tmp, created_at=datetime.now(timezone.utc) - timedelta(days=10))
    _point(db, branch.id, tmp)
    def deny(_path):
        raise PermissionError("file is open in another program")
    monkeypatch.setattr(svc.os, 'remove', deny)

    result = svc.delete_backup_point(db, backup_id=old.id, user=user)
    assert result.local_deleted is False
    assert 'file is open' in result.local_error
    db.refresh(old)
    assert old.deleted_at is not None
    assert (Path(tmp) / old.filename).exists()


def test_delete_succeeds_when_the_local_file_is_already_missing(rollback_db):
    db, branch, user, tmp = (rollback_db["db"], rollback_db["branch"],
                             rollback_db["user"], rollback_db["tmp"])
    old = _point(db, branch.id, tmp, created_at=datetime.now(timezone.utc) - timedelta(days=10))
    _point(db, branch.id, tmp)
    (Path(tmp) / old.filename).unlink()

    result = svc.delete_backup_point(db, backup_id=old.id, user=user)
    assert result.local_deleted is True
    assert result.remote_attempted is False
    db.refresh(old)
    assert old.deleted_at is not None


def test_cleanup_age_bounds_are_validated_in_the_service(rollback_db):
    db, branch = rollback_db["db"], rollback_db["branch"]
    for days in (6, 366):
        with pytest.raises(svc.BackupManagementError) as raised:
            svc.preview_cleanup(db, branch_id=branch.id, older_than_days=days)
        assert raised.value.status_code == 400


def test_delete_local_only_marks_deleted_cancels_queue_and_audits(rollback_db, monkeypatch):
    db, branch, user, tmp = (rollback_db["db"], rollback_db["branch"],
                             rollback_db["user"], rollback_db["tmp"])
    old = _point(db, branch.id, tmp, created_at=datetime.now(timezone.utc) - timedelta(days=10))
    _point(db, branch.id, tmp, created_at=datetime.now(timezone.utc) - timedelta(days=1))
    queue = _queue(db, old, branch.id, status='PENDING')
    calls = []
    monkeypatch.setattr(svc, 'delete_file', lambda *a, **k: calls.append(a) or (True, None))

    result = svc.delete_backup_point(db, backup_id=old.id, user=user)

    assert result.local_deleted is True
    assert result.remote_attempted is False
    assert not (Path(tmp) / old.filename).exists()
    db.refresh(old)
    db.refresh(queue)
    assert old.deleted_at is not None
    assert queue.status == 'CANCELLED'
    assert calls == [], "a local-only backup must not call rclone"
    audit = _audit(db, 'BACKUP_DELETED_MANUAL', old.id)
    assert audit is not None
    assert audit.before_json['filename'] == old.filename
    assert audit.before_json['sha256'] == old.sha256
    assert audit.before_json['size'] > 0
    assert audit.before_json['remote_cleanup_ok'] is None
    assert audit.after_json['queue_status'] == 'CANCELLED'


def test_delete_refuses_an_in_progress_upload(rollback_db, monkeypatch):
    db, branch, user, tmp = (rollback_db["db"], rollback_db["branch"],
                             rollback_db["user"], rollback_db["tmp"])
    old = _point(db, branch.id, tmp, created_at=datetime.now(timezone.utc) - timedelta(days=10))
    _point(db, branch.id, tmp)
    _queue(db, old, branch.id, status='IN_PROGRESS')
    monkeypatch.setattr(svc, 'delete_file', lambda *a, **k: (True, None))

    with pytest.raises(svc.BackupManagementError) as raised:
        svc.delete_backup_point(db, backup_id=old.id, user=user)
    assert raised.value.status_code == 409
    assert 'currently uploading' in raised.value.message
    db.refresh(old)
    assert old.deleted_at is None
    assert (Path(tmp) / old.filename).exists(), "a blocked delete must not touch the file"


def test_delete_refuses_the_only_verified_backup(rollback_db):
    db, branch, user, tmp = (rollback_db["db"], rollback_db["branch"],
                             rollback_db["user"], rollback_db["tmp"])
    only = _point(db, branch.id, tmp)
    with pytest.raises(svc.BackupManagementError) as raised:
        svc.delete_backup_point(db, backup_id=only.id, user=user)
    assert raised.value.status_code == 409
    assert 'only verified backup' in raised.value.message


def test_latest_verified_needs_explicit_confirmation(rollback_db):
    db, branch, user, tmp = (rollback_db["db"], rollback_db["branch"],
                             rollback_db["user"], rollback_db["tmp"])
    _point(db, branch.id, tmp, created_at=datetime.now(timezone.utc) - timedelta(days=10))
    latest = _point(db, branch.id, tmp, created_at=datetime.now(timezone.utc) - timedelta(hours=1))

    with pytest.raises(svc.BackupManagementError) as raised:
        svc.delete_backup_point(db, backup_id=latest.id, user=user)
    assert raised.value.status_code == 409
    assert 'latest backup' in raised.value.message

    result = svc.delete_backup_point(
        db, backup_id=latest.id, user=user, confirm_latest=True)
    assert result.local_deleted is True


def test_remote_failure_keeps_local_delete_and_reports_the_orphan(rollback_db, monkeypatch):
    db, branch, user, tmp = (rollback_db["db"], rollback_db["branch"],
                             rollback_db["user"], rollback_db["tmp"])
    old = _point(db, branch.id, tmp, created_at=datetime.now(timezone.utc) - timedelta(days=10))
    _point(db, branch.id, tmp)
    remote = "gdrive:Lovely Tech/2026/12/" + old.filename
    _queue(db, old, branch.id, status='SUCCESS', remote_path=remote)
    monkeypatch.setattr(svc, 'delete_file', lambda *a, **k: (False, 'timed out'))

    result = svc.delete_backup_point(db, backup_id=old.id, user=user)

    assert result.local_deleted is True
    assert result.remote_attempted is True
    assert result.remote_deleted is False
    assert result.remote_error == 'timed out'
    assert not (Path(tmp) / old.filename).exists()
    audit = _audit(db, 'BACKUP_DELETED_MANUAL', old.id)
    assert audit.before_json['remote_cleanup_ok'] is False
    assert audit.before_json['remote_path'] == remote


def test_remote_success_is_recorded(rollback_db, monkeypatch):
    db, branch, user, tmp = (rollback_db["db"], rollback_db["branch"],
                             rollback_db["user"], rollback_db["tmp"])
    old = _point(db, branch.id, tmp, created_at=datetime.now(timezone.utc) - timedelta(days=10))
    _point(db, branch.id, tmp)
    remote = "gdrive:Lovely Tech/2026/12/" + old.filename
    _queue(db, old, branch.id, status='SUCCESS', remote_path=remote)
    seen = []
    monkeypatch.setattr(svc, 'delete_file', lambda path, *a, **k: seen.append(path) or (True, None))

    result = svc.delete_backup_point(db, backup_id=old.id, user=user)
    assert result.remote_deleted is True
    assert seen == [remote]
    audit = _audit(db, 'BACKUP_DELETED_MANUAL', old.id)
    assert audit.before_json['remote_cleanup_ok'] is True


def test_deleted_backup_is_hidden_from_points_and_cannot_be_verified(rollback_db):
    db, branch, user, tmp = (rollback_db["db"], rollback_db["branch"],
                             rollback_db["user"], rollback_db["tmp"])
    old = _point(db, branch.id, tmp, created_at=datetime.now(timezone.utc) - timedelta(days=10))
    _point(db, branch.id, tmp)
    svc.delete_backup_point(db, backup_id=old.id, user=user)

    active = backup_routes.points(user=user, db=db)
    assert all(row.backup_id != old.id for row in active)

    admin_view = SimpleNamespace(
        branch_id=branch.id, id=user.id,
        role=SimpleNamespace(code='ADMIN'),
    )
    with_audit = backup_routes.points(include_deleted=True, user=admin_view, db=db)
    deleted_row = next(row for row in with_audit if row.backup_id == old.id)
    assert deleted_row.deleted_at is not None

    with pytest.raises(HTTPException) as raised:
        backup_routes.verify(str(old.id), user=user, db=db)
    assert raised.value.status_code == 404
    assert (Path(tmp) / old.filename).exists() is False


def test_scheduler_never_reuploads_or_requeues_a_deleted_backup(rollback_db, monkeypatch):
    from app.backup import scheduled

    db, branch, user, tmp = (rollback_db["db"], rollback_db["branch"],
                             rollback_db["user"], rollback_db["tmp"])
    old = _point(db, branch.id, tmp, created_at=datetime.now(timezone.utc) - timedelta(hours=2))
    _point(db, branch.id, tmp)  # recent: inside the orphan grace window
    queue = _queue(db, old, branch.id, status='PENDING')
    svc.delete_backup_point(db, backup_id=old.id, user=user)
    config = BackupScheduleConfig(branch_id=branch.id, enabled=True, schedule_time='23:00',
                                  timezone='Asia/Colombo', gdrive_enabled=True,
                                  gdrive_remote='gdrive', gdrive_folder='Lovely Tech')
    db.add(config)
    db.commit()

    runner = scheduled.ScheduledBackupRunner(session_factory=rollback_db["factory"], cfg=settings)
    assert runner._reconcile_orphan_uploads(db, config) == 0
    db.refresh(queue)
    assert queue.status == 'CANCELLED'
    uploads = []
    monkeypatch.setattr(scheduled, 'upload_file', lambda *a, **k: uploads.append(a) or (True, 'x', None))
    assert runner._process_upload(db, queue, config) is False
    assert uploads == [], "a CANCELLED/deleted backup must never be uploaded"


# --------------------------------------------------------------------------- cleanup
def test_cleanup_preview_excludes_latest_verified_and_sizes_candidates(rollback_db):
    db, branch, tmp = rollback_db["db"], rollback_db["branch"], rollback_db["tmp"]
    oldest = _point(db, branch.id, tmp, created_at=datetime.now(timezone.utc) - timedelta(days=40))
    _point(db, branch.id, tmp, created_at=datetime.now(timezone.utc) - timedelta(days=20))
    latest = _point(db, branch.id, tmp, created_at=datetime.now(timezone.utc) - timedelta(hours=1))
    _queue(db, oldest, branch.id, status='SUCCESS', remote_path='gdrive:old/' + oldest.filename)

    preview = svc.preview_cleanup(db, branch_id=branch.id, older_than_days=7,
                                  keep_latest_verified=True)
    ids = {item['backup_id'] for item in preview['candidates']}
    assert oldest.id in ids
    assert latest.id not in ids
    assert preview['count'] == len(preview['candidates'])
    assert preview['total_size_bytes'] >= sum(
        (item['size_bytes'] or 0) for item in preview['candidates'])
    assert preview['will_keep_latest_verified'] is True
    candidate = next(item for item in preview['candidates'] if item['backup_id'] == oldest.id)
    assert candidate['remote_queued'] is True
    assert candidate['size_bytes'] > 0


def test_cleanup_execute_batches_and_reports_more_remaining(rollback_db, monkeypatch):
    db, branch, user, tmp = (rollback_db["db"], rollback_db["branch"],
                             rollback_db["user"], rollback_db["tmp"])
    points = [
        _point(db, branch.id, tmp, created_at=datetime.now(timezone.utc) - timedelta(days=30 - i))
        for i in range(4)
    ]
    _point(db, branch.id, tmp, created_at=datetime.now(timezone.utc) - timedelta(hours=1))
    monkeypatch.setattr(svc, 'MAX_CLEANUP_BATCH', 2)

    first = svc.execute_cleanup(db, user=user, older_than_days=7,
                                keep_latest_verified=True)
    assert first['deleted_count'] == 2
    assert first['local_deleted_count'] == 2
    assert first['more_remaining'] == 2
    second = svc.execute_cleanup(db, user=user, older_than_days=7,
                                 keep_latest_verified=True)
    assert second['deleted_count'] == 2
    assert second['more_remaining'] == 0

    for point in points:
        db.refresh(point)
        assert point.deleted_at is not None
    db.expire_all()
    audit = db.scalar(select(AuditLog).where(AuditLog.action_type == 'BACKUP_DELETED_BULK')
                      .order_by(AuditLog.timestamp.desc()))
    assert audit is not None
    assert audit.after_json['deleted_count'] == 2
    assert audit.after_json['more_remaining'] == 0


def test_cleanup_skips_in_progress_candidate_and_keeps_going(rollback_db):
    db, branch, user, tmp = (rollback_db["db"], rollback_db["branch"],
                             rollback_db["user"], rollback_db["tmp"])
    uploading = _point(db, branch.id, tmp, created_at=datetime.now(timezone.utc) - timedelta(days=20))
    normal = _point(db, branch.id, tmp, created_at=datetime.now(timezone.utc) - timedelta(days=19))
    _point(db, branch.id, tmp)  # latest verified, kept
    _queue(db, uploading, branch.id, status='IN_PROGRESS')

    result = svc.execute_cleanup(db, user=user, older_than_days=7,
                                 keep_latest_verified=True)
    assert result['deleted_count'] == 1
    assert len(result['failed']) == 1
    assert 'currently uploading' in result['failed'][0]['error']
    db.refresh(uploading)
    db.refresh(normal)
    assert uploading.deleted_at is None
    assert normal.deleted_at is not None
    assert result['more_remaining'] == 1


def test_cleanup_refuses_to_delete_the_only_verified_backup_even_without_keep(rollback_db):
    db, branch, user, tmp = (rollback_db["db"], rollback_db["branch"],
                             rollback_db["user"], rollback_db["tmp"])
    only = _point(db, branch.id, tmp, created_at=datetime.now(timezone.utc) - timedelta(days=90))
    result = svc.execute_cleanup(db, user=user, older_than_days=7,
                                 keep_latest_verified=False)
    assert result['deleted_count'] == 0
    assert len(result['failed']) == 1
    assert 'only verified backup' in result['failed'][0]['error']
    db.refresh(only)
    assert only.deleted_at is None


# --------------------------------------------------------------------------- API guards
def _use_http_db(tmp_path):
    engine = create_engine(settings.database_url)
    factory = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    db = factory()
    suffix = uuid.uuid4().hex[:8]
    branch = Branch(code=f"DM{suffix}", name=f"Delete mgmt {suffix}", is_active=True)
    admin_role = db.scalar(select(Role).where(Role.code == 'ADMIN'))
    cashier_role = db.scalar(select(Role).where(Role.code == 'CASHIER'))
    db.add(branch)
    db.flush()
    if admin_role is None:
        admin_role = Role(code='ADMIN', name='Admin', is_system=True)
        db.add(admin_role)
    if cashier_role is None:
        cashier_role = Role(code='CASHIER', name='Cashier', is_system=True)
        db.add(cashier_role)
    db.flush()
    admin = User(username=f"del_admin_{suffix}", password_hash=hash_password("AdminPass123!"),
                 display_name="Delete Admin", role_id=admin_role.id, branch_id=branch.id,
                 is_active=True)
    cashier = User(username=f"del_cashier_{suffix}",
                   password_hash=hash_password("CashierPass123!"),
                   display_name="Delete Cashier", role_id=cashier_role.id,
                   branch_id=branch.id, is_active=True)
    db.add_all([admin, cashier])
    db.commit()
    return engine, db, branch, admin, cashier, tmp_path


def test_delete_and_cleanup_api_guards_and_confirm_flow(monkeypatch):
    from app.api.deps import issue_session

    # Use a dedicated temp folder instead of the pytest temp path fixture.
    import tempfile
    tmp = Path(tempfile.mkdtemp(prefix="ltpos-del-api-"))
    engine, db, branch, admin, cashier, tmp = _use_http_db(tmp)
    admin_headers = {"Authorization": f"Bearer {issue_session(db, admin)[0]}"}
    cashier_headers = {"Authorization": f"Bearer {issue_session(db, cashier)[0]}"}
    db.commit()
    monkeypatch.setattr(settings, "critical_reauth_required", True)
    monkeypatch.setattr(backup_routes, "_require_server_role", lambda _db: None)
    monkeypatch.setattr(svc, "delete_file", lambda *a, **k: (True, None))

    old = _point(db, branch.id, tmp, created_at=datetime.now(timezone.utc) - timedelta(days=10))
    latest = _point(db, branch.id, tmp, created_at=datetime.now(timezone.utc) - timedelta(days=1))
    client = TestClient(app)
    try:
        url = f"/api/v1/backup/points/{latest.id}"
        assert client.delete("/api/v1/backup/points/not-a-uuid",
                             headers=admin_headers).status_code == 422
        assert client.get("/api/v1/backup/points?include_deleted=true",
                          headers=cashier_headers).status_code == 403
        assert client.delete(url).status_code == 401
        assert client.delete(url, headers=cashier_headers,
                             params={"admin_password": "CashierPass123!"}).status_code == 403
        assert client.delete(url, headers=admin_headers).status_code == 401
        assert client.delete(url, headers=admin_headers,
                             params={"admin_password": "wrong"}).status_code == 401
        latest_only = client.delete(url, headers=admin_headers,
                                    params={"admin_password": "AdminPass123!"})
        assert latest_only.status_code == 409
        assert "latest backup" in latest_only.json()["detail"]
        confirmed = client.delete(url, headers=admin_headers,
                                  params={"admin_password": "AdminPass123!",
                                          "confirm_latest": True})
        assert confirmed.status_code == 200
        body = confirmed.json()
        assert body["ok"] is True and body["local_deleted"] is True
        assert body["remote_attempted"] is False

        db.expire_all()
        old = db.get(BackupPoint, old.id)
        db.refresh(old)
        only = client.delete(f"/api/v1/backup/points/{old.id}", headers=admin_headers,
                             params={"admin_password": "AdminPass123!",
                                     "confirm_latest": True})
        assert only.status_code == 409
        assert "only verified backup" in only.json()["detail"]

        uploading = _point(db, branch.id, tmp, state='IMPORTED')
        _queue(db, uploading, branch.id, status='IN_PROGRESS')
        busy = client.delete(f"/api/v1/backup/points/{uploading.id}", headers=admin_headers,
                             params={"admin_password": "AdminPass123!",
                                     "confirm_latest": True})
        assert busy.status_code == 409
        assert "currently uploading" in busy.json()["detail"]

        preview_url = "/api/v1/backup/cleanup/preview"
        assert client.post(preview_url, json={"older_than_days": 30}).status_code == 401
        assert client.post(preview_url, json={"older_than_days": 30},
                           headers=cashier_headers).status_code == 403
        assert client.post(preview_url, json={"older_than_days": 6},
                           headers=admin_headers).status_code == 422
        preview = client.post(preview_url, json={"older_than_days": 7,
                                                 "keep_latest_verified": True},
                              headers=admin_headers)
        assert preview.status_code == 200
        assert "candidates" in preview.json()

        execute_url = "/api/v1/backup/cleanup/execute"
        assert client.post(execute_url, headers=admin_headers,
                           json={"older_than_days": 7, "keep_latest_verified": True,
                                 "admin_password": "wrong"}).status_code == 401
        ok = client.post(execute_url, headers=admin_headers,
                         json={"older_than_days": 7, "keep_latest_verified": True,
                               "admin_password": "AdminPass123!"})
        assert ok.status_code == 200
        assert ok.json()["deleted_count"] == 0

        # The explicit SERVER-only guard is what CLIENT machines hit.
        def reject(_db):
            raise HTTPException(503, "Backup scheduling runs on SERVER only")
        monkeypatch.setattr(backup_routes, "_require_server_role", reject)
        assert client.post(preview_url, json={"older_than_days": 30},
                           headers=admin_headers).status_code == 503
    finally:
        db.rollback()
        db.execute(delete(BackupUploadQueue).where(BackupUploadQueue.branch_id == branch.id))
        db.execute(delete(BackupPoint).where(BackupPoint.branch_id == branch.id))
        db.execute(delete(BackupScheduleConfig).where(BackupScheduleConfig.branch_id == branch.id))
        db.execute(delete(UserSession).where(UserSession.user_id.in_([admin.id, cashier.id])))
        db.commit()
        db.close()
        engine.dispose()


# --------------------------------------------------------------------------- gdrive helper
def test_delete_file_handles_missing_remote_as_success(monkeypatch):
    import subprocess
    from app.backup import gdrive

    monkeypatch.setattr(gdrive, 'rclone_installed', lambda _bin: True)
    monkeypatch.setattr(gdrive, '_run', lambda cmd, timeout=15: subprocess.CompletedProcess(
        cmd, 1, '', 'ERROR : object not found'))
    ok, error = gdrive.delete_file('gdrive:Lovely Tech/2026/12/x.ltbak')
    assert ok is True and error is None


def test_delete_file_reports_real_failure_and_validates_path(monkeypatch):
    import subprocess
    from app.backup import gdrive

    monkeypatch.setattr(gdrive, 'rclone_installed', lambda _bin: True)
    monkeypatch.setattr(gdrive, '_run', lambda cmd, timeout=15: subprocess.CompletedProcess(
        cmd, 1, '', 'googleapi: Error 403: The user has exceeded their Drive storage quota'))
    ok, error = gdrive.delete_file('gdrive:Lovely Tech/x.ltbak')
    assert ok is False and 'storage is full' in error.lower()
    assert gdrive.delete_file('')[0] is False
    assert gdrive.delete_file('not-a-remote-path')[0] is False


def test_reconnect_instructions_are_structured_for_both_languages():
    from app.backup import gdrive

    data = gdrive.reconnect_instructions('gdrive')
    assert data['command'] == 'rclone config reconnect gdrive:'
    assert data['doc_anchor'] == '#account-change'
    assert len(data['steps_sinhala']) == 5
    assert len(data['steps_english']) == 5
    assert 'gdrive:' in data['steps_english'][1]
