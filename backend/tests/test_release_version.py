"""Chunk 12 release version assertions for v1.1.0."""
from __future__ import annotations

import json
import tomllib
from pathlib import Path

from fastapi.testclient import TestClient

from app.core.config import settings
from app.main import app

ROOT = Path(__file__).resolve().parents[2]
EXPECTED_VERSION = "1.1.0"


def test_release_version_files_are_1_1_0():
    pyproject = tomllib.loads((ROOT / "backend" / "pyproject.toml").read_text(encoding="utf-8"))
    frontend_pkg = json.loads((ROOT / "frontend" / "package.json").read_text(encoding="utf-8"))
    tauri_conf = json.loads(
        (ROOT / "desktop" / "tauri" / "tauri.conf.json").read_text(encoding="utf-8")
    )
    cargo = tomllib.loads((ROOT / "desktop" / "tauri" / "Cargo.toml").read_text(encoding="utf-8"))
    desktop_pkg = json.loads(
        (ROOT / "desktop" / "tauri" / "package.json").read_text(encoding="utf-8")
    )

    assert pyproject["project"]["version"] == EXPECTED_VERSION
    assert frontend_pkg["version"] == EXPECTED_VERSION
    assert tauri_conf["version"] == EXPECTED_VERSION
    assert cargo["package"]["version"] == EXPECTED_VERSION
    assert desktop_pkg["version"] == EXPECTED_VERSION


def test_backend_settings_report_release_version():
    assert settings.app_version == EXPECTED_VERSION


def test_health_endpoint_reports_release_version():
    response = TestClient(app).get("/health")
    assert response.status_code == 200
    body = response.json()
    assert body["version"] == EXPECTED_VERSION


def test_discovery_info_reports_release_version():
    response = TestClient(app).get("/discovery/info")
    assert response.status_code == 200
    assert response.json()["app_version"] == EXPECTED_VERSION


def test_health_and_discovery_ignore_stale_env_app_version(monkeypatch):
    monkeypatch.setattr(settings, "app_version", "1.0.0")
    client = TestClient(app)

    health = client.get("/health")
    assert health.status_code == 200
    assert health.json()["version"] == EXPECTED_VERSION

    discovery = client.get("/discovery/info")
    assert discovery.status_code == 200
    assert discovery.json()["app_version"] == EXPECTED_VERSION
