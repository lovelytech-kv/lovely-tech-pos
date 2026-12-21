"""Chunk 19 — per-machine autostart and GitHub release update checker."""
from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select, text
from sqlalchemy.orm import sessionmaker

from app.api.deps import issue_session
from app.core.config import settings
from app.main import app
from app.models.auth import UserSession
from app.models.master import Branch, Role, User
from app.models.security import AuditLog
from app.security.passwords import hash_password
from app.services import machine_prefs, update_checker


# --------------------------------------------------------------------------- update checker


@pytest.fixture(autouse=True)
def _clean_update_cache():
    update_checker.reset_cache()
    yield
    update_checker.reset_cache()


@pytest.mark.parametrize(
    "value,expected",
    [
        ("0.6.0", (0, 6, 0, 1)),
        ("v0.6.1", (0, 6, 1, 1)),
        ("1.0.0", (1, 0, 0, 1)),
        ("0.7.0-rc.1", (0, 7, 0, 0)),
        ("2.1.3+build.9", (2, 1, 3, 1)),
        ("1.2", (1, 2, 0, 1)),
    ],
)
def test_parse_version(value, expected):
    assert update_checker.parse_version(value) == expected


def test_semver_ordering_and_prerelease():
    assert update_checker.is_newer_version("0.6.1", "0.6.0")
    assert update_checker.is_newer_version("0.7.0", "0.6.9")
    assert update_checker.is_newer_version("1.0.0", "0.9.9")
    assert update_checker.is_newer_version("0.7.0", "0.7.0-rc.1")
    assert not update_checker.is_newer_version("0.6.0", "0.6.0")
    assert not update_checker.is_newer_version("0.6.0", "0.6.1")
    with pytest.raises(update_checker.VersionParseError):
        update_checker.parse_version("latest")


def _payload(tag="v0.6.1", body="Fixes and improvements"):
    return {
        "tag_name": tag,
        "html_url": f"https://github.com/lovelytech-kv/lovely-tech-pos/releases/tag/{tag}",
        "body": body,
        "published_at": "2026-12-01T10:00:00Z",
    }


def test_check_parses_github_release(monkeypatch):
    monkeypatch.setattr(settings, "update_check_enabled", True)
    monkeypatch.setattr(settings, "app_version", "0.6.0")
    monkeypatch.setattr(update_checker, "_github_get", lambda url, timeout=8.0: (200, _payload(), {}))
    result = update_checker.check_for_updates(force=True)
    assert result.update_available is True
    assert result.latest_version == "v0.6.1"
    assert result.current_version == "0.6.0"
    assert result.release_url.endswith("v0.6.1")
    assert result.release_notes_excerpt == "Fixes and improvements"
    assert result.error is None


def test_cache_is_used_until_ttl(monkeypatch):
    monkeypatch.setattr(settings, "update_check_enabled", True)
    monkeypatch.setattr(settings, "app_version", "0.6.0")
    calls = []

    def fake(url, timeout=8.0):
        calls.append(1)
        return 200, _payload("v0.6.1"), {}

    monkeypatch.setattr(update_checker, "_github_get", fake)
    first = update_checker.check_for_updates(force=False)
    second = update_checker.check_for_updates(force=False)
    assert first.update_available and second.from_cache
    assert len(calls) == 1, "second automatic check must come from cache"

    forced = update_checker.check_for_updates(force=True)
    assert forced.from_cache is False
    assert len(calls) == 2, "force must bypass the cache"


def test_network_failure_returns_cached_answer(monkeypatch):
    monkeypatch.setattr(settings, "update_check_enabled", True)
    monkeypatch.setattr(settings, "app_version", "0.6.0")
    monkeypatch.setattr(update_checker, "_github_get", lambda url, timeout=8.0: (200, _payload(), {}))
    update_checker.check_for_updates(force=True)

    monkeypatch.setattr(
        update_checker, "_github_get",
        lambda url, timeout=8.0: (0, {"_network_error": "offline"}, {}),
    )
    result = update_checker.check_for_updates(force=True)
    assert result.update_available is True, "cached latest release is still shown"
    assert result.from_cache is True
    assert "Cannot reach GitHub" in result.error


def test_no_releases_is_friendly(monkeypatch):
    monkeypatch.setattr(settings, "update_check_enabled", True)
    monkeypatch.setattr(update_checker, "_github_get", lambda url, timeout=8.0: (404, {}, {}))
    result = update_checker.check_for_updates(force=True)
    assert result.update_available is False
    assert "No published releases" in result.error
    assert result.checked_at, "a 404 is still a check attempt and must stamp checked_at"


def test_force_check_404_refreshes_cached_checked_at(monkeypatch):
    monkeypatch.setattr(settings, "update_check_enabled", True)
    monkeypatch.setattr(settings, "app_version", "0.6.0")
    monkeypatch.setattr(update_checker, "_github_get", lambda url, timeout=8.0: (200, _payload(), {}))
    first = update_checker.check_for_updates(force=True)
    assert first.checked_at

    stale = "2020-01-01T00:00:00+00:00"
    with update_checker._cache_lock:
        update_checker._cache_result.checked_at = stale

    monkeypatch.setattr(update_checker, "_github_get", lambda url, timeout=8.0: (404, {}, {}))
    result = update_checker.check_for_updates(force=True)
    assert result.update_available is True, "the last known release is preserved"
    assert result.from_cache is True
    assert result.error is not None
    assert result.checked_at not in (None, stale), "manual check must stamp a fresh time"
    assert update_checker.get_status()["checked_at"] == result.checked_at


def test_rate_limit_is_reported(monkeypatch):
    monkeypatch.setattr(settings, "update_check_enabled", True)
    monkeypatch.setattr(
        update_checker, "_github_get",
        lambda url, timeout=8.0: (403, {}, {"x-ratelimit-remaining": "0", "x-ratelimit-reset": "123"}),
    )
    result = update_checker.check_for_updates(force=True)
    assert result.rate_limited is True
    assert "rate limit" in result.error


def test_update_disabled(monkeypatch):
    monkeypatch.setattr(settings, "update_check_enabled", False)
    result = update_checker.check_for_updates(force=True)
    assert result.update_available is False
    assert "disabled" in result.error


# --------------------------------------------------------------------------- autostart units


@pytest.fixture()
def temp_prefs(tmp_path, monkeypatch):
    path = tmp_path / "machine_prefs.json"
    monkeypatch.setattr(settings, "machine_prefs_file", str(path))
    monkeypatch.setattr(settings, "autostart_client_exe", r"C:\Apps\Lovely Tech POS.exe")
    return path


def test_prefs_roundtrip_and_atomic_default(temp_prefs):
    assert machine_prefs.read_prefs()["autostart_enabled"] is False
    machine_prefs._write_prefs_atomic({"autostart_enabled": True, "updated_at": "now"})
    saved = json.loads(temp_prefs.read_text(encoding="utf-8"))
    assert saved["autostart_enabled"] is True
    assert machine_prefs.read_prefs()["autostart_enabled"] is True


def test_corrupt_prefs_fall_back_to_disabled(temp_prefs):
    temp_prefs.write_text("{not json", encoding="utf-8")
    assert machine_prefs.read_prefs()["autostart_enabled"] is False


def test_set_autostart_uses_hkcu_run_without_elevated_schtasks(temp_prefs, monkeypatch):
    """Chunk 16h — per-user HKCU Run is used for standard Windows users (no Access Denied)."""
    created: list[str] = []
    task_deletes: list[str] = []
    registry: dict[str, str] = {
        settings.autostart_client_value_name: "old-client",
        settings.autostart_backend_value_name: "old-backend",
    }

    monkeypatch.setattr(machine_prefs, "read_scheduled_task", lambda: (False, None))
    monkeypatch.setattr(machine_prefs, "_create_scheduled_task", lambda cmd: created.append(cmd))
    monkeypatch.setattr(machine_prefs, "_delete_scheduled_task", lambda: task_deletes.append("deleted"))
    monkeypatch.setattr(
        machine_prefs,
        "read_registry_value",
        lambda name: (name in registry, registry.get(name)),
    )
    monkeypatch.setattr(machine_prefs, "_set_registry_value", lambda name, cmd: registry.__setitem__(name, cmd))
    monkeypatch.setattr(machine_prefs, "_delete_registry_value", lambda name: registry.pop(name, None))

    # Tauri-managed enable: persists preference and removes duplicate legacy entries without schtasks create.
    status = machine_prefs.set_autostart(True, "SERVER", client_autostart_handled=True)
    assert status["enabled"] is True
    assert status["backend_autostart_method"] == "hkcu_run"
    assert created == [], "must never invoke elevated schtasks /Create /RL HIGHEST"
    assert settings.autostart_client_value_name not in registry
    assert settings.autostart_backend_value_name not in registry
    assert machine_prefs.read_prefs()["autostart_enabled"] is True
    assert machine_prefs.read_prefs()["client_autostart_handled"] is True

    # Disable is idempotent and performs best-effort legacy task cleanup.
    off = machine_prefs.set_autostart(False, "SERVER", client_autostart_handled=True)
    assert off["enabled"] is False
    assert task_deletes == ["deleted"]
    assert machine_prefs.read_prefs()["autostart_enabled"] is False

    # Re-enable without Tauri writes per-user HKCU Run pointing to POS desktop EXE.
    re_on = machine_prefs.set_autostart(True, "SERVER", client_autostart_handled=False)
    assert re_on["enabled"] is True
    assert re_on["registry_client_present"] is True
    assert registry[settings.autostart_client_value_name] == '"C:\\Apps\\Lovely Tech POS.exe"'
    assert settings.autostart_backend_value_name not in registry
    assert created == []

    # Disable removes only the entry created by this app.
    machine_prefs.set_autostart(False, "SERVER", client_autostart_handled=False)
    assert settings.autostart_client_value_name not in registry


def test_disable_autostart_ignores_legacy_task_access_denied(temp_prefs, monkeypatch):
    """If an old elevated task denies deletion for a standard user, toggle OFF still succeeds."""
    registry: dict[str, str] = {settings.autostart_client_value_name: '"C:\\Apps\\Lovely Tech POS.exe"'}

    monkeypatch.setattr(
        machine_prefs,
        "read_scheduled_task",
        lambda: (_ for _ in ()).throw(machine_prefs.AutostartError("ERROR: Access is denied.")),
    )
    monkeypatch.setattr(
        machine_prefs,
        "_delete_scheduled_task",
        lambda: (_ for _ in ()).throw(machine_prefs.AutostartError("ERROR: Access is denied.")),
    )
    monkeypatch.setattr(machine_prefs, "read_registry_value", lambda name: (name in registry, registry.get(name)))
    monkeypatch.setattr(machine_prefs, "_delete_registry_value", lambda name: registry.pop(name, None))

    status = machine_prefs.set_autostart(False, "SERVER", client_autostart_handled=False)
    assert status["supported"] is True
    assert status["enabled"] is False
    assert settings.autostart_client_value_name not in registry


def test_set_autostart_client_does_not_create_a_server_task(temp_prefs, monkeypatch):
    created: list[str] = []
    monkeypatch.setattr(machine_prefs, "read_scheduled_task", lambda: (False, None))
    monkeypatch.setattr(machine_prefs, "_create_scheduled_task", lambda cmd: created.append(cmd))
    monkeypatch.setattr(machine_prefs, "_delete_scheduled_task", lambda: None)
    monkeypatch.setattr(machine_prefs, "read_registry_value", lambda name: (False, None))
    monkeypatch.setattr(machine_prefs, "_delete_registry_value", lambda name: None)

    status = machine_prefs.set_autostart(True, "CLIENT", client_autostart_handled=True)
    assert status["enabled"] is True
    assert status["scheduled_task_present"] is False
    assert created == [], "a CLIENT laptop must not start a second backend on the LAN"


def test_set_autostart_rolls_back_registry_on_prefs_failure(temp_prefs, monkeypatch):
    registry = {settings.autostart_client_value_name: "old-client"}
    monkeypatch.setattr(machine_prefs, "read_scheduled_task", lambda: (False, None))
    monkeypatch.setattr(machine_prefs, "read_registry_value", lambda name: (name in registry, registry.get(name)))
    monkeypatch.setattr(machine_prefs, "_set_registry_value", lambda name, cmd: registry.__setitem__(name, cmd))
    monkeypatch.setattr(machine_prefs, "_delete_registry_value", lambda name: registry.pop(name, None))
    monkeypatch.setattr(machine_prefs, "_write_prefs_atomic", lambda prefs: (_ for _ in ()).throw(OSError("disk full")))

    with pytest.raises(OSError):
        machine_prefs.set_autostart(True, "SERVER", client_autostart_handled=False)

    assert registry[settings.autostart_client_value_name] == "old-client"


def test_set_autostart_browser_fallback_writes_client_run_value(temp_prefs, monkeypatch):
    registry: dict[str, str] = {}
    monkeypatch.setattr(machine_prefs, "read_scheduled_task", lambda: (False, None))
    monkeypatch.setattr(machine_prefs, "_create_scheduled_task", lambda cmd: None)
    monkeypatch.setattr(machine_prefs, "_delete_scheduled_task", lambda: None)
    monkeypatch.setattr(machine_prefs, "read_registry_value", lambda name: (name in registry, registry.get(name)))
    monkeypatch.setattr(machine_prefs, "_set_registry_value", lambda name, cmd: registry.__setitem__(name, cmd))
    monkeypatch.setattr(machine_prefs, "_delete_registry_value", lambda name: registry.pop(name, None))
    monkeypatch.setattr(machine_prefs, "resolve_client_command", lambda: '"C:\\Apps\\Lovely Tech POS.exe"')

    machine_prefs.set_autostart(True, "CLIENT", client_autostart_handled=False)
    assert registry[settings.autostart_client_value_name] == '"C:\\Apps\\Lovely Tech POS.exe"'
    assert machine_prefs.read_prefs()["client_autostart_handled"] is False


def test_set_registry_value_uses_open_key(monkeypatch):
    calls: list[tuple] = []

    class FakeKey:
        def __enter__(self):
            return "open-key"

        def __exit__(self, *args):
            return False

    class FakeWinreg:
        HKEY_CURRENT_USER = object()
        KEY_SET_VALUE = 2
        REG_SZ = 1

        @staticmethod
        def CreateKeyEx(root, path, reserved, access):
            return FakeKey()

        @staticmethod
        def SetValueEx(key, name, reserved, value_type, value):
            calls.append((key, name, reserved, value_type, value))

    monkeypatch.setattr(machine_prefs, "_winreg", lambda: FakeWinreg)
    machine_prefs._set_registry_value("LovelyTechPOS", '"C:\\Apps\\app.exe"')
    assert calls == [("open-key", "LovelyTechPOS", 0, FakeWinreg.REG_SZ, '"C:\\Apps\\app.exe"')]


def test_task_user_uses_system_for_system_account(monkeypatch):
    monkeypatch.setattr(settings, "autostart_task_user", "")
    monkeypatch.setenv("USERNAME", "SYSTEM")
    assert machine_prefs._task_user() == "SYSTEM"
    monkeypatch.setenv("USERNAME", "shopowner")
    assert machine_prefs._task_user() == "shopowner"
    monkeypatch.setattr(settings, "autostart_task_user", "LovelyShop")
    assert machine_prefs._task_user() == "LovelyShop"


def test_resolve_backend_command_for_source_install(monkeypatch):
    monkeypatch.setattr(settings, "autostart_backend_cmd", "")
    command = machine_prefs.resolve_backend_command()
    assert "uvicorn app.main:app" in command
    assert f"--port {settings.api_port}" in command


def test_create_scheduled_task_uses_onlogon_highest(monkeypatch):
    calls: list[list[str]] = []

    class Completed:
        returncode = 0
        stdout = "SUCCESS: The scheduled task was successfully created."
        stderr = ""

    monkeypatch.setattr(machine_prefs, "_schtasks", lambda args: calls.append(args) or Completed())
    monkeypatch.setattr(settings, "autostart_task_user", "shopowner")

    machine_prefs._create_scheduled_task('"C:\\Apps\\backend.exe"')

    args = calls[0]
    assert args[args.index("/TN") + 1] == settings.autostart_task_name
    assert args[args.index("/TR") + 1] == '"C:\\Apps\\backend.exe"'
    assert args[args.index("/SC") + 1] == "ONLOGON"
    assert args[args.index("/RU") + 1] == "shopowner"
    assert args[args.index("/RL") + 1] == "HIGHEST"
    assert "/F" in args


def test_read_scheduled_task_parses_task_to_run(monkeypatch):
    class Completed:
        returncode = 0
        stdout = "TaskName:     \\LovelyTechPOS-Backend\nTask To Run:  C:\\Apps\\backend.exe\n"
        stderr = ""

    monkeypatch.setattr(machine_prefs, "_schtasks", lambda args: Completed())
    present, command = machine_prefs.read_scheduled_task()
    assert present is True
    assert command == r"C:\Apps\backend.exe"


# --------------------------------------------------------------------------- API auth / audit


def _db_available() -> bool:
    try:
        with create_engine(settings.database_url).connect() as conn:
            conn.execute(text("SELECT 1"))
        return True
    except Exception:
        return False


def _create_user(db, branch_id, role_code, password):
    role = db.scalar(select(Role).where(Role.code == role_code))
    if role is None:
        role = Role(code=role_code, name=role_code.title(), is_system=True)
        db.add(role)
        db.flush()
    user = User(
        username=f"{role_code.lower()}_{uuid.uuid4().hex[:8]}",
        password_hash=hash_password(password),
        display_name=role_code,
        role_id=role.id,
        branch_id=branch_id,
        is_active=True,
    )
    db.add(user)
    db.commit()
    return user


@pytest.mark.skipif(not _db_available(), reason="PostgreSQL is not reachable")
def test_autostart_and_update_endpoints_auth_reauth_and_audit(monkeypatch, tmp_path):
    engine = create_engine(settings.database_url)
    factory = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    db = factory()
    suffix = uuid.uuid4().hex[:8]
    branch = Branch(code=f"C19{suffix}", name=f"Chunk19 {suffix}", is_active=True)
    db.add(branch)
    db.commit()
    admin = _create_user(db, branch.id, "ADMIN", "AdminPass123!")
    cashier = _create_user(db, branch.id, "CASHIER", "CashierPass123!")
    admin_headers = {"Authorization": f"Bearer {issue_session(db, admin)[0]}"}
    cashier_headers = {"Authorization": f"Bearer {issue_session(db, cashier)[0]}"}
    db.commit()
    monkeypatch.setattr(settings, "critical_reauth_required", True)
    monkeypatch.setattr(settings, "machine_prefs_file", str(tmp_path / "prefs.json"))

    fake_status = {
        "enabled": True, "supported": True, "platform": "windows",
        "machine_role": "SERVER", "registry_client_present": True,
        "registry_backend_present": True, "client_command": "x",
        "backend_command": "y", "stored_enabled": True, "updated_at": "now", "error": None,
    }
    monkeypatch.setattr(machine_prefs, "get_autostart_status", lambda role: dict(fake_status))
    monkeypatch.setattr(machine_prefs, "set_autostart", lambda enabled, role, client_autostart_handled=False: {**fake_status, "enabled": enabled})

    fake_update = {
        "current_version": "0.6.0", "latest_version": "v0.6.1", "update_available": True,
        "release_url": "https://example.test/release", "release_notes_excerpt": "notes",
        "checked_at": datetime.now(timezone.utc).isoformat(), "error": None,
        "from_cache": False, "rate_limited": False, "published_at": None, "extra": {},
    }
    monkeypatch.setattr(update_checker, "get_status", lambda: dict(fake_update))
    monkeypatch.setattr(update_checker, "get_cached_status", lambda: None)
    monkeypatch.setattr(update_checker, "force_check", lambda: dict(fake_update))

    client = TestClient(app)
    try:
        assert client.get("/api/v1/system/autostart").status_code == 401
        assert client.get("/api/v1/system/autostart", headers=cashier_headers).status_code == 200
        assert client.post("/api/v1/system/autostart", json={"enabled": True},
                           headers=cashier_headers).status_code == 403
        assert client.post("/api/v1/system/autostart", json={"enabled": True},
                           headers=admin_headers).status_code == 401
        assert client.post("/api/v1/system/autostart",
                           json={"enabled": True, "admin_password": "wrong"},
                           headers=admin_headers).status_code == 401
        ok = client.post("/api/v1/system/autostart",
                         json={"enabled": True, "admin_password": "AdminPass123!"},
                         headers=admin_headers)
        assert ok.status_code == 200 and ok.json()["enabled"] is True

        assert client.get("/api/v1/system/update-status").status_code == 401
        assert client.get("/api/v1/system/update-status", headers=cashier_headers).status_code == 200
        assert client.post("/api/v1/system/update-check", json={},
                           headers=cashier_headers).status_code == 403
        assert client.post("/api/v1/system/update-check",
                           json={"admin_password": "AdminPass123!"},
                           headers=admin_headers).status_code == 200

        db.expire_all()
        actions = set(db.scalars(
            select(AuditLog.action_type).where(
                AuditLog.actor_user_id == admin.id,
                AuditLog.action_type.in_(["AUTOSTART_ENABLED", "UPDATE_CHECK_MANUAL"]),
            )
        ).all())
        assert {"AUTOSTART_ENABLED", "UPDATE_CHECK_MANUAL"} <= actions
    finally:
        # HTTP requests commit through their own sessions. audit_log is
        # append-only (trigger), so its rows cannot be deleted; as in the
        # existing suites the branch/users stay and only sessions are removed.
        db.rollback()
        db.execute(UserSession.__table__.delete().where(
            UserSession.user_id.in_([admin.id, cashier.id])
        ))
        db.commit()
        db.close()
        engine.dispose()
