"""Chunk 32 — default deployment .env generation (no database access)."""

from __future__ import annotations

import json

from app.core import env_bootstrap


def _isolate(monkeypatch, tmp_path):
    monkeypatch.setenv("LTPOS_INSTALL_DIR", str(tmp_path))
    monkeypatch.delenv("LTPOS_ENV_FILE", raising=False)
    monkeypatch.delenv("LTPOS_DB_PASSWORD", raising=False)
    monkeypatch.delenv("LTPOS_SERVER_MODE", raising=False)
    monkeypatch.delenv("LTPOS_EMBEDDED_BACKEND", raising=False)


def test_ensure_default_env_uses_installer_credentials(monkeypatch, tmp_path):
    _isolate(monkeypatch, tmp_path)
    (tmp_path / "db_credentials.json").write_text(
        json.dumps({"password": "abc123def456"}), encoding="utf-8"
    )

    path = env_bootstrap.ensure_default_env()

    assert path == tmp_path / ".env"
    text = path.read_text(encoding="utf-8")
    assert "DATABASE_URL=postgresql+psycopg://lovely_pos:abc123def456@127.0.0.1:5432/lovely_tech_pos" in text
    assert "APP_ENV=production" in text
    assert "LTPOS_SERVER_MODE=1" in text
    assert "SECRET_KEY=" in text
    assert "POS_EMERGENCY_KEY=" in text


def test_ensure_default_env_is_idempotent(monkeypatch, tmp_path):
    _isolate(monkeypatch, tmp_path)
    target = tmp_path / ".env"
    target.write_text("DATABASE_URL=keep-me\n", encoding="utf-8")

    path = env_bootstrap.ensure_default_env()

    assert path == target
    assert target.read_text(encoding="utf-8") == "DATABASE_URL=keep-me\n"


def test_server_provisioning_requires_marker_or_flag_for_source_runs(monkeypatch, tmp_path):
    _isolate(monkeypatch, tmp_path)
    assert env_bootstrap.server_provisioning_enabled() is False

    (tmp_path / "server-mode").write_text("1", encoding="utf-8")
    assert env_bootstrap.server_provisioning_enabled() is True


def test_explicit_server_mode_false_disables_provisioning(monkeypatch, tmp_path):
    _isolate(monkeypatch, tmp_path)
    (tmp_path / "server-mode").write_text("1", encoding="utf-8")
    monkeypatch.setenv("LTPOS_SERVER_MODE", "0")

    assert env_bootstrap.server_provisioning_enabled() is False


def test_ensure_default_env_upgrades_only_app_version(monkeypatch, tmp_path):
    _isolate(monkeypatch, tmp_path)
    target = tmp_path / ".env"
    original = (
        "# existing install\n"
        "DATABASE_URL=postgresql+psycopg://lovely_pos:secret@127.0.0.1:5432/lovely_tech_pos\n"
        "SECRET_KEY=keep-this-secret-value\n"
        "POS_EMERGENCY_KEY=keep-this-emergency-key\n"
        "APP_VERSION=1.0.0\n"
        "BRANCH_CODE=MAIN\n"
    )
    target.write_text(original, encoding="utf-8")

    path = env_bootstrap.ensure_default_env()

    assert path == target
    updated = target.read_text(encoding="utf-8")
    assert f"APP_VERSION={env_bootstrap.RELEASE_APP_VERSION}" in updated
    assert "APP_VERSION=1.0.0" not in updated
    assert "DATABASE_URL=postgresql+psycopg://lovely_pos:secret@127.0.0.1:5432/lovely_tech_pos" in updated
    assert "SECRET_KEY=keep-this-secret-value" in updated
    assert "POS_EMERGENCY_KEY=keep-this-emergency-key" in updated
    assert "BRANCH_CODE=MAIN" in updated
