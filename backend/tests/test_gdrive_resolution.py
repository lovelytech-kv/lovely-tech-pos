"""Chunk 24a: rclone discovery for development and packaged installs."""
from __future__ import annotations

import sys
from pathlib import Path

import pytest

from app.backup import gdrive
from app.core.config import settings


@pytest.fixture(autouse=True)
def _clear_explicit(monkeypatch):
    monkeypatch.delenv("RCLONE_BIN", raising=False)
    monkeypatch.delenv("LTPOS_INSTALL_DIR", raising=False)
    monkeypatch.setattr(settings, "rclone_bin", "", raising=False)


def test_explicit_environment_path_wins(tmp_path: Path, monkeypatch):
    fake = tmp_path / "rclone.exe"
    fake.write_bytes(b"stub")
    monkeypatch.setenv("RCLONE_BIN", str(fake))
    assert gdrive._find_rclone_binary() == str(fake)
    assert gdrive.resolve_rclone_binary() == str(fake)


def test_bundled_next_to_frozen_exe(tmp_path: Path, monkeypatch):
    exe = tmp_path / "lovely-tech-backend.exe"
    exe.write_bytes(b"stub")
    bundled = tmp_path / "rclone.exe"
    bundled.write_bytes(b"stub")
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setattr(sys, "executable", str(exe), raising=False)
    monkeypatch.setattr(gdrive.shutil, "which", lambda _name: None)
    assert gdrive._find_rclone_binary() == str(bundled)


def test_install_dir_fallback_in_packaged_mode(tmp_path: Path, monkeypatch):
    exe_dir = tmp_path / "app"
    exe_dir.mkdir()
    install_dir = tmp_path / "programdata"
    install_dir.mkdir()
    bundled = install_dir / "rclone.exe"
    bundled.write_bytes(b"stub")
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setattr(sys, "executable", str(exe_dir / "lovely-tech-backend.exe"), raising=False)
    monkeypatch.setenv("LTPOS_INSTALL_DIR", str(install_dir))
    monkeypatch.setattr(gdrive.shutil, "which", lambda _name: None)
    assert gdrive._find_rclone_binary() == str(bundled)


def test_path_fallback_in_development(monkeypatch):
    monkeypatch.setattr(gdrive.shutil, "which", lambda name: r"C:\tools\rclone.exe")
    assert gdrive._find_rclone_binary() == r"C:\tools\rclone.exe"
    assert gdrive.resolve_rclone_binary("rclone") == r"C:\tools\rclone.exe"


def test_invalid_explicit_override_is_not_silently_replaced(tmp_path: Path, monkeypatch):
    monkeypatch.setattr(
        gdrive.shutil, "which", lambda name: r"C:\tools\rclone.exe" if name == "rclone" else None
    )
    missing = tmp_path / "missing" / "rclone.exe"
    assert gdrive.resolve_rclone_binary(str(missing)) is None
    assert gdrive.rclone_installed(str(missing)) is False
