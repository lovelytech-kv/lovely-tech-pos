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
