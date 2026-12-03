"""Chunk 19 — per-machine preferences and Windows autostart.

Autostart is a property of one physical laptop, never of the shop database:
a CLIENT laptop may start on login while the SERVER does not, and vice versa.
The preference therefore lives in ``C:\\ProgramData\\LovelyTechPOS\\machine_prefs.json``
(override with ``LTPOS_MACHINE_PREFS_FILE`` for tests/deployments).

Windows autostart uses HKCU\\...\\Run. No third-party dependency is required:
``winreg`` is part of the Python standard library. Writes are transactional in
the sense that the previous registry values are restored if the preference file
cannot be persisted (and vice versa).
"""
from __future__ import annotations

import json
import logging
import os
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from app.core.config import settings

log = logging.getLogger("app.machine_prefs")

DEFAULT_PREFS: dict[str, Any] = {
    "autostart_enabled": False,
    "client_command": None,
    "backend_command": None,
    "updated_at": None,
}


class AutostartError(RuntimeError):
    """A user-actionable autostart failure (missing EXE, denied registry, ...)."""


def prefs_path() -> Path:
    return Path(settings.machine_prefs_file).expanduser()


def read_prefs() -> dict[str, Any]:
    path = prefs_path()
    try:
        raw = path.read_text(encoding="utf-8")
        parsed = json.loads(raw)
        if not isinstance(parsed, dict):
            raise ValueError("preference root is not an object")
        result = dict(DEFAULT_PREFS)
        result.update(parsed)
        result["autostart_enabled"] = bool(result.get("autostart_enabled"))
        return result
    except FileNotFoundError:
        return dict(DEFAULT_PREFS)
    except Exception as exc:  # corrupt JSON / unreadable file must not crash the API
        log.warning(
            json.dumps({
                "event": "machine_prefs_read_failed",
                "path": str(path),
                "error_type": type(exc).__name__,
            })
        )
        return dict(DEFAULT_PREFS)


def _write_prefs_atomic(prefs: dict[str, Any]) -> None:
    """Write via a sibling temp file + os.replace (atomic on NTFS)."""
    path = prefs_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f"{path.name}.{os.getpid()}.tmp")
    payload = json.dumps(prefs, indent=2, sort_keys=True) + "\n"
    try:
        with open(tmp, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(payload)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp, path)
    finally:
        try:
            if tmp.exists():
                tmp.unlink()
        except OSError:
            pass


# --------------------------------------------------------------------------- registry


def _winreg():
    if os.name != "nt":
        raise AutostartError("Windows autostart is only available on Windows.")
    import winreg  # noqa: PLC0415 — stdlib, Windows-only

    return winreg


def _open_run_key(winreg, access: int):
    return winreg.CreateKeyEx(winreg.HKEY_CURRENT_USER, settings.autostart_registry_key, 0, access)


def read_registry_value(name: str) -> tuple[bool, str | None]:
    if os.name != "nt":
        return False, None
    winreg = _winreg()
    try:
        with _open_run_key(winreg, winreg.KEY_READ) as key:
            try:
                value, _kind = winreg.QueryValueEx(key, name)
            except FileNotFoundError:
                return False, None
            return True, str(value)
    except OSError as exc:
        raise AutostartError(f"Cannot read Windows startup settings: {exc}") from exc


def _set_registry_value(name: str, command: str) -> None:
    winreg = _winreg()
    try:
        with _open_run_key(winreg, winreg.KEY_SET_VALUE) as key:
            winreg.SetValueEx(key, name, 0, winreg.REG_SZ, command)
    except PermissionError as exc:
        raise AutostartError(
            "Windows denied access to the startup registry. Run the POS as the same "
            "Windows user who signs in, or ask your administrator."
        ) from exc
    except OSError as exc:
        raise AutostartError(f"Could not update Windows startup settings: {exc}") from exc


def _delete_registry_value(name: str) -> None:
    winreg = _winreg()
    try:
        with _open_run_key(winreg, winreg.KEY_SET_VALUE) as key:
            try:
                winreg.DeleteValue(key, name)
            except FileNotFoundError:
                pass
    except PermissionError as exc:
        raise AutostartError(
            "Windows denied access to the startup registry. Run the POS as the same "
            "Windows user who signs in, or ask your administrator."
        ) from exc
    except OSError as exc:
        raise AutostartError(f"Could not update Windows startup settings: {exc}") from exc


# --------------------------------------------------------------------------- commands


def _quote(path: str) -> str:
    return f'"{path}"'


def resolve_client_command() -> str:
    configured = (settings.autostart_client_exe or "").strip()
    candidates: list[Path] = []
    if configured:
        candidates.append(Path(configured))
    else:
        program_files = Path(os.environ.get("ProgramFiles", r"C:\Program Files"))
        program_files_x86 = Path(os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)"))
        local_app_data = Path(os.environ.get("LOCALAPPDATA", str(Path.home() / "AppData" / "Local")))
        repo_root = Path(__file__).resolve().parents[3]
        candidates.extend([
            program_files / "Lovely Tech POS" / "Lovely Tech POS.exe",
            program_files_x86 / "Lovely Tech POS" / "Lovely Tech POS.exe",
            local_app_data / "Programs" / "Lovely Tech POS" / "Lovely Tech POS.exe",
            repo_root / "desktop" / "tauri" / "target" / "release" / "lovely-tech-pos.exe",
        ])

    for candidate in candidates:
        if candidate.is_file():
            return _quote(str(candidate.resolve()))

    if configured:
        # An explicit deployment override is trusted even while the installer is
        # still being prepared; the registry entry becomes usable after install.
        return _quote(str(Path(configured).expanduser().absolute()))

    raise AutostartError(
        "The Lovely Tech POS app executable was not found. Install the desktop app "
        "first, or set LTPOS_AUTOSTART_CLIENT_EXE to its full path."
    )


def resolve_backend_command() -> str:
    configured = (settings.autostart_backend_cmd or "").strip()
    if configured:
        return configured

    if getattr(sys, "frozen", False):
        # Packaged backend: the EXE itself is the server entrypoint.
        return _quote(sys.executable)

    python = Path(sys.executable)
    pythonw = python.with_name("pythonw.exe")
    launcher = pythonw if pythonw.is_file() else python
    backend_dir = Path(__file__).resolve().parents[2]
    return (
        f'cmd.exe /c cd /d {_quote(str(backend_dir))} && '
        f'{_quote(str(launcher))} -m uvicorn app.main:app '
        f'--host 0.0.0.0 --port {int(settings.api_port)}'
    )


# --------------------------------------------------------------------------- status / mutation


def _snapshot(role: str) -> dict[str, Any]:
    prefs = read_prefs()
    supported = os.name == "nt"
    client_present, client_command = (False, None)
    backend_present, backend_command = (False, None)
    registry_error = None
    if supported:
        try:
            client_present, client_command = read_registry_value(settings.autostart_client_value_name)
            backend_present, backend_command = read_registry_value(settings.autostart_backend_value_name)
        except AutostartError as exc:
            registry_error = str(exc)
            supported = False
    # Trust the registry, not just the preference file: if an administrator
    # removes the Run entry with another tool, the UI must show Disabled.
    enabled = (bool(prefs.get("autostart_enabled")) and client_present) if supported else False
    return {
        "enabled": enabled,
        "supported": supported,
        "platform": "windows" if os.name == "nt" else os.name,
        "machine_role": role.upper(),
        "registry_client_present": client_present,
        "registry_backend_present": backend_present,
        "client_command": client_command,
        "backend_command": backend_command,
        "stored_enabled": bool(prefs.get("autostart_enabled")),
        "updated_at": prefs.get("updated_at"),
        "error": registry_error,
    }


def get_autostart_status(role: str) -> dict[str, Any]:
    return _snapshot(role)


def set_autostart(enabled: bool, role: str) -> dict[str, Any]:
    """Enable/disable autostart and persist the per-machine preference.

    G7 — if the preference file cannot be written the previous registry values
    are restored, so the machine never reports a half-applied state.
    """
    if os.name != "nt":
        raise AutostartError("Windows autostart is only available on Windows.")

    role = role.upper()
    if role not in ("SERVER", "CLIENT"):
        raise AutostartError("Unknown machine role; cannot configure autostart.")

    previous_prefs = read_prefs()
    previous_client = read_registry_value(settings.autostart_client_value_name)
    previous_backend = read_registry_value(settings.autostart_backend_value_name)

    client_command: str | None = None
    backend_command: str | None = None
    if enabled:
        client_command = resolve_client_command()
        if role == "SERVER":
            backend_command = resolve_backend_command()
    elif previous_prefs.get("client_command"):
        client_command = str(previous_prefs["client_command"])
    if not enabled and previous_prefs.get("backend_command"):
        backend_command = str(previous_prefs["backend_command"])

    new_prefs = {
        "autostart_enabled": bool(enabled),
        "client_command": client_command,
        "backend_command": backend_command,
        "updated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }

    try:
        if enabled:
            _set_registry_value(settings.autostart_client_value_name, client_command or "")
            if role == "SERVER":
                _set_registry_value(settings.autostart_backend_value_name, backend_command or "")
            else:
                # A laptop re-purposed from SERVER to CLIENT must not keep starting
                # a second backend on the LAN.
                _delete_registry_value(settings.autostart_backend_value_name)
        else:
            _delete_registry_value(settings.autostart_client_value_name)
            _delete_registry_value(settings.autostart_backend_value_name)
        _write_prefs_atomic(new_prefs)
    except Exception:
        # Best-effort rollback: restore exactly what existed before the attempt.
        try:
            if previous_client[0]:
                _set_registry_value(settings.autostart_client_value_name, previous_client[1] or "")
            else:
                _delete_registry_value(settings.autostart_client_value_name)
            if previous_backend[0]:
                _set_registry_value(settings.autostart_backend_value_name, previous_backend[1] or "")
            else:
                _delete_registry_value(settings.autostart_backend_value_name)
            _write_prefs_atomic(previous_prefs)
        except Exception:  # noqa: BLE001 — never mask the original failure
            log.exception("autostart rollback failed")
        raise

    log.info(
        json.dumps({
            "event": "autostart_changed",
            "enabled": bool(enabled),
            "machine_role": role,
        })
    )
    return _snapshot(role)
