"""Chunk 18b — API contract for the backup UI (queue state, cashier status, drill).

These tests lock the fields the frontend depends on:
  * ``GET /backup/points`` exposes the upload queue id/status per backup so the
    retry button can target a queue row;
  * ``GET /backup/status/plus`` returns safe read-only GDrive fields to cashiers;
  * ``POST /backup/run-drill`` is admin-only, needs re-auth and never runs the
    real drill in tests (subprocess is mocked).
"""
from __future__ import annotations

import subprocess
import uuid
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, delete, select, text
from sqlalchemy.orm import sessionmaker

from app.api.routes import backup as backup_routes
from app.core.config import settings
from app.main import app
from app.models.auth import UserSession
from app.models.backup import BackupPoint
from app.models.backup_schedule import BackupScheduleConfig, BackupUploadQueue
from app.models.master import Branch, Role, User
from app.models.security import AuditLog
from app.security.passwords import hash_password


def _db_available() -> bool:
    try:
        with create_engine(settings.database_url).connect() as conn:
            conn.execute(text("SELECT 1"))
        return True
    except Exception:
        return False


pytestmark = pytest.mark.skipif(not _db_available(), reason="PostgreSQL is not reachable")


@pytest.fixture()
def rollback_db():
    engine = create_engine(settings.database_url)
    conn = engine.connect()
    trans = conn.begin()
    factory = sessionmaker(bind=conn, autoflush=False, expire_on_commit=False)
    db = factory()
    suffix = uuid.uuid4().hex[:8]
    branch = Branch(code=f"UI{suffix}", name=f"UI contract {suffix}", is_active=True)
    db.add(branch)
    db.flush()
    try:
        yield {"db": db, "branch": branch}
    finally:
        db.close()
        trans.rollback()
        conn.close()
        engine.dispose()


def _point(db, branch_id, name="ui-contract.ltbak") -> BackupPoint:
    point = BackupPoint(
        branch_id=branch_id, state="VERIFIED", storage_target="C:/tmp",
        filename=name, sha256="a" * 64,
        verified_at=datetime.now(timezone.utc), sync_state="LOCAL_ONLY",
    )
    db.add(point)
    db.commit()
    return point


def _queue(db, point, branch_id, status="ABANDONED") -> BackupUploadQueue:
    row = BackupUploadQueue(
        backup_point_id=point.id, branch_id=branch_id, status=status,
        attempts=10, next_attempt_at=datetime.now(timezone.utc),
        last_error="Google Drive remote is not configured",
    )
    db.add(row)
    db.commit()
    return row


def test_points_exposes_independent_local_and_upload_state(rollback_db):
    db, branch = rollback_db["db"], rollback_db["branch"]
    point = _point(db, branch.id)
    queue = _queue(db, point, branch.id)

    fake_user = SimpleNamespace(branch_id=branch.id)
    rows = backup_routes.points(user=fake_user, db=db)
    row = next(item for item in rows if item.backup_id == point.id)

    # Local state and Google Drive queue state are separate fields.
    assert row.state == "VERIFIED"
    assert row.sync_state == "LOCAL_ONLY"
    assert row.queue_id == queue.id
    assert row.upload_status == "ABANDONED"
    assert row.upload_attempts == 10
    assert "not configured" in row.upload_error


def test_points_without_a_queue_row_is_not_queued(rollback_db):
    db, branch = rollback_db["db"], rollback_db["branch"]
    point = _point(db, branch.id, name="local-only.ltbak")

    rows = backup_routes.points(user=SimpleNamespace(branch_id=branch.id), db=db)
    row = next(item for item in rows if item.backup_id == point.id)

    assert row.state == "VERIFIED"
    assert row.queue_id is None
    assert row.upload_status is None


def test_status_plus_gives_cashiers_safe_gdrive_fields(rollback_db, monkeypatch):
    db, branch = rollback_db["db"], rollback_db["branch"]
    point = _point(db, branch.id)
    _queue(db, point, branch.id)
    config = BackupScheduleConfig(
        branch_id=branch.id, enabled=False, schedule_time="23:00",
        timezone="Asia/Colombo", gdrive_enabled=True, gdrive_remote="gdrive",
        gdrive_folder="Lovely Tech",
        last_upload_error="Google Drive authorization expired",
    )
    db.add(config)
    db.commit()

    cashier = SimpleNamespace(branch_id=branch.id,
                              role=SimpleNamespace(code="CASHIER"))
    payload = backup_routes.backup_status_plus(user=cashier, db=db)
    schedule = payload["backup_schedule"]

    assert schedule["auto_enabled"] is False
    assert schedule["gdrive_configured"] is True
    assert schedule["upload_abandoned"] == 1
    # Raw remote names / local paths / error text stay admin-only.
    assert "gdrive_remote" not in schedule
    assert "last_upload_error" not in schedule


# --------------------------------------------------------------------------- drill API
def _use_http_db():
    engine = create_engine(settings.database_url)
    factory = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    db = factory()
    suffix = uuid.uuid4().hex[:8]
    branch = Branch(code=f"DR{suffix}", name=f"Drill {suffix}", is_active=True)
    db.add(branch)
    db.commit()
    role_admin = db.scalar(select(Role).where(Role.code == "ADMIN")) or Role(
        code="ADMIN", name="Admin", is_system=True)
    role_cashier = db.scalar(select(Role).where(Role.code == "CASHIER")) or Role(
        code="CASHIER", name="Cashier", is_system=True)
    db.add_all([role_admin, role_cashier])
    db.flush()
    admin = User(username=f"drill_admin_{suffix}", password_hash=hash_password("AdminPass123!"),
                 display_name="Drill Admin", role_id=role_admin.id, branch_id=branch.id,
                 is_active=True)
    cashier = User(username=f"drill_cashier_{suffix}", password_hash=hash_password("CashierPass123!"),
                   display_name="Drill Cashier", role_id=role_cashier.id, branch_id=branch.id,
                   is_active=True)
    db.add_all([admin, cashier])
    db.commit()
    return engine, factory, db, branch, admin, cashier


def test_drill_interpreter_never_launches_the_packaged_app_exe(monkeypatch):
    monkeypatch.setattr(backup_routes.sys, "executable", r"C:\Python313\python.exe")
    assert backup_routes._drill_interpreter() == r"C:\Python313\python.exe"

    monkeypatch.setattr(backup_routes.sys, "executable", r"C:\App\lovely-tech-backend.exe")
    monkeypatch.setattr(
        backup_routes.shutil, "which",
        lambda name: r"C:\Python313\python.exe" if name == "python" else None,
    )
    assert backup_routes._drill_interpreter() == r"C:\Python313\python.exe"

    monkeypatch.setattr(backup_routes.shutil, "which", lambda _name: None)
    assert backup_routes._drill_interpreter() is None


def test_run_drill_endpoint_guards_and_success(monkeypatch):
    from app.api.deps import issue_session

    engine, factory, db, branch, admin, cashier = _use_http_db()
    admin_headers = {"Authorization": f"Bearer {issue_session(db, admin)[0]}"}
    cashier_headers = {"Authorization": f"Bearer {issue_session(db, cashier)[0]}"}
    db.commit()
    monkeypatch.setattr(settings, "critical_reauth_required", True)
    monkeypatch.setattr(backup_routes, "_require_server_role", lambda _db: None)
    completed = subprocess.CompletedProcess(
        [], 0, "DRILL PASS in 1.20s\n", "")
    monkeypatch.setattr(backup_routes.subprocess, "run", lambda *a, **k: completed)

    client = TestClient(app)
    url = "/api/v1/backup/run-drill"
    try:
        assert client.post(url).status_code == 401
        assert client.post(url, headers=cashier_headers,
                           params={"admin_password": "CashierPass123!"}).status_code == 403
        assert client.post(url, headers=admin_headers).status_code == 401
        assert client.post(url, headers=admin_headers,
                           params={"admin_password": "wrong"}).status_code == 401
        ok = client.post(url, headers=admin_headers,
                         params={"admin_password": "AdminPass123!"})
        assert ok.status_code == 200
        body = ok.json()
        assert body["ok"] is True and body["status"] == "PASS"
        assert body["elapsed_seconds"] >= 0
        assert "DRILL PASS" in body["log_excerpt"]

        db.expire_all()
        audit = db.scalar(select(AuditLog).where(
            AuditLog.action_type == "RESTORE_DRILL_MANUAL_RUN",
            AuditLog.actor_user_id == admin.id))
        assert audit is not None and audit.after_json["ok"] is True
    finally:
        db.rollback()
        db.execute(delete(UserSession).where(UserSession.user_id.in_([admin.id, cashier.id])))
        db.execute(delete(BackupScheduleConfig).where(BackupScheduleConfig.branch_id == branch.id))
        db.commit()
        db.close()
        engine.dispose()


def test_run_drill_endpoint_reports_failure_without_500(monkeypatch):
    from app.api.deps import issue_session

    engine, factory, db, branch, admin, cashier = _use_http_db()
    headers = {"Authorization": f"Bearer {issue_session(db, admin)[0]}"}
    db.commit()
    monkeypatch.setattr(settings, "critical_reauth_required", True)
    monkeypatch.setattr(backup_routes, "_require_server_role", lambda _db: None)
    failed = subprocess.CompletedProcess(
        [], 1, "VALIDATION FAILED:\n - sales: source=2 restored=1\n", "")
    monkeypatch.setattr(backup_routes.subprocess, "run", lambda *a, **k: failed)

    client = TestClient(app)
    try:
        response = client.post("/api/v1/backup/run-drill", headers=headers,
                               params={"admin_password": "AdminPass123!"})
        assert response.status_code == 200
        body = response.json()
        assert body["ok"] is False and body["status"] == "FAIL"
        assert "VALIDATION FAILED" in body["log_excerpt"]
        assert body["failure_reason"]
    finally:
        db.rollback()
        db.execute(delete(UserSession).where(UserSession.user_id.in_([admin.id, cashier.id])))
        db.execute(delete(BackupScheduleConfig).where(BackupScheduleConfig.branch_id == branch.id))
        db.commit()
        db.close()
        engine.dispose()
