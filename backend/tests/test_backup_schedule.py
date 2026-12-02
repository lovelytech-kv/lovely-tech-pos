"""Chunk 18a — automatic backup schedule, queue, advisory lock and API guards.

The DB tests use a connection-level transaction that is rolled back at the end,
so lovely_tech_test15 is not polluted by these rows. rclone is always mocked:
no test uploads to Google Drive.
"""
from __future__ import annotations

import hashlib
import subprocess
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch
from zoneinfo import ZoneInfo

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, delete, select, text
from sqlalchemy.orm import Session, sessionmaker

from app.backup import gdrive, scheduled
from app.backup.service import write_verified_backup
from app.core.config import settings
from app.main import app
from app.models.backup import BackupPoint
from app.models.backup_schedule import BackupScheduleConfig, BackupUploadQueue
from app.models.auth import UserSession
from app.models.master import Branch, Role, User
from app.models.security import AuditLog
from app.security.passwords import hash_password
from app.services import backup_schedule as svc


def _db_available() -> bool:
    try:
        with create_engine(settings.database_url).connect() as conn:
            conn.execute(text("SELECT 1"))
        return True
    except Exception:
        return False


pytestmark = pytest.mark.skipif(not _db_available(), reason="PostgreSQL is not reachable")

LOCAL = ZoneInfo("Asia/Colombo")


# --------------------------------------------------------------------------- fixtures
@pytest.fixture()
def rollback_db(tmp_path):
    """Session inside an outer transaction; everything rolls back on teardown."""
    engine = create_engine(settings.database_url)
    conn = engine.connect()
    trans = conn.begin()
    factory = sessionmaker(bind=conn, autoflush=False, expire_on_commit=False)
    db: Session = factory()
    suffix = uuid.uuid4().hex[:8]
    branch = Branch(code=f"SCH{suffix}", name=f"Schedule test {suffix}", is_active=True)
    role = Role(code=f"SCH_{suffix}", name="Schedule role", is_system=False)
    db.add_all([branch, role])
    db.flush()
    user = User(username=f"sch_{suffix}", password_hash="x", display_name="SCH",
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


def _config(db, branch_id, **overrides) -> BackupScheduleConfig:
    config = svc.get_config(db, branch_id=branch_id)
    for key, value in overrides.items():
        setattr(config, key, value)
    db.commit()
    return config


def _point(db, branch_id, tmp_path, name=None) -> BackupPoint:
    name = name or f"point-{uuid.uuid4().hex[:8]}.ltbak"
    dest = tmp_path / name
    write_verified_backup(b"dump-bytes", dest, secret=settings.secret_key, metadata={"format": "custom"})
    point = BackupPoint(branch_id=branch_id, state="VERIFIED", storage_target=str(tmp_path),
                        filename=name, sha256=hashlib.sha256(b"dump-bytes").hexdigest(),
                        verified_at=datetime.now(timezone.utc), sync_state="LOCAL_ONLY")
    db.add(point)
    db.commit()
    return point


def _queue(db, point, branch_id, attempts=0) -> BackupUploadQueue:
    row = BackupUploadQueue(backup_point_id=point.id, branch_id=branch_id, status="PENDING",
                            attempts=attempts, next_attempt_at=datetime.now(timezone.utc))
    db.add(row)
    db.commit()
    return row


# --------------------------------------------------------------------------- service
def test_get_config_returns_safe_default_on_first_call(rollback_db):
    db, branch = rollback_db["db"], rollback_db["branch"]
    config = svc.get_config(db, branch_id=branch.id)
    assert config.enabled is False
    assert config.schedule_time == "23:00"
    assert config.timezone == "Asia/Colombo"
    assert config.gdrive_enabled is False
    assert config.gdrive_remote == "gdrive"
    # Second call returns the same row, not a duplicate.
    assert svc.get_config(db, branch_id=branch.id).id == config.id


@pytest.mark.parametrize("bad_time", ["25:00", "23:60", "abc", "9:5", "23:00:00"])
def test_update_config_rejects_bad_time(rollback_db, bad_time):
    with pytest.raises(svc.BackupScheduleError):
        svc.update_config(rollback_db["db"], {"schedule_time": bad_time},
                          rollback_db["user"], branch_id=rollback_db["branch"].id)


def test_update_config_rejects_bad_timezone_and_empty_drive_fields(rollback_db):
    db, user, branch = rollback_db["db"], rollback_db["user"], rollback_db["branch"]
    with pytest.raises(svc.BackupScheduleError):
        svc.update_config(db, {"timezone": "Not/AZone"}, user, branch_id=branch.id)
    with pytest.raises(svc.BackupScheduleError):
        svc.update_config(db, {"gdrive_remote": "  "}, user, branch_id=branch.id)
    with pytest.raises(svc.BackupScheduleError):
        svc.update_config(db, {"gdrive_folder": ""}, user, branch_id=branch.id)


def test_update_config_accepts_valid_values_and_audits(rollback_db):
    db, user, branch = rollback_db["db"], rollback_db["user"], rollback_db["branch"]
    config = svc.update_config(
        db,
        {"enabled": True, "schedule_time": "22:30", "gdrive_enabled": True,
         "gdrive_remote": "gdrive", "gdrive_folder": "Lovely Tech"},
        user, branch_id=branch.id,
    )
    assert config.enabled and config.schedule_time == "22:30"
    audit = db.scalar(select(AuditLog).where(
        AuditLog.action_type == "BACKUP_SCHEDULE_UPDATED",
        AuditLog.entity_id == config.id,
    ))
    assert audit is not None
    assert audit.after_json["schedule_time"] == "22:30"


def test_should_run_now_when_time_passed_and_not_attempted_today():
    config = BackupScheduleConfig(branch_id=uuid.uuid4(), enabled=True,
                                  schedule_time="23:00", timezone="Asia/Colombo")
    now_local = datetime(2026, 12, 2, 23, 30, tzinfo=LOCAL)
    assert svc.should_run_now(config, now_local) is True


def test_should_run_now_false_before_schedule_time_or_after_same_day_attempt():
    config = BackupScheduleConfig(branch_id=uuid.uuid4(), enabled=True,
                                  schedule_time="23:00", timezone="Asia/Colombo")
    assert svc.should_run_now(config, datetime(2026, 12, 2, 22, 59, tzinfo=LOCAL)) is False
    config.last_attempt_at = datetime(2026, 12, 2, 23, 10, tzinfo=LOCAL)
    assert svc.should_run_now(config, datetime(2026, 12, 2, 23, 30, tzinfo=LOCAL)) is False
    # Next local day is allowed again.
    assert svc.should_run_now(config, datetime(2026, 12, 3, 23, 0, 1, tzinfo=LOCAL)) is True


def test_should_run_now_false_when_disabled():
    config = BackupScheduleConfig(branch_id=uuid.uuid4(), enabled=False,
                                  schedule_time="00:00", timezone="Asia/Colombo")
    assert svc.should_run_now(config, datetime(2026, 12, 2, 23, 30, tzinfo=LOCAL)) is False


def _slot_config(**overrides):
    values = dict(branch_id=uuid.uuid4(), enabled=True,
                  schedule_time="23:00", timezone="Asia/Colombo")
    values.update(overrides)
    return BackupScheduleConfig(**values)


def test_most_recent_scheduled_slot_before_and_after_tonight():
    config = _slot_config()
    assert svc.most_recent_scheduled_slot(
        config, datetime(2026, 12, 2, 10, 0, tzinfo=LOCAL)
    ) == datetime(2026, 12, 1, 23, 0, tzinfo=LOCAL)
    assert svc.most_recent_scheduled_slot(
        config, datetime(2026, 12, 2, 23, 1, tzinfo=LOCAL)
    ) == datetime(2026, 12, 2, 23, 0, tzinfo=LOCAL)
    config.enabled = False
    assert svc.most_recent_scheduled_slot(
        config, datetime(2026, 12, 2, 10, 0, tzinfo=LOCAL)
    ) is None


def test_slot_catch_up_case1_yesterday_slot_already_covered():
    # Ran yesterday 23:00; now today 10:00 -> nothing missed.
    config = _slot_config(
        last_scheduled_slot_at=datetime(2026, 12, 2, 23, 0, tzinfo=LOCAL),
        last_attempt_at=datetime(2026, 12, 2, 23, 0, tzinfo=LOCAL),
    )
    assert svc.should_catch_up(config, datetime(2026, 12, 3, 10, 0, tzinfo=LOCAL)) is False


def test_slot_catch_up_case2_missed_one_evening_after_several_days():
    # Last covered Monday 23:00; now Wednesday 10:00 -> Tuesday 23:00 is missed.
    config = _slot_config(
        last_scheduled_slot_at=datetime(2026, 11, 30, 23, 0, tzinfo=LOCAL),
        last_attempt_at=datetime(2026, 11, 30, 23, 0, tzinfo=LOCAL),
    )
    assert svc.should_catch_up(config, datetime(2026, 12, 2, 10, 0, tzinfo=LOCAL)) is True


def test_slot_catch_up_case3_never_run():
    config = _slot_config()
    assert svc.should_catch_up(config, datetime(2026, 12, 1, 10, 0, tzinfo=LOCAL)) is True


def test_slot_catch_up_case4_tonights_run_already_succeeded():
    config = _slot_config(
        last_scheduled_slot_at=datetime(2026, 12, 2, 23, 0, tzinfo=LOCAL),
        last_attempt_at=datetime(2026, 12, 2, 23, 5, tzinfo=LOCAL),
        last_backup_success_at=datetime(2026, 12, 2, 23, 5, tzinfo=LOCAL),
    )
    now = datetime(2026, 12, 2, 23, 30, tzinfo=LOCAL)
    assert svc.should_catch_up(config, now) is False
    assert svc.should_run_now(config, now) is False


def test_slot_catch_up_case5_disabled_never_catches_up():
    config = _slot_config(enabled=False)
    assert svc.should_catch_up(config, datetime(2026, 12, 3, 10, 0, tzinfo=LOCAL)) is False


def test_catch_up_48h_fallback_when_schedule_time_is_corrupt():
    now = datetime(2026, 12, 2, 12, 0, tzinfo=timezone.utc)
    config = _slot_config(schedule_time="not-a-time")
    config.last_backup_success_at = now - timedelta(hours=49)
    assert svc.should_catch_up(config, now) is True
    config.last_backup_success_at = now - timedelta(hours=2)
    assert svc.should_catch_up(config, now) is False


def test_catch_up_cooldown_prevents_retry_loop_after_failure():
    now = datetime(2026, 12, 2, 12, 0, tzinfo=timezone.utc)
    config = BackupScheduleConfig(branch_id=uuid.uuid4(), enabled=True,
                                  schedule_time="23:00", timezone="Asia/Colombo",
                                  last_attempt_at=now - timedelta(minutes=5))
    assert svc.catch_up_allowed(config, now) is False
    config.last_attempt_at = now - timedelta(minutes=61)
    assert svc.catch_up_allowed(config, now) is True


# --------------------------------------------------------------------------- queue
def test_upload_failure_sets_first_backoff_to_five_minutes(rollback_db):
    db, branch, tmp = rollback_db["db"], rollback_db["branch"], rollback_db["tmp"]
    config = _config(db, branch.id, gdrive_enabled=True)
    point = _point(db, branch.id, tmp)
    row = _queue(db, point, branch.id)
    runner = scheduled.ScheduledBackupRunner(session_factory=rollback_db["factory"], cfg=settings)
    with patch.object(scheduled, "upload_file", return_value=(False, "", "network down")):
        ok = runner._process_upload(db, row, config)
    db.refresh(row)
    assert ok is False
    assert row.status == "PENDING" and row.attempts == 1
    delta = row.next_attempt_at - datetime.now(timezone.utc)
    assert timedelta(minutes=4) < delta <= timedelta(minutes=6)


def test_tenth_upload_failure_abandons_queue_row(rollback_db):
    db, branch, tmp = rollback_db["db"], rollback_db["branch"], rollback_db["tmp"]
    config = _config(db, branch.id, gdrive_enabled=True)
    point = _point(db, branch.id, tmp)
    row = _queue(db, point, branch.id, attempts=9)
    runner = scheduled.ScheduledBackupRunner(session_factory=rollback_db["factory"], cfg=settings)
    with patch.object(scheduled, "upload_file", return_value=(False, "", "still down")):
        runner._process_upload(db, row, config)
    db.refresh(row)
    assert row.attempts == 10
    assert row.status == "ABANDONED"
    audit = db.scalar(select(AuditLog).where(
        AuditLog.action_type == "BACKUP_UPLOAD_FAILED",
        AuditLog.entity_id == point.id,
    ))
    assert audit is not None and audit.after_json["abandoned"] is True


def test_upload_success_records_remote_path_and_hash(rollback_db):
    db, branch, tmp = rollback_db["db"], rollback_db["branch"], rollback_db["tmp"]
    config = _config(db, branch.id, gdrive_enabled=True)
    point = _point(db, branch.id, tmp)
    row = _queue(db, point, branch.id)
    runner = scheduled.ScheduledBackupRunner(session_factory=rollback_db["factory"], cfg=settings)
    remote = "gdrive:Lovely Tech/2026/12/" + point.filename
    with patch.object(scheduled, "upload_file", return_value=(True, remote, None)):
        assert runner._process_upload(db, row, config) is True
    db.refresh(row)
    expected = hashlib.sha256((tmp / point.filename).read_bytes()).hexdigest()
    assert row.status == "SUCCESS"
    assert row.remote_path == remote
    assert row.remote_sha256 == expected
    assert point.sync_state == "SYNCED"
    audit = db.scalar(select(AuditLog).where(AuditLog.action_type == "BACKUP_UPLOAD_SUCCESS",
                                             AuditLog.entity_id == point.id))
    assert audit is not None


def test_queue_processing_is_skipped_while_upload_is_in_progress(rollback_db):
    db, branch, tmp = rollback_db["db"], rollback_db["branch"], rollback_db["tmp"]
    config = _config(db, branch.id, gdrive_enabled=True)
    point = _point(db, branch.id, tmp)
    row = _queue(db, point, branch.id)
    row.status = "IN_PROGRESS"
    db.commit()
    runner = scheduled.ScheduledBackupRunner(session_factory=rollback_db["factory"], cfg=settings)
    assert runner._process_queue(db, config) == 0


def test_stale_in_progress_upload_is_recovered_after_crash(rollback_db):
    db, branch, tmp = rollback_db["db"], rollback_db["branch"], rollback_db["tmp"]
    point = _point(db, branch.id, tmp)
    row = _queue(db, point, branch.id)
    row.status = "IN_PROGRESS"
    row.updated_at = datetime.now(timezone.utc) - timedelta(minutes=20)
    db.commit()
    runner = scheduled.ScheduledBackupRunner(session_factory=rollback_db["factory"], cfg=settings)
    assert runner._recover_stale_uploads(db) == 1
    db.refresh(row)
    assert row.status == "PENDING"
    assert row.next_attempt_at is not None


def test_orphan_verified_backup_is_requeued_by_reconciliation(rollback_db):
    db, branch, tmp = rollback_db["db"], rollback_db["branch"], rollback_db["tmp"]
    config = _config(db, branch.id, gdrive_enabled=True)
    point = _point(db, branch.id, tmp)
    point.created_at = datetime.now(timezone.utc) - timedelta(hours=2)
    db.commit()
    runner = scheduled.ScheduledBackupRunner(session_factory=rollback_db["factory"], cfg=settings)

    assert runner._reconcile_orphan_uploads(db, config) == 1
    row = db.scalar(select(BackupUploadQueue).where(
        BackupUploadQueue.backup_point_id == point.id))
    assert row is not None and row.status == "PENDING" and row.attempts == 0
    audit = db.scalar(select(AuditLog).where(
        AuditLog.action_type == "BACKUP_ORPHAN_REQUEUED",
        AuditLog.entity_id == point.id))
    assert audit is not None
    # A second tick sees the new queue row and does nothing.
    assert runner._reconcile_orphan_uploads(db, config) == 0


def test_reconciliation_ignores_recent_and_abandoned_backups(rollback_db):
    db, branch, tmp = rollback_db["db"], rollback_db["branch"], rollback_db["tmp"]
    config = _config(db, branch.id, gdrive_enabled=True)
    recent = _point(db, branch.id, tmp)  # created just now: may still be finishing
    abandoned_point = _point(db, branch.id, tmp)
    abandoned_point.created_at = datetime.now(timezone.utc) - timedelta(hours=3)
    row = _queue(db, abandoned_point, branch.id, attempts=10)
    row.status = "ABANDONED"
    db.commit()
    runner = scheduled.ScheduledBackupRunner(session_factory=rollback_db["factory"], cfg=settings)

    assert runner._reconcile_orphan_uploads(db, config) == 0
    db.refresh(row)
    assert row.status == "ABANDONED", "reconciliation must not silently revive a failed upload"
    assert db.scalar(select(BackupUploadQueue).where(
        BackupUploadQueue.backup_point_id == recent.id)) is None


def test_unverified_backup_point_is_never_uploaded(rollback_db):
    db, branch, tmp = rollback_db["db"], rollback_db["branch"], rollback_db["tmp"]
    config = _config(db, branch.id, gdrive_enabled=True)
    point = _point(db, branch.id, tmp)
    point.state = "FAILED"
    db.commit()
    row = _queue(db, point, branch.id)
    runner = scheduled.ScheduledBackupRunner(session_factory=rollback_db["factory"], cfg=settings)
    with patch.object(scheduled, "upload_file") as upload:
        assert runner._process_upload(db, row, config) is False
    upload.assert_not_called()
    db.refresh(row)
    assert row.attempts == 1
    assert "not verified" in row.last_error


# --------------------------------------------------------------------------- backup job
def test_backup_job_records_success_and_queues_drive_upload(rollback_db, monkeypatch):
    db, branch, tmp = rollback_db["db"], rollback_db["branch"], rollback_db["tmp"]
    config = _config(db, branch.id, enabled=True, gdrive_enabled=True)
    cfg = settings.model_copy(update={"backup_root": str(tmp / "backups"),
                                      "google_drive_rclone_remote": ""})

    def fake_create(db_, *, branch_id, user_id, filename, cfg=None, **_kwargs):
        dest = Path(cfg.backup_root) / filename
        write_verified_backup(b"dump", dest, secret=cfg.secret_key, metadata={"format": "custom"})
        point = BackupPoint(branch_id=branch_id, state="VERIFIED", storage_target=str(dest.parent),
                            filename=filename, sha256=hashlib.sha256(b"dump").hexdigest(),
                            verified_at=datetime.now(timezone.utc), sync_state="LOCAL_ONLY")
        db_.add(point)
        db_.commit()
        return point

    monkeypatch.setattr(scheduled, "create_verified_backup", fake_create)
    runner = scheduled.ScheduledBackupRunner(session_factory=rollback_db["factory"], cfg=cfg)
    point = runner._run_backup_job(db, config, catch_up=True)
    db.refresh(config)
    assert config.last_backup_success_at is not None
    assert config.last_scheduled_slot_at is not None
    assert config.last_backup_error is None
    queue_row = db.scalar(select(BackupUploadQueue).where(
        BackupUploadQueue.backup_point_id == point.id))
    assert queue_row is not None and queue_row.status == "PENDING"
    audit = db.scalar(select(AuditLog).where(AuditLog.action_type == "BACKUP_CREATED",
                                             AuditLog.entity_id == point.id))
    assert audit is not None and audit.after_json["catch_up"] is True


def test_backup_job_failure_keeps_previous_success_timestamp(rollback_db, monkeypatch):
    db, branch = rollback_db["db"], rollback_db["branch"]
    previous = datetime(2026, 11, 1, 12, 0, tzinfo=timezone.utc)
    config = _config(db, branch.id, enabled=True, last_backup_success_at=previous)

    def explode(*_args, **_kwargs):
        raise RuntimeError("pg_dump exploded")

    monkeypatch.setattr(scheduled, "create_verified_backup", explode)
    runner = scheduled.ScheduledBackupRunner(session_factory=rollback_db["factory"], cfg=settings)
    with pytest.raises(RuntimeError):
        runner._run_backup_job(db, config, catch_up=False)
    db.refresh(config)
    assert config.last_backup_success_at == previous
    assert "pg_dump exploded" in config.last_backup_error


# --------------------------------------------------------------------------- advisory lock
def test_two_concurrent_runners_only_one_holds_the_lock():
    engine = create_engine(settings.database_url)
    engine2 = create_engine(settings.database_url)
    results: list[bool] = []
    barrier = threading.Barrier(2)

    def worker(eng):
        barrier.wait()
        with scheduled.advisory_lock(eng) as acquired:
            results.append(acquired)
            if acquired:
                time.sleep(0.4)

    threads = [threading.Thread(target=worker, args=(eng,)) for eng in (engine, engine2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=10)
    engine.dispose()
    engine2.dispose()
    assert results.count(True) == 1
    assert results.count(False) == 1


def test_advisory_lock_released_when_job_raises():
    engine = create_engine(settings.database_url)
    try:
        with pytest.raises(RuntimeError):
            with scheduled.advisory_lock(engine) as acquired:
                assert acquired is True
                raise RuntimeError("job blew up")
        # A brand-new pool proves the lock was really released, not re-entered.
        fresh = create_engine(settings.database_url)
        try:
            with scheduled.advisory_lock(fresh) as acquired:
                assert acquired is True
        finally:
            fresh.dispose()
    finally:
        engine.dispose()


class _FakeResult:
    def __init__(self, value=True):
        self._value = value

    def scalar(self):
        return self._value


class _FakeConnection:
    def __init__(self, fail_unlock=False):
        self.executed: list[str] = []
        self.fail_unlock = fail_unlock
        self.committed = 0
        self.rolled_back = 0
        self.closed = False
        self.invalidated = False

    def execute(self, statement, params=None):
        sql = str(statement)
        self.executed.append(sql)
        if self.fail_unlock and "pg_advisory_unlock" in sql:
            raise RuntimeError("connection died during unlock")
        return _FakeResult(True)

    def commit(self):
        self.committed += 1

    def rollback(self):
        self.rolled_back += 1

    def close(self):
        self.closed = True

    def invalidate(self):
        self.invalidated = True


class _FakeEngine:
    def __init__(self, connection):
        self._connection = connection
        self.connect_calls = 0

    def connect(self):
        self.connect_calls += 1
        return self._connection


def test_advisory_lock_and_unlock_use_the_same_connection():
    """T3: one connection takes the lock, holds it across the job, and unlocks it."""
    connection = _FakeConnection()
    engine = _FakeEngine(connection)
    with scheduled.advisory_lock(engine) as acquired:
        assert acquired is True
        # Simulate job work performed while the lock is held.
        connection.execute("SELECT 1")
    assert engine.connect_calls == 1, "lock must not be taken on one connection and released on another"
    assert "pg_try_advisory_lock" in connection.executed[0]
    assert "pg_advisory_unlock" in connection.executed[-1]
    assert connection.committed >= 1
    assert connection.closed is True


def test_advisory_lock_released_on_same_connection_after_exception():
    connection = _FakeConnection()
    engine = _FakeEngine(connection)
    with pytest.raises(RuntimeError):
        with scheduled.advisory_lock(engine) as acquired:
            assert acquired is True
            raise RuntimeError("job blew up")
    assert engine.connect_calls == 1
    assert any("pg_advisory_unlock" in sql for sql in connection.executed)
    assert connection.closed is True


def test_failed_unlock_invalidates_connection_so_the_lock_cannot_leak():
    connection = _FakeConnection(fail_unlock=True)
    engine = _FakeEngine(connection)
    with scheduled.advisory_lock(engine) as acquired:
        assert acquired is True
    assert connection.invalidated is True
    assert connection.closed is True


def test_lock_is_held_for_the_entire_job_body():
    """A second connection cannot start a backup while the first holds the lock."""
    engine = create_engine(settings.database_url)
    other = create_engine(settings.database_url)
    try:
        with scheduled.advisory_lock(engine) as acquired:
            assert acquired is True
            with other.connect() as second:
                assert second.execute(
                    text("SELECT pg_try_advisory_lock(:lock_id)"),
                    {"lock_id": scheduled.ADVISORY_LOCK_ID},
                ).scalar() is False
        with other.connect() as second:
            assert second.execute(
                text("SELECT pg_try_advisory_lock(:lock_id)"),
                {"lock_id": scheduled.ADVISORY_LOCK_ID},
            ).scalar() is True
            second.execute(text("SELECT pg_advisory_unlock(:lock_id)"),
                           {"lock_id": scheduled.ADVISORY_LOCK_ID})
            second.commit()
    finally:
        engine.dispose()
        other.dispose()


# --------------------------------------------------------------------------- rclone wrapper
def test_test_connection_reports_unconfigured_remote(monkeypatch):
    monkeypatch.setattr(gdrive, "rclone_installed", lambda _bin: True)
    monkeypatch.setattr(gdrive, "_run", lambda cmd, timeout=15: subprocess.CompletedProcess(
        cmd, 1, "", "CRITICAL: Failed to create file system for \"gdrive:\": "
                    "didn't find section in config file (\"gdrive\")"))
    ok, error = gdrive.test_connection("gdrive")
    assert ok is False
    assert "not configured" in error


def test_upload_always_downloads_back_and_verifies(monkeypatch, tmp_path):
    """T4: success requires a real download whose SHA-256 matches the local file."""
    local = tmp_path / "backup.ltbak"
    local.write_bytes(b"local-backup-bytes")
    expected = hashlib.sha256(local.read_bytes()).hexdigest()
    calls: list[list[str]] = []
    downloaded: list[Path] = []

    def fake_run(cmd, timeout=60):
        calls.append(cmd)
        if cmd[1] == "copyto":
            downloaded.append(Path(cmd[3]))
            Path(cmd[3]).write_bytes(local.read_bytes())
        return subprocess.CompletedProcess(cmd, 0, "", "")

    monkeypatch.setattr(gdrive, "_run", fake_run)
    monkeypatch.setattr(gdrive, "rclone_installed", lambda _bin: True)
    ok, remote_path, error = gdrive.upload_file(local, "gdrive", "Lovely Tech", expected,
                                                created_at=datetime(2026, 12, 2, 20, 0,
                                                                    tzinfo=timezone.utc))
    assert ok is True and error is None
    assert remote_path == "gdrive:Lovely Tech/2026/12/backup.ltbak"
    # Never trust remote metadata: no sha256sum/hashsum call, always a copyto read-back.
    assert [cmd[1] for cmd in calls] == ["mkdir", "copy", "copyto"]
    assert not any(cmd[1] in ("sha256sum", "hashsum") for cmd in calls)
    assert downloaded and not downloaded[0].exists(), "verification temp file must be removed"
    assert local.exists()


def test_upload_download_mismatch_deletes_remote_and_cleans_temp(monkeypatch, tmp_path):
    local = tmp_path / "backup.ltbak"
    local.write_bytes(b"local-backup-bytes")
    expected = hashlib.sha256(local.read_bytes()).hexdigest()
    calls: list[list[str]] = []
    downloaded: list[Path] = []

    def fake_run(cmd, timeout=60):
        calls.append(cmd)
        if cmd[1] == "copyto":
            downloaded.append(Path(cmd[3]))
            Path(cmd[3]).write_bytes(b"different-bytes")  # remote corruption
        return subprocess.CompletedProcess(cmd, 0, "", "")

    monkeypatch.setattr(gdrive, "_run", fake_run)
    monkeypatch.setattr(gdrive, "rclone_installed", lambda _bin: True)
    ok, remote_path, error = gdrive.upload_file(local, "gdrive", "Lovely Tech", expected)
    assert ok is False
    assert remote_path == ""
    assert "checksum mismatch after download" in error
    assert any(cmd[1] == "deletefile" for cmd in calls)
    assert downloaded and not downloaded[0].exists(), "temp file must be removed on failure"
    assert local.exists(), "upload code must never delete the local backup"


def test_upload_download_timeout_deletes_remote_and_cleans_temp(monkeypatch, tmp_path):
    local = tmp_path / "backup.ltbak"
    local.write_bytes(b"local-backup-bytes")
    expected = hashlib.sha256(local.read_bytes()).hexdigest()
    calls: list[list[str]] = []
    downloaded: list[Path] = []

    def fake_run(cmd, timeout=60):
        calls.append(cmd)
        if cmd[1] == "copyto":
            downloaded.append(Path(cmd[3]))
            raise subprocess.TimeoutExpired(cmd, timeout)
        return subprocess.CompletedProcess(cmd, 0, "", "")

    monkeypatch.setattr(gdrive, "_run", fake_run)
    monkeypatch.setattr(gdrive, "rclone_installed", lambda _bin: True)
    ok, remote_path, error = gdrive.upload_file(local, "gdrive", "Lovely Tech", expected)
    assert ok is False and remote_path == ""
    assert "timed out" in error
    # The upload may have partially landed, so it must be removed before retrying.
    assert any(cmd[1] == "deletefile" for cmd in calls)
    assert downloaded and not downloaded[0].exists(), "temp file must be removed on timeout"
    assert local.exists()


def test_upload_refuses_local_hash_mismatch(monkeypatch, tmp_path):
    local = tmp_path / "backup.ltbak"
    local.write_bytes(b"local-backup-bytes")
    monkeypatch.setattr(gdrive, "rclone_installed", lambda _bin: True)
    called = []
    monkeypatch.setattr(gdrive, "_run", lambda *a, **k: called.append(a) or subprocess.CompletedProcess([], 0, "", ""))
    ok, _, error = gdrive.upload_file(local, "gdrive", "Lovely Tech", "1" * 64)
    assert ok is False and "Local backup checksum mismatch" in error
    assert called == [], "nothing should be uploaded when the local hash is wrong"


# --------------------------------------------------------------------------- API guards
def _create_user(db, branch_id, role_code, password):
    role = db.scalar(select(Role).where(Role.code == role_code))
    if role is None:
        role = Role(code=role_code, name=role_code.title(), is_system=True)
        db.add(role)
        db.flush()
    user = User(username=f"{role_code.lower()}_{uuid.uuid4().hex[:8]}",
                password_hash=hash_password(password), display_name=role_code,
                role_id=role.id, branch_id=branch_id, is_active=True)
    db.add(user)
    db.commit()
    return user


def test_api_schedule_is_admin_only_and_requires_reauth(monkeypatch):
    from app.api.deps import issue_session

    engine = create_engine(settings.database_url)
    factory = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    db = factory()
    suffix = uuid.uuid4().hex[:8]
    branch = Branch(code=f"API{suffix}", name=f"API {suffix}", is_active=True)
    db.add(branch)
    db.commit()
    admin = _create_user(db, branch.id, "ADMIN", "AdminPass123!")
    cashier = _create_user(db, branch.id, "CASHIER", "CashierPass123!")
    admin_headers = {"Authorization": f"Bearer {issue_session(db, admin)[0]}"}
    cashier_headers = {"Authorization": f"Bearer {issue_session(db, cashier)[0]}"}
    db.commit()
    monkeypatch.setattr(settings, "critical_reauth_required", True)
    client = TestClient(app)
    try:
        assert client.get("/api/v1/backup/schedule").status_code == 401
        assert client.get("/api/v1/backup/schedule", headers=cashier_headers).status_code == 403
        assert client.get("/api/v1/backup/schedule", headers=admin_headers).status_code == 200

        body = {"enabled": False, "schedule_time": "22:15", "gdrive_enabled": False,
                "gdrive_remote": "gdrive", "gdrive_folder": "Lovely Tech"}
        assert client.put("/api/v1/backup/schedule", json=body,
                          headers=admin_headers).status_code == 401
        assert client.put("/api/v1/backup/schedule", json={**body, "admin_password": "wrong"},
                          headers=admin_headers).status_code == 401
        ok = client.put("/api/v1/backup/schedule",
                        json={**body, "admin_password": "AdminPass123!"},
                        headers=admin_headers)
        assert ok.status_code == 200 and ok.json()["schedule_time"] == "22:15"

        assert client.post("/api/v1/backup/gdrive/test-connection",
                           headers=admin_headers).status_code == 401
        assert client.post("/api/v1/backup/run-now",
                           headers=admin_headers).status_code == 401
        assert client.post("/api/v1/backup/run-now",
                           headers=cashier_headers,
                           params={"admin_password": "CashierPass123!"}).status_code == 403
        assert client.get("/api/v1/backup/status/plus",
                          headers=cashier_headers).status_code == 200
    finally:
        db.rollback()
        # The HTTP requests commit through their own sessions. audit_log is
        # append-only (trigger), so its rows cannot be deleted; the branch and
        # users are therefore left in place (as other suites already do) and
        # only the non-audited config/session rows are removed.
        db.execute(delete(UserSession).where(UserSession.user_id.in_([admin.id, cashier.id])))
        db.execute(delete(BackupScheduleConfig).where(BackupScheduleConfig.branch_id == branch.id))
        db.commit()
        db.close()
        engine.dispose()


def test_upload_retry_endpoints(monkeypatch, tmp_path):
    """T2: an admin can re-queue FAILED/ABANDONED uploads; bad states are refused."""
    from app.api.deps import issue_session

    engine = create_engine(settings.database_url)
    factory = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    db = factory()
    suffix = uuid.uuid4().hex[:8]
    branch = Branch(code=f"RT{suffix}", name=f"Retry {suffix}", is_active=True)
    db.add(branch)
    db.commit()
    admin = _create_user(db, branch.id, "ADMIN", "AdminPass123!")
    cashier = _create_user(db, branch.id, "CASHIER", "CashierPass123!")
    admin_headers = {"Authorization": f"Bearer {issue_session(db, admin)[0]}"}
    cashier_headers = {"Authorization": f"Bearer {issue_session(db, cashier)[0]}"}
    db.commit()
    monkeypatch.setattr(settings, "critical_reauth_required", True)

    abandoned = _point(db, branch.id, tmp_path)
    abandoned_row = _queue(db, abandoned, branch.id, attempts=10)
    abandoned_row.status = "ABANDONED"
    abandoned_row.last_error = "remote not configured"
    success = _point(db, branch.id, tmp_path)
    success_row = _queue(db, success, branch.id)
    success_row.status = "SUCCESS"
    bulk_one = _point(db, branch.id, tmp_path)
    bulk_row_one = _queue(db, bulk_one, branch.id, attempts=10)
    bulk_row_one.status = "ABANDONED"
    bulk_two = _point(db, branch.id, tmp_path)
    bulk_row_two = _queue(db, bulk_two, branch.id, attempts=10)
    bulk_row_two.status = "ABANDONED"
    db.commit()

    client = TestClient(app)
    url = f"/api/v1/backup/upload/retry/{abandoned_row.id}"
    good = {"admin_password": "AdminPass123!"}
    try:
        assert client.post(url).status_code == 401
        assert client.post(url, headers=cashier_headers,
                           params={"admin_password": "CashierPass123!"}).status_code == 403
        assert client.post(url, headers=admin_headers).status_code == 401
        # SUCCESS cannot be retried.
        assert client.post(f"/api/v1/backup/upload/retry/{success_row.id}",
                           headers=admin_headers, params=good).status_code == 409
        # ABANDONED -> PENDING with a cleared attempt counter.
        ok = client.post(url, headers=admin_headers, params=good)
        assert ok.status_code == 200
        body = ok.json()
        assert body["ok"] is True and body["status"] == "PENDING"
        assert body["next_attempt_at"]
        db.expire_all()
        row = db.get(BackupUploadQueue, abandoned_row.id)
        assert row.status == "PENDING" and row.attempts == 0 and row.last_error is None
        audit = db.scalar(select(AuditLog).where(
            AuditLog.action_type == "BACKUP_UPLOAD_RETRY_MANUAL",
            AuditLog.entity_id == abandoned.id))
        assert audit is not None and audit.after_json["previous_status"] == "ABANDONED"
        # Retrying a now-PENDING row is a conflict.
        assert client.post(url, headers=admin_headers, params=good).status_code == 409
        # Bulk retry resets both remaining ABANDONED rows.
        bulk = client.post("/api/v1/backup/upload/retry-all-abandoned",
                           headers=admin_headers, params=good)
        assert bulk.status_code == 200
        assert bulk.json()["count_reset"] == 2
        db.expire_all()
        assert db.get(BackupUploadQueue, bulk_row_one.id).status == "PENDING"
        assert db.get(BackupUploadQueue, bulk_row_two.id).status == "PENDING"
        bulk_audit = db.scalar(select(AuditLog).where(
            AuditLog.action_type == "BACKUP_UPLOAD_RETRY_BULK"))
        assert bulk_audit is not None and bulk_audit.after_json["count_reset"] == 2
    finally:
        db.rollback()
        db.execute(delete(BackupUploadQueue).where(BackupUploadQueue.branch_id == branch.id))
        db.execute(delete(BackupPoint).where(BackupPoint.branch_id == branch.id))
        db.execute(delete(BackupScheduleConfig).where(BackupScheduleConfig.branch_id == branch.id))
        db.execute(delete(UserSession).where(UserSession.user_id.in_([admin.id, cashier.id])))
        db.commit()
        db.close()
        engine.dispose()


def test_client_role_skips_runner_and_rejects_schedule_endpoints(monkeypatch):
    """T1: a CLIENT machine must never start the scheduler or manage its schedule."""
    from app.api.deps import issue_session
    from app.models.machine_identity import MachineIdentity

    engine = create_engine(settings.database_url)
    factory = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    db = factory()
    suffix = uuid.uuid4().hex[:8]
    branch = Branch(code=f"CL{suffix}", name=f"Client {suffix}", is_active=True)
    db.add(branch)
    db.commit()
    admin = _create_user(db, branch.id, "ADMIN", "AdminPass123!")
    headers = {"Authorization": f"Bearer {issue_session(db, admin)[0]}"}
    db.commit()

    machine = db.scalar(select(MachineIdentity).limit(1))
    created_machine = False
    if machine is None:
        machine = MachineIdentity(machine_role="CLIENT", registered_at=datetime.now(timezone.utc))
        db.add(machine)
        created_machine = True
        original_role = None
    else:
        original_role = machine.machine_role
        machine.machine_role = "CLIENT"
    db.commit()

    import app.main as main_module
    try:
        with patch.object(main_module, "start_mdns_advertisement", lambda: None), \
             patch.object(main_module, "stop_mdns_advertisement", lambda: None), \
             patch.object(main_module, "start_time_sync", lambda: None), \
             patch.object(main_module, "stop_time_sync", lambda _task: None), \
             patch.object(main_module, "verify_alembic_version", lambda: None):
            with TestClient(main_module.app) as client:
                assert client.get("/api/v1/health").status_code == 200
                assert main_module.app.state.backup_runner_task is None
                assert main_module.app.state.backup_runner is None
                resp = client.get("/api/v1/backup/schedule", headers=headers)
                assert resp.status_code == 503
                assert "SERVER only" in resp.json()["detail"]
    finally:
        if created_machine:
            db.delete(machine)
        else:
            machine.machine_role = original_role
        db.execute(delete(UserSession).where(UserSession.user_id == admin.id))
        db.execute(delete(BackupScheduleConfig).where(BackupScheduleConfig.branch_id == branch.id))
        db.commit()
        db.close()
        engine.dispose()


def test_startup_spawns_and_cancels_scheduled_runner():
    import app.main as main_module

    with patch.object(main_module, "start_mdns_advertisement", lambda: None), \
         patch.object(main_module, "stop_mdns_advertisement", lambda: None), \
         patch.object(main_module, "start_time_sync", lambda: None), \
         patch.object(main_module, "stop_time_sync", lambda _task: None), \
         patch.object(main_module, "verify_alembic_version", lambda: None):
        with TestClient(main_module.app) as client:
            assert client.get("/api/v1/health").status_code == 200
            task = main_module.app.state.backup_runner_task
            assert task is not None
            assert main_module.app.state.backup_runner is not None
        assert task.done(), "runner task must be cancelled and awaited on shutdown"
