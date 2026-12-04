"""Environment-file loading tests for the Chunk 19 machine/update settings.

These construct ``Settings`` from a temporary ``.env`` file instead of
monkeypatching the singleton. That is deliberate: the original bug was that
operators documented ``LTPOS_``-prefixed names while the fields silently read
un-prefixed names, and monkeypatching the singleton would never have caught it.
Both names must keep working.
"""
from __future__ import annotations

import pytest

from app.core.config import Settings

# A harmless URL: these tests never open a database connection.
_BASE_ENV = "DATABASE_URL=postgresql+psycopg://user:pass@localhost:5432/lovely_tech_test\n"


def _env_file(tmp_path, *lines: str):
    path = tmp_path / ".env"
    path.write_text(_BASE_ENV + "\n".join(lines) + "\n", encoding="utf-8")
    return path


@pytest.mark.parametrize("name", ["AUTOSTART_CLIENT_EXE", "LTPOS_AUTOSTART_CLIENT_EXE"])
def test_autostart_client_exe_accepts_both_names(tmp_path, name):
    path = _env_file(tmp_path, rf"{name}=C:\test\fake.exe")
    settings = Settings(_env_file=str(path))
    assert settings.autostart_client_exe == r"C:\test\fake.exe"


@pytest.mark.parametrize("name", ["MACHINE_PREFS_FILE", "LTPOS_MACHINE_PREFS_FILE"])
def test_machine_prefs_file_accepts_both_names(tmp_path, name):
    path = _env_file(tmp_path, rf"{name}=C:\test\machine_prefs.json")
    settings = Settings(_env_file=str(path))
    assert settings.machine_prefs_file == r"C:\test\machine_prefs.json"


@pytest.mark.parametrize("name", ["UPDATE_CHECK_ENABLED", "LTPOS_UPDATE_CHECK_ENABLED"])
def test_update_check_enabled_accepts_both_names(tmp_path, name):
    path = _env_file(tmp_path, f"{name}=false")
    settings = Settings(_env_file=str(path))
    assert settings.update_check_enabled is False


def test_process_env_overrides_env_file(tmp_path, monkeypatch):
    path = _env_file(tmp_path, r"AUTOSTART_CLIENT_EXE=C:\from\file.exe")
    monkeypatch.setenv("LTPOS_AUTOSTART_CLIENT_EXE", r"C:\from\process.exe")
    settings = Settings(_env_file=str(path))
    assert settings.autostart_client_exe == r"C:\from\process.exe"


def test_empty_env_value_keeps_empty_string(tmp_path):
    path = _env_file(tmp_path, "AUTOSTART_CLIENT_EXE=")
    settings = Settings(_env_file=str(path))
    assert settings.autostart_client_exe == ""
