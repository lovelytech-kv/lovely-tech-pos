"""Chunk 16h — Google Drive folder sync, retention, weekly schedule, and sync API tests."""
from __future__ import annotations

import hashlib
import os
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.orm import Session, sessionmaker

from app.backup import gdrive_folder
from app.backup.service import write_verified_backup
from app.core.config import settings
from app.models.backup import BackupPoint
from app.models.backup_schedule import BackupScheduleConfig
from app.models.master import Branch, Role, User
from app.services import backup_schedule as svc

LOCAL = ZoneInfo("Asia/Colombo")


def _db_available() -> bool:
    try:
        with create_engine(settings.database_url).connect() as conn:
            conn.execute(text("SELECT 1"))
        return True
    except Exception:
        return False


def test_test_folder_creates_and_verifies_writable_folder(tmp_path):
    target = tmp_path / "My Drive" / "LovelyTechPOS Backups"
    ok, normalized, error = gdrive_folder.test_folder(str(target))
    assert ok is True
    assert error is None
    assert normalized == str(target)
    assert target.is_dir()
    # Temp probe file must be removed.
    assert list(target.iterdir()) == []


def test_test_folder_rejects_relative_and_traversal_paths():
    ok, _, err = gdrive_folder.test_folder("relative/backups")
    assert ok is False and "full folder path" in (err or "")
    ok, _, err = gdrive_folder.test_folder(str(Path("C:/tmp/../evil")))
    assert ok is False and ".." in (err or "")
    ok, _, err = gdrive_folder.test_folder("")
    assert ok is False and "required" in (err or "")


def test_copy_backup_to_folder_verifies_size_and_is_atomic(tmp_path):
    src = tmp_path / "local" / "shop-20261221.ltbak"
    src.parent.mkdir(parents=True)
    src.write_bytes(b"encrypted-backup-payload-" * 50)
    dest_dir = tmp_path / "drive"

    ok, dest_path, err = gdrive_folder.copy_backup_to_folder(src, str(dest_dir))
    assert ok is True
    assert err is None
    dest = Path(dest_path)
    assert dest.is_file()
    assert dest.stat().st_size == src.stat().st_size
    assert dest.read_bytes() == src.read_bytes()
    # No leftover .part files.
    assert not any(p.name.endswith(".part") for p in dest_dir.iterdir())
    # Source file untouched.
    assert src.is_file()


def test_copy_backup_fails_gracefully_for_missing_source(tmp_path):
    ok, dest_path, err = gdrive_folder.copy_backup_to_folder(
        tmp_path / "missing.ltbak",
        str(tmp_path / "drive"),
    )
    assert ok is False
    assert dest_path == ""
    assert "not found" in (err or "").lower()


def test_prune_old_copies_keeps_newest_n_and_ignores_non_ltbak(tmp_path):
    folder = tmp_path / "drive"
    folder.mkdir()
    notes = folder / "readme.txt"
    notes.write_text("do not delete", encoding="utf-8")

    files = []
    base = time.time() - 500
    for idx in range(5):
        f = folder / f"backup-{idx}.ltbak"
        f.write_bytes(b"x" * 10)
        os.utime(f, (base + idx * 10, base + idx * 10))
        files.append(f)

    # Keep 0 -> deletes nothing
    removed, err = gdrive_folder.prune_old_copies(str(folder), 0)
    assert removed == 0 and err is None
    assert all(f.exists() for f in files)

    # Keep 2 -> removes oldest 3 .ltbak files, keeps readme.txt and newest 2
    removed, err = gdrive_folder.prune_old_copies(str(folder), 2, protected_filename="backup-4.ltbak")
    assert removed == 3 and err is None
    assert notes.exists()
    assert not files[0].exists()
    assert not files[1].exists()
    assert not files[2].exists()
    assert files[3].exists()
    assert files[4].exists()


def test_weekly_schedule_due_time_and_slot_calculation():
    # Monday = 0 .. Sunday = 6. Let's schedule weekly on Sunday (6) at 23:00.
    cfg = BackupScheduleConfig(
        branch_id=uuid.uuid4(),
        enabled=True,
        schedule_time="23:00",
        schedule_frequency="weekly",
        schedule_day_of_week=6,
        timezone="Asia/Colombo",
    )
    # 2026-12-20 is Sunday; 2026-12-21 is Monday.
    saturday = datetime(2026, 12, 19, 23, 30, tzinfo=LOCAL)
    sunday_early = datetime(2026, 12, 20, 22, 59, tzinfo=LOCAL)
    sunday_due = datetime(2026, 12, 20, 23, 5, tzinfo=LOCAL)
    monday = datetime(2026, 12, 21, 9, 0, tzinfo=LOCAL)

    assert svc.should_run_now(cfg, saturday) is False
    assert svc.should_run_now(cfg, sunday_early) is False
    assert svc.should_run_now(cfg, sunday_due) is True
    assert svc.should_run_now(cfg, monday) is False

    # Catch-up slot on Monday morning is Sunday 23:00.
    assert svc.most_recent_scheduled_slot(cfg, monday) == datetime(2026, 12, 20, 23, 0, tzinfo=LOCAL)
    # Catch-up slot before Sunday 23:00 is the previous Sunday 23:00.
    assert svc.most_recent_scheduled_slot(cfg, sunday_early) == datetime(2026, 12, 13, 23, 0, tzinfo=LOCAL)


@pytest.mark.skipif(not _db_available(), reason="PostgreSQL is not reachable")
def test_folder_sync_settings_persistence_and_manual_sync(tmp_path):
    engine = create_engine(settings.database_url)
    conn = engine.connect()
    trans = conn.begin()
    factory = sessionmaker(bind=conn, autoflush=False, expire_on_commit=False)
    db: Session = factory()
    try:
        suffix = uuid.uuid4().hex[:8]
        branch = Branch(code=f"GD{suffix}", name=f"GDrive {suffix}", is_active=True)
        role = Role(code=f"GD_{suffix}", name="Admin", is_system=False)
        db.add_all([branch, role])
        db.flush()
        user = User(
            username=f"gd_{suffix}",
            password_hash="x",
            display_name="GD Admin",
            role_id=role.id,
            branch_id=branch.id,
        )
        db.add(user)
        db.commit()

        drive_dir = tmp_path / "gdrive"
        config = svc.update_config(
            db,
            {
                "enabled": True,
                "schedule_frequency": "weekly",
                "schedule_day_of_week": 5,
                "schedule_time": "21:30",
                "gdrive_enabled": True,
                "gdrive_sync_mode": "folder",
                "gdrive_local_path": str(drive_dir),
                "gdrive_retention_count": 3,
            },
            user,
            branch_id=branch.id,
        )
        assert config.schedule_frequency == "weekly"
        assert config.schedule_day_of_week == 5
        assert config.gdrive_sync_mode == "folder"
        assert config.gdrive_local_path == str(drive_dir)
        assert config.gdrive_retention_count == 3
        assert gdrive_folder.is_gdrive_configured(config) is True

        # Create a verified local backup point and sync it through the route.
        local_dir = tmp_path / "local"
        local_dir.mkdir()
        filename = "manual-gdrive-test.ltbak"
        local_file = local_dir / filename
        write_verified_backup(b"dump-bytes", local_file, secret=settings.secret_key, metadata={"format": "custom"})
        point = BackupPoint(
            branch_id=branch.id,
            state="VERIFIED",
            storage_target=str(local_dir),
            filename=filename,
            sha256=hashlib.sha256(b"dump-bytes").hexdigest(),
            verified_at=datetime.now(timezone.utc),
            sync_state="LOCAL_ONLY",
        )
        db.add(point)
        db.commit()

        from app.api.routes import backup as backup_routes
        result = backup_routes.sync_backup(str(point.id), user=user, db=db)
        assert result["sync_state"] == "SYNCED"
        copied = Path(result["remote_path"])
        assert copied.is_file()
        assert copied.stat().st_size == local_file.stat().st_size
        db.refresh(point)
        assert point.sync_state == "SYNCED"
        db.refresh(config)
        assert config.last_upload_success_at is not None
    finally:
        db.close()
        trans.rollback()
        conn.close()
        engine.dispose()
