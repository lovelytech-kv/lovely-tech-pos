"""Chunk 19 / 30a / 16h — per-machine preferences and Windows autostart.

Autostart is a property of one physical laptop, never of the shop database:
a CLIENT laptop may start on login while the SERVER does not, and vice versa.
The preference therefore lives in ``C:\\ProgramData\\LovelyTechPOS\\machine_prefs.json``
(override with ``LTPOS_MACHINE_PREFS_FILE`` for tests/deployments).

Chunk 16h fix:
Prior versions registered the SERVER backend with ``schtasks.exe /SC ONLOGON /RL HIGHEST``,
which fails with ``ERROR: Access is denied.`` (HTTP 503) for standard (non-admin) Windows
users. On Windows, the Tauri desktop app starts the bundled backend automatically on launch
and keeps the SERVER backend running on window close (Chunk 14). Both SERVER and CLIENT
therefore use a per-user ``HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run`` entry
pointing to the POS desktop executable — no admin elevation required:

* When running inside the Tauri desktop shell (``client_autostart_handled=True``),
  ``tauri-plugin-autostart`` owns the per-user Run entry; the backend persists the
  preference and performs best-effort cleanup of legacy entries without touching
  elevated Task Scheduler tasks.
* When running outside Tauri (browser/dev/API), the backend writes the per-user
  ``HKCU\\...\\Run`` value pointing to the POS desktop executable (never the backend
  helper).

No third-party Python dependency is required: ``subprocess`` and ``winreg`` are
standard library. Writes are transactional in the sense that the previous registry
values and preference file are restored if the preference file cannot be persisted.
"""
from __future__ import annotations

import json
import logging
import os
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from app.core.config import settings

log = logging.getLogger("app.machine_prefs")

DEFAULT_PREFS: dict[str, Any] = {
    "autostart_enabled": False,
    "client_autostart_handled": False,
    "client_command": None,
    "backend_command": None,
    "updated_at": None,
}

# Windows-only subprocess flag; 0 keeps the call valid on non-Windows test hosts.
_CREATE_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)
_SCHTASKS_TIMEOUT_SECONDS = 30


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


# --------------------------------------------------------------------------- legacy registry
# Chunk 19 wrote both the desktop app and the backend to HKCU\...\Run. Chunk 30a
# still reads those values for diagnostics and removes them on disable so an old
# entry cannot start a second copy of the app/backend.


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


def _delete_legacy_registry_values() -> None:
    """Best-effort cleanup of Chunk 19 Run entries (never fails a toggle)."""
    for name in (settings.autostart_client_value_name, settings.autostart_backend_value_name):
        try:
            _delete_registry_value(name)
        except AutostartError as exc:
            log.warning(
                json.dumps({
                    "event": "autostart_legacy_registry_cleanup_failed",
                    "value_name": name,
                    "error_type": type(exc).__name__,
                })
            )


# --------------------------------------------------------------------------- Task Scheduler


def _schtasks(args: list[str]) -> subprocess.CompletedProcess[str]:
    if os.name != "nt":
        raise AutostartError("Windows Task Scheduler is only available on Windows.")
    try:
        return subprocess.run(
            ["schtasks.exe", *args],
            capture_output=True,
            text=True,
            timeout=_SCHTASKS_TIMEOUT_SECONDS,
            creationflags=_CREATE_NO_WINDOW,
        )
    except FileNotFoundError as exc:
        raise AutostartError(
            "Windows Task Scheduler (schtasks.exe) was not found on this computer."
        ) from exc
    except subprocess.TimeoutExpired as exc:
        raise AutostartError("Windows Task Scheduler did not respond in time.") from exc
    except OSError as exc:
        raise AutostartError(f"Could not run Windows Task Scheduler: {exc}") from exc


def _combined_output(proc: subprocess.CompletedProcess[str]) -> str:
    return f"{proc.stdout or ''}\n{proc.stderr or ''}".strip()


def _looks_like_missing_task(proc: subprocess.CompletedProcess[str]) -> bool:
    text = _combined_output(proc).lower()
    return any(
        marker in text
        for marker in (
            "cannot find",
            "does not exist",
            "no scheduled task",
            "the system cannot find the file specified",
            "cannot find the file specified",
        )
    )


def _task_error(proc: subprocess.CompletedProcess[str]) -> AutostartError:
    detail = _combined_output(proc) or f"exit code {proc.returncode}"
    return AutostartError(f"Could not update the Windows startup task: {detail}")


def _task_user() -> str:
    """Account the ONLOGON task runs as.

    ``%USERNAME%`` is correct when the backend runs as the shop owner. Under the
    SYSTEM service account ``%USERNAME%`` is the machine account, which cannot
    own an interactive task, so SYSTEM is used explicitly (it still has access to
    ProgramData).
    """
    configured = (settings.autostart_task_user or "").strip()
    if configured:
        return configured
    username = (os.environ.get("USERNAME") or "").strip()
    if not username:
        try:
            import getpass  # noqa: PLC0415 — stdlib

            username = getpass.getuser()
        except Exception:  # noqa: BLE001
            username = "SYSTEM"
    if username.upper() == "SYSTEM" or username.endswith("$"):
        return "SYSTEM"
    return username


def read_scheduled_task() -> tuple[bool, str | None]:
    """Return ``(present, command)`` for the backend ONLOGON task."""
    if os.name != "nt":
        return False, None
    proc = _schtasks([
        "/Query",
        "/TN",
        settings.autostart_task_name,
        "/FO",
        "LIST",
        "/V",
    ])
    if proc.returncode != 0:
        if _looks_like_missing_task(proc):
            return False, None
        raise _task_error(proc)
    command: str | None = None
    for line in (proc.stdout or "").splitlines():
        # English Windows: "Task To Run:   C:\...\lovely-tech-backend.exe".
        # Localised builds may not expose this label; the task is still reported
        # present and the command stays None.
        key, sep, value = line.partition(":")
        if sep and key.strip().lower() in ("task to run", "run"):
            candidate = value.strip()
            if candidate and candidate.upper() != "N/A":
                command = candidate
    return True, command


def _create_scheduled_task(command: str) -> None:
    user = _task_user()
    proc = _schtasks([
        "/Create",
        "/TN",
        settings.autostart_task_name,
        "/TR",
        command,
        "/SC",
        "ONLOGON",
        "/RU",
        user,
        "/RL",
        "HIGHEST",
        "/F",
    ])
    if proc.returncode != 0:
        raise _task_error(proc)


def _delete_scheduled_task() -> None:
    proc = _schtasks([
        "/Delete",
        "/TN",
        settings.autostart_task_name,
        "/F",
    ])
    if proc.returncode != 0 and not _looks_like_missing_task(proc):
        raise _task_error(proc)


# --------------------------------------------------------------------------- commands


def _quote(path: str) -> str:
    return f'"{path}"'


def _registry_exe_candidates() -> list[Path]:
    """Best-effort lookup of installed POS desktop EXE from Windows registry."""
    found: list[Path] = []
    if os.name != "nt":
        return found
    try:
        winreg = _winreg()
    except AutostartError:
        return found

    app_path_keys = (
        r"Software\Microsoft\Windows\CurrentVersion\App Paths\Lovely Tech POS.exe",
        r"Software\Microsoft\Windows\CurrentVersion\App Paths\lovely-tech-pos.exe",
    )
    for hive in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
        for subkey in app_path_keys:
            try:
                with winreg.OpenKey(hive, subkey, 0, winreg.KEY_READ) as key:
                    value, _kind = winreg.QueryValueEx(key, None)
                    if value:
                        found.append(Path(str(value).strip().strip('"')))
            except OSError:
                continue

        uninstall_root = r"Software\Microsoft\Windows\CurrentVersion\Uninstall"
        try:
            with winreg.OpenKey(hive, uninstall_root, 0, winreg.KEY_READ) as root:
                index = 0
                while True:
                    try:
                        child_name = winreg.EnumKey(root, index)
                        index += 1
                    except OSError:
                        break
                    try:
                        with winreg.OpenKey(root, child_name, 0, winreg.KEY_READ) as item:
                            display_name = ""
                            try:
                                display_name = str(winreg.QueryValueEx(item, "DisplayName")[0] or "")
                            except OSError:
                                continue
                            if "lovely tech pos" not in display_name.lower():
                                continue
                            for val_name in ("DisplayIcon", "InstallLocation"):
                                try:
                                    raw_val = str(winreg.QueryValueEx(item, val_name)[0] or "").strip()
                                except OSError:
                                    continue
                                if not raw_val:
                                    continue
                                raw_val = raw_val.split(",", 1)[0].strip().strip('"')
                                candidate = Path(raw_val)
                                if val_name == "InstallLocation":
                                    found.append(candidate / "Lovely Tech POS.exe")
                                    found.append(candidate / "lovely-tech-pos.exe")
                                else:
                                    found.append(candidate)
                    except OSError:
                        continue
        except OSError:
            continue
    return found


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

        # Packaged Tauri layout places the backend at <install>/backend/lovely-tech-backend.exe.
        if getattr(sys, "frozen", False):
            exe_parent = Path(sys.executable).resolve().parent
            for root in (exe_parent.parent, exe_parent):
                candidates.append(root / "Lovely Tech POS.exe")
                candidates.append(root / "lovely-tech-pos.exe")

        candidates.extend([
            program_files / "Lovely Tech POS" / "Lovely Tech POS.exe",
            program_files_x86 / "Lovely Tech POS" / "Lovely Tech POS.exe",
            local_app_data / "Programs" / "Lovely Tech POS" / "Lovely Tech POS.exe",
            local_app_data / "Lovely Tech POS" / "Lovely Tech POS.exe",
        ])
        candidates.extend(_registry_exe_candidates())
        candidates.extend([
            repo_root / "desktop" / "tauri" / "target" / "release" / "lovely-tech-pos.exe",
            repo_root / "desktop" / "tauri" / "target" / "debug" / "lovely-tech-pos.exe",
        ])

    for candidate in candidates:
        try:
            if candidate.is_file() and candidate.name.lower() != "lovely-tech-backend.exe":
                return _quote(str(candidate.resolve()))
        except OSError:
            continue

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
    task_present, task_command = (False, None)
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
        # Task Scheduler query is best-effort diagnostics for legacy tasks.
        # An Access Denied reading an admin-owned task must NOT disable per-user
        # HKCU\...\Run autostart for standard users.
        try:
            task_present, task_command = read_scheduled_task()
        except AutostartError as exc:
            log.warning(
                json.dumps({
                    "event": "autostart_legacy_task_query_failed",
                    "error_type": type(exc).__name__,
                })
            )

    stored = bool(prefs.get("autostart_enabled"))
    client_handled = bool(prefs.get("client_autostart_handled"))
    role = role.upper()
    if not supported:
        enabled = False
    else:
        # Per-user HKCU\...\Run (or Tauri autostart plugin) launches the POS
        # desktop executable on sign-in. On SERVER, the desktop app starts the
        # bundled backend automatically and Chunk 14 keeps it running on close.
        enabled = stored and (client_handled or client_present)

    return {
        "enabled": enabled,
        "supported": supported,
        "platform": "windows" if os.name == "nt" else os.name,
        "machine_role": role,
        "registry_client_present": client_present,
        "registry_backend_present": backend_present,
        "client_command": client_command,
        "backend_command": task_command or backend_command,
        # Legacy diagnostic fields retained for API compatibility.
        "scheduled_task_present": task_present,
        "scheduled_task_name": settings.autostart_task_name,
        "backend_autostart_method": "hkcu_run",
        "task_user": _task_user() if supported else None,
        "client_autostart_handled": client_handled,
        "stored_enabled": stored,
        "updated_at": prefs.get("updated_at"),
        "error": registry_error,
    }


def get_autostart_status(role: str) -> dict[str, Any]:
    return _snapshot(role)


def _delete_legacy_scheduled_task_best_effort() -> None:
    """Best-effort cleanup of a legacy elevated Task Scheduler entry.

    Never fails a standard user's toggle if Windows refuses to delete an
    admin-owned task created by an earlier version.
    """
    try:
        _delete_scheduled_task()
    except AutostartError as exc:
        log.warning(
            json.dumps({
                "event": "autostart_legacy_task_cleanup_failed",
                "task_name": settings.autostart_task_name,
                "error_type": type(exc).__name__,
                "detail": str(exc)[:300],
            })
        )


def _restore_task(previous_present: bool, previous_command: str | None) -> None:
    if previous_present:
        if previous_command:
            _create_scheduled_task(previous_command)
        else:
            log.warning(
                json.dumps({
                    "event": "autostart_task_rollback_skipped",
                    "reason": "previous task command unavailable",
                })
            )
    else:
        _delete_scheduled_task()


def set_autostart(enabled: bool, role: str, client_autostart_handled: bool = False) -> dict[str, Any]:
    """Enable/disable Windows autostart and persist the per-machine preference.

    Uses per-user ``HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run``
    (never elevated ``schtasks /RL HIGHEST``) so standard Windows users can
    toggle autostart without ``Access is denied``.

    * ``client_autostart_handled=True``: the Tauri desktop shell owns the
      per-user Run entry via ``tauri-plugin-autostart``. The backend persists
      the preference and removes any duplicate legacy backend entries.
    * ``client_autostart_handled=False``: the backend writes the per-user Run
      value pointing to the POS desktop executable (idempotent).

    If the preference file cannot be written, the previous registry values and
    preference file are restored so the machine never reports a half-applied
    state.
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
    try:
        if enabled and not client_autostart_handled:
            client_command = resolve_client_command()
            _set_registry_value(settings.autostart_client_value_name, client_command)
        elif enabled and client_autostart_handled:
            # Tauri manages the current user's Run entry; remove only legacy
            # entries this backend created so no duplicate copy starts.
            _delete_legacy_registry_values()
        else:
            # Disable removes only entries created by this app.
            _delete_legacy_registry_values()
            _delete_legacy_scheduled_task_best_effort()

        # Always remove the legacy backend Run entry so a duplicate backend
        # helper is never launched separately from the desktop app.
        try:
            _delete_registry_value(settings.autostart_backend_value_name)
        except AutostartError:
            log.warning("legacy backend Run value could not be removed", exc_info=True)

        new_prefs = {
            "autostart_enabled": bool(enabled),
            "client_autostart_handled": bool(client_autostart_handled),
            "client_command": client_command,
            "backend_command": backend_command,
            "updated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        }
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
            "method": "hkcu_run",
            "client_autostart_handled": bool(client_autostart_handled),
        })
    )
    return _snapshot(role)
