"""Chunk 42 — PostgreSQL tools must resolve from the bundled install first."""
from __future__ import annotations

from pathlib import Path

from app.core import pg_tools


def test_bundled_pgsql_bin_wins_over_system_path(monkeypatch, tmp_path):
    bundled = tmp_path / "pgsql" / "bin"
    bundled.mkdir(parents=True)
    (bundled / "pg_dump.exe").write_text("", encoding="utf-8")
    monkeypatch.delenv("LTPOS_PG_BIN", raising=False)
    monkeypatch.setattr(pg_tools, "BUNDLED_PG_BIN", bundled)
    monkeypatch.setattr(pg_tools.shutil, "which", lambda name: rf"C:\Windows\system32\{name}.exe")

    resolved = pg_tools.find_pg_tool("pg_dump")

    assert Path(resolved) == bundled / "pg_dump.exe"


def test_system_path_is_the_fallback(monkeypatch, tmp_path):
    missing = tmp_path / "not-installed"
    monkeypatch.delenv("LTPOS_PG_BIN", raising=False)
    monkeypatch.setattr(pg_tools, "BUNDLED_PG_BIN", missing)
    monkeypatch.setattr(pg_tools.shutil, "which", lambda name: rf"C:\tools\{name}.exe")

    assert pg_tools.find_pg_tool("psql") == r"C:\tools\psql.exe"


def test_ltpos_pg_bin_env_override_is_searched_first(monkeypatch, tmp_path):
    custom = tmp_path / "custom-bin"
    custom.mkdir()
    (custom / "psql.exe").write_text("", encoding="utf-8")
    monkeypatch.setenv("LTPOS_PG_BIN", str(custom))
    monkeypatch.setattr(pg_tools, "BUNDLED_PG_BIN", tmp_path / "missing")
    monkeypatch.setattr(pg_tools.shutil, "which", lambda name: None)

    assert Path(pg_tools.find_pg_tool("psql")) == custom / "psql.exe"
    assert str(custom) in {str(path) for path in pg_tools.bundled_pg_dirs()}


def test_bundled_pgsql_bin_is_auto_detected_from_frozen_exe_parent(monkeypatch, tmp_path):
    install = tmp_path / "Lovely Tech POS"
    exe = install / "backend" / "lovely-tech-backend.exe"
    bundled = install / "pgsql" / "bin"
    bundled.mkdir(parents=True)
    (bundled / "psql.exe").write_text("", encoding="utf-8")
    monkeypatch.delenv("LTPOS_PG_BIN", raising=False)
    monkeypatch.delenv("LTPOS_APP_DIR", raising=False)
    monkeypatch.setattr(pg_tools.sys, "executable", str(exe))
    monkeypatch.setattr(pg_tools, "BUNDLED_PG_BIN", tmp_path / "missing")
    monkeypatch.setattr(pg_tools, "SYSTEM_PG_ROOTS", (tmp_path / "no-system",))
    monkeypatch.setattr(pg_tools.shutil, "which", lambda name: r"C:\tools\psql.exe")

    assert Path(pg_tools.find_pg_tool("psql")) == bundled / "psql.exe"


def test_bundled_pgsql_bin_is_auto_detected_next_to_exe(monkeypatch, tmp_path):
    install = tmp_path / "install"
    exe = install / "lovely-tech-backend.exe"
    bundled = install / "pgsql" / "bin"
    bundled.mkdir(parents=True)
    (bundled / "pg_restore.exe").write_text("", encoding="utf-8")
    monkeypatch.delenv("LTPOS_PG_BIN", raising=False)
    monkeypatch.delenv("LTPOS_APP_DIR", raising=False)
    monkeypatch.setattr(pg_tools.sys, "executable", str(exe))
    monkeypatch.setattr(pg_tools, "BUNDLED_PG_BIN", tmp_path / "missing")
    monkeypatch.setattr(pg_tools, "SYSTEM_PG_ROOTS", (tmp_path / "no-system",))
    monkeypatch.setattr(pg_tools.shutil, "which", lambda name: None)

    assert Path(pg_tools.find_pg_tool("pg_restore")) == bundled / "pg_restore.exe"


def test_path_is_preferred_over_system_postgresql_and_system_is_last_fallback(monkeypatch, tmp_path):
    root = tmp_path / "PostgreSQL"
    system_bin = root / "16" / "bin"
    system_bin.mkdir(parents=True)
    (system_bin / "pg_dump.exe").write_text("", encoding="utf-8")
    path_bin = tmp_path / "path-bin"
    path_bin.mkdir()
    (path_bin / "pg_dump.exe").write_text("", encoding="utf-8")
    monkeypatch.delenv("LTPOS_PG_BIN", raising=False)
    monkeypatch.delenv("LTPOS_APP_DIR", raising=False)
    monkeypatch.setattr(pg_tools.sys, "executable", str(tmp_path / "python.exe"))
    monkeypatch.setattr(pg_tools, "BUNDLED_PG_BIN", tmp_path / "missing")
    monkeypatch.setattr(pg_tools, "SYSTEM_PG_ROOTS", (root,))
    monkeypatch.setattr(pg_tools.shutil, "which", lambda name: str(path_bin / f"{name}.exe"))

    assert Path(pg_tools.find_pg_tool("pg_dump")) == path_bin / "pg_dump.exe"

    monkeypatch.setattr(pg_tools.shutil, "which", lambda name: None)
    assert Path(pg_tools.find_pg_tool("pg_dump")) == system_bin / "pg_dump.exe"


def test_searched_pg_locations_lists_bundled_path_and_system_fallback(monkeypatch, tmp_path):
    root = tmp_path / "PostgreSQL"
    system_bin = root / "17" / "bin"
    system_bin.mkdir(parents=True)
    bundled = tmp_path / "custom-bundled"
    monkeypatch.setenv("LTPOS_PG_BIN", str(bundled))
    monkeypatch.setattr(pg_tools, "SYSTEM_PG_ROOTS", (root,))

    locations = pg_tools.searched_pg_locations()

    assert str(bundled) in locations
    assert "PATH" in locations
    assert str(system_bin) in locations
