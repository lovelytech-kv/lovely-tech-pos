"""rclone wrapper for the Google Drive off-site copy (Chunk 18a).

Design rules
------------
* No credentials here. rclone owns its config file; this module only shells out
  to the ``rclone`` binary. Config content is never read, logged or returned.
* Every subprocess call has a timeout. A hung rclone must never hang the POS.
* Success means the remote file was uploaded AND downloaded back to a temp file
  whose SHA-256 matched the local file. Remote metadata is never trusted:
  Google Drive does not expose SHA-256, and rclone's ``sha256sum`` output is
  not a guarantee about the stored bytes. Existence alone is not verification.
* The local backup is never deleted, not even when the remote copy fails.

Error messages are mapped to something an operator can act on ("not
configured", "authorization expired", "storage full") instead of raw stderr.
"""
from __future__ import annotations

import logging
import os
import re
import shutil
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

from app.backup.service import hash_file_streaming

log = logging.getLogger(__name__)

DEFAULT_TIMEOUT_SECONDS = 60
TEST_TIMEOUT_SECONDS = 15
# Upload and the mandatory download-back verification are separate rclone runs.
# Each gets its own budget (4 minutes worst case); still safe for a nightly,
# background job and long enough for a large .ltbak on a slow connection.
UPLOAD_TIMEOUT_SECONDS = 120
DOWNLOAD_TIMEOUT_SECONDS = 120


def _find_rclone_binary() -> str | None:
    """Locate rclone for development and for the packaged shop install.

    Resolution order:
    1. ``RCLONE_BIN`` (process env) or ``settings.rclone_bin`` when it points to
       a real file or a name found on PATH.
    2. Packaged mode: ``rclone.exe`` next to the running EXE (the installer
       bundles it there), then ``<install dir>/rclone.exe``.
    3. PATH (development machine / manual install).
    """
    from app.core.config import settings

    explicit = (os.environ.get("RCLONE_BIN") or settings.rclone_bin or "").strip()
    if explicit:
        found = shutil.which(explicit)
        if found:
            return found
        try:
            path = Path(explicit).expanduser()
            if path.is_file():
                return str(path)
        except OSError:
            pass

    if getattr(sys, "frozen", False):
        exe_dir = Path(sys.executable).parent
        bundled = exe_dir / "rclone.exe"
        if bundled.is_file():
            return str(bundled)
        install_dir = Path(
            os.environ.get("LTPOS_INSTALL_DIR", r"C:\ProgramData\LovelyTechPOS")
        ) / "rclone.exe"
        if install_dir.is_file():
            return str(install_dir)

    return shutil.which("rclone")


def resolve_rclone_binary(rclone_bin: str | None = None) -> str | None:
    """Resolve an explicit binary (argument) or fall back to auto-discovery.

    ``"rclone"`` is treated as the default command name, not as a literal file,
    so an old ``RCLONE_BIN=rclone`` configuration still uses auto-discovery.
    """
    candidate = (rclone_bin or "").strip()
    if candidate and candidate.lower() != "rclone":
        found = shutil.which(candidate)
        if found:
            return found
        try:
            path = Path(candidate).expanduser()
            if path.is_file():
                return str(path)
        except OSError:
            pass
        return None
    return _find_rclone_binary()


def rclone_installed(rclone_bin: str | None = None) -> bool:
    """True when the binary can be found (PATH, bundled, or explicit path)."""
    return resolve_rclone_binary(rclone_bin) is not None


def _run(cmd: list[str], timeout: int = DEFAULT_TIMEOUT_SECONDS) -> subprocess.CompletedProcess:
    """Run one rclone command with a hard timeout. Patchable in tests."""
    return subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        check=False,
    )


def _short(text: str | None, limit: int = 500) -> str:
    return " ".join((text or "").split())[:limit]


def friendly_error(stderr: str | None, remote: str = "") -> str:
    """Map rclone stderr to a short operator-facing message."""
    text = (stderr or "").lower()
    remote_label = remote or "the configured remote"
    if "didn't find section in config file" in text or "not found in config" in text:
        return (f"Google Drive remote '{remote_label}' is not configured. "
                "Run 'rclone config' on this machine and create it first.")
    if "failed to create file system" in text:
        return (f"Google Drive remote '{remote_label}' could not be opened. "
                "Check the rclone remote name and reconnect it with 'rclone config'.")
    if "no space left" in text or "quota" in text or "storagequotaexceeded" in text:
        return "Google Drive storage is full. Free space or use another account."
    if ("context deadline exceeded" in text or "timeout" in text
            or "connection timed out" in text or "i/o timeout" in text):
        return "Google Drive request timed out. Check the internet connection and retry."
    if ("401" in text or "invalid_grant" in text or "unauthorized" in text
            or "token expired" in text or "reauth" in text):
        return ("Google Drive authorization expired. Reconnect the remote with "
                "'rclone config reconnect <remote>:'.")
    if "403" in text or "forbidden" in text:
        return "Google Drive refused the request (permission or quota). Check the account."
    if "directory not found" in text:
        return "Google Drive folder was not found."
    if "couldn't find file" in text or "object not found" in text:
        return "Uploaded file was not found on Google Drive."
    detail = _short(stderr)
    return f"Google Drive operation failed: {detail}" if detail else "Google Drive operation failed"


def _missing_binary_message() -> str:
    return ("rclone is not installed on this machine. Install rclone and configure "
            "the Google Drive remote before enabling off-site backup.")


def test_connection(remote: str, rclone_bin: str | None = None,
                    timeout: int = TEST_TIMEOUT_SECONDS) -> tuple[bool, str | None]:
    """Check that ``rclone lsd <remote>:`` succeeds. Returns (ok, friendly_error)."""
    remote = (remote or "").strip()
    if not remote:
        return False, "Google Drive remote name is empty"
    binary = resolve_rclone_binary(rclone_bin)
    if binary is None:
        return False, _missing_binary_message()
    try:
        result = _run([binary, "lsd", f"{remote}:"], timeout=timeout)
    except FileNotFoundError:
        return False, _missing_binary_message()
    except subprocess.TimeoutExpired:
        return False, "Google Drive connection timed out after 15 seconds"
    except OSError as exc:
        return False, f"Could not start rclone: {_short(str(exc))}"
    if result.returncode != 0:
        return False, friendly_error(result.stderr, remote)
    return True, None


def _local_sha256(path: Path) -> str:
    return hash_file_streaming(path)


def delete_file(remote_path: str, rclone_bin: str | None = None,
                timeout: int = TEST_TIMEOUT_SECONDS) -> tuple[bool, str | None]:
    """Delete one remote file with ``rclone deletefile``.

    Returns ``(ok, friendly_error)``. An already-missing object counts as a
    success: the requested end state (no remote copy) is already true. Never
    raises; callers decide whether a remote failure blocks their operation.
    """
    path = (remote_path or "").strip()
    if not path or ":" not in path:
        return False, "Remote path is empty or invalid"
    if "\n" in path or "\r" in path:
        return False, "Remote path is invalid"
    binary = resolve_rclone_binary(rclone_bin)
    if binary is None:
        return False, _missing_binary_message()
    remote = path.split(":", 1)[0]
    try:
        result = _run([binary, "deletefile", path], timeout=timeout)
    except FileNotFoundError:
        return False, _missing_binary_message()
    except subprocess.TimeoutExpired:
        return False, ("Google Drive delete timed out; the remote copy may still exist")
    except OSError as exc:
        return False, f"Could not start rclone: {_short(str(exc))}"
    if result.returncode != 0:
        stderr = (result.stderr or "").lower()
        if ("object not found" in stderr or "couldn't find file" in stderr
                or "directory not found" in stderr):
            # The target state (no remote copy at this path) already holds.
            return True, None
        return False, friendly_error(result.stderr, remote)
    return True, None


def _delete_remote(remote_path: str, rclone_bin: str | None) -> None:
    ok, error = delete_file(remote_path, rclone_bin, timeout=TEST_TIMEOUT_SECONDS)
    if not ok:
        log.warning("Could not delete mismatched remote file %s: %s", remote_path, error)


def reconnect_instructions(remote: str = "gdrive") -> dict:
    """Static account-change instructions for the Settings modal.

    Pure data: the POS never runs ``rclone config reconnect`` itself, because
    that command needs a browser and an interactive terminal session owned by
    the operator. Keeping the text here means the UI and the docs cannot drift.
    """
    name = (remote or "").strip() or "gdrive"
    command = f"rclone config reconnect {name}:"
    return {
        "command": command,
        "steps_sinhala": [
            "POS server එකේ Terminal (PowerShell) විවෘත කරන්න.",
            f"පහත command එක ධාවනය කරන්න: {command}",
            "විවෘත වන browser එකේ නව Google account එකෙන් sign in වී Allow කරන්න.",
            "Terminal එකට නැවත පැමිණ rclone විසින් නව token එක save කළ බව තහවුරු කරන්න.",
            "මෙම Settings page එකට නැවත පැමිණ Test Connection ඔබන්න.",
        ],
        "steps_english": [
            "Open a terminal (PowerShell) on the POS server.",
            f"Run: {command}",
            "In the browser window, sign in with the Google account you want to use and click Allow.",
            "Return to the terminal and confirm rclone saved the new token.",
            "Come back to this Settings page and click Test Connection.",
        ],
        "doc_anchor": "#account-change",
    }


def _temp_download_path() -> Path:
    """A fresh path in the OS temp dir for the verification download.

    ``delete=False`` because rclone (a separate process) must open the file;
    the caller is responsible for removing it in a ``finally`` block.
    """
    handle = tempfile.NamedTemporaryFile(prefix="ltpos-verify-", suffix=".ltbak", delete=False)
    handle.close()
    return Path(handle.name)


def upload_file(local_path: str | Path, remote: str, folder: str,
                sha256_expected: str, *, created_at: datetime | None = None,
                rclone_bin: str | None = None,
                timeout: int = UPLOAD_TIMEOUT_SECONDS,
                download_timeout: int = DOWNLOAD_TIMEOUT_SECONDS) -> tuple[bool, str, str | None]:
    """Upload one verified backup, then download it back and compare SHA-256.

    Verification is always a real download: Google Drive does not expose
    SHA-256 metadata, and a remote-reported hash is not evidence that the
    stored bytes are correct. A mismatch (or a failed/partial upload) deletes
    the remote copy so the queue retries cleanly. The local file is never
    deleted. Returns ``(ok, remote_path, error)``.
    """
    path = Path(local_path)
    remote = (remote or "").strip()
    folder = (folder or "").strip().strip("/")
    expected = (sha256_expected or "").strip().lower()

    if not path.is_file():
        return False, "", "Local backup file not found; nothing was uploaded"
    if not remote:
        return False, "", "Google Drive remote name is empty"
    if not folder or any(part in ("..", "") for part in folder.split("/")):
        return False, "", "Google Drive folder is invalid"
    if not re.fullmatch(r"[a-f0-9]{64}", expected):
        return False, "", "Expected SHA-256 is invalid"
    binary = resolve_rclone_binary(rclone_bin)
    if binary is None:
        return False, "", _missing_binary_message()

    # Re-hash the local file now: never upload bytes that do not match the hash
    # recorded when the backup was queued.
    try:
        local_sha = _local_sha256(path)
    except OSError as exc:
        return False, "", f"Could not read the local backup: {_short(str(exc))}"
    if local_sha != expected:
        return False, "", "Local backup checksum mismatch; upload skipped"

    moment = created_at
    if moment is None:
        moment = datetime.fromtimestamp(path.stat().st_mtime, tz=timezone.utc)
    elif moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    try:
        from zoneinfo import ZoneInfo
        moment = moment.astimezone(ZoneInfo("Asia/Colombo"))
    except Exception:
        moment = moment.astimezone(timezone.utc)
    remote_dir = f"{folder}/{moment.year:04d}/{moment.month:02d}"
    remote_path = f"{remote}:{remote_dir}/{path.name}"

    temp_path: Path | None = None
    upload_started = False
    try:
        mkdir = _run([binary, "mkdir", f"{remote}:{remote_dir}"], timeout=timeout)
        if mkdir.returncode != 0:
            return False, "", friendly_error(mkdir.stderr, remote)

        upload_started = True
        copied = _run(
            [binary, "copy", str(path), f"{remote}:{remote_dir}",
             "--checksum", "--immutable"],
            timeout=timeout,
        )
        if copied.returncode != 0:
            return False, "", friendly_error(copied.stderr, remote)

        # Mandatory read-back verification. Never trust remote metadata.
        try:
            temp_path = _temp_download_path()
        except OSError as exc:
            _delete_remote(remote_path, rclone_bin)
            return False, "", (
                f"Could not create a temporary verification file: {_short(str(exc))}"
            )
        downloaded = _run(
            [binary, "copyto", remote_path, str(temp_path)],
            timeout=download_timeout,
        )
        if downloaded.returncode != 0:
            _delete_remote(remote_path, rclone_bin)
            return False, "", friendly_error(downloaded.stderr, remote)

        try:
            remote_sha = _local_sha256(temp_path)
        except OSError as exc:
            _delete_remote(remote_path, rclone_bin)
            return False, "", f"Could not read the downloaded verification copy: {_short(str(exc))}"

        if remote_sha != local_sha:
            _delete_remote(remote_path, rclone_bin)
            return False, "", (
                "checksum mismatch after download: the file on Google Drive does not match "
                "the local backup (the remote copy was deleted and the upload will be retried)"
            )

        return True, remote_path, None
    except FileNotFoundError:
        if upload_started:
            _delete_remote(remote_path, rclone_bin)
        return False, "", _missing_binary_message()
    except subprocess.TimeoutExpired:
        # A killed upload/download may have left a partial object on the remote.
        if upload_started:
            _delete_remote(remote_path, rclone_bin)
        return False, "", "Google Drive upload or verification timed out; it will be retried"
    except OSError as exc:
        if upload_started:
            _delete_remote(remote_path, rclone_bin)
        return False, "", f"Could not start rclone: {_short(str(exc))}"
    finally:
        if temp_path is not None:
            try:
                os.remove(temp_path)
            except OSError:
                pass
