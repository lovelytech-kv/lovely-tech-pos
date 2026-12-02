"""rclone wrapper for the Google Drive off-site copy (Chunk 18a).

Design rules
------------
* No credentials here. rclone owns its config file; this module only shells out
  to the ``rclone`` binary. Config content is never read, logged or returned.
* Every subprocess call has a timeout. A hung rclone must never hang the POS.
* Success means the remote file was uploaded AND its SHA-256 matched the local
  file. Existence alone is not verification.
* The local backup is never deleted, not even when the remote copy fails.

Error messages are mapped to something an operator can act on ("not
configured", "authorization expired", "storage full") instead of raw stderr.
"""
from __future__ import annotations

import logging
import re
import shutil
import subprocess
from datetime import datetime, timezone
from pathlib import Path

from app.backup.service import hash_file_streaming

log = logging.getLogger(__name__)

DEFAULT_TIMEOUT_SECONDS = 60
TEST_TIMEOUT_SECONDS = 15
_SHA256_RE = re.compile(r"\b([a-fA-F0-9]{64})\b")


def rclone_installed(rclone_bin: str = "rclone") -> bool:
    """True when the binary can be found (PATH or an explicit file path)."""
    candidate = (rclone_bin or "").strip()
    if not candidate:
        return False
    found = shutil.which(candidate)
    if found:
        return True
    try:
        return Path(candidate).expanduser().is_file()
    except OSError:
        return False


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


def test_connection(remote: str, rclone_bin: str = "rclone",
                    timeout: int = TEST_TIMEOUT_SECONDS) -> tuple[bool, str | None]:
    """Check that ``rclone lsd <remote>:`` succeeds. Returns (ok, friendly_error)."""
    remote = (remote or "").strip()
    if not remote:
        return False, "Google Drive remote name is empty"
    if not rclone_installed(rclone_bin):
        return False, _missing_binary_message()
    try:
        result = _run([rclone_bin, "lsd", f"{remote}:"], timeout=timeout)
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


def _remote_sha256(remote_path: str, rclone_bin: str, remote: str,
                   timeout: int) -> tuple[str | None, str | None]:
    """Return (sha_hex, error). ``None`` hash means the backend cannot report one."""
    try:
        result = _run([rclone_bin, "sha256sum", remote_path], timeout=timeout)
    except (FileNotFoundError, subprocess.TimeoutExpired, OSError) as exc:
        return None, _short(str(exc))
    if result.returncode != 0:
        # Some remotes (including Google Drive) do not expose SHA-256 metadata.
        # Fall back to rclone's download-and-hash mode before giving up.
        lower = (result.stderr or "").lower()
        if "unsupported" in lower or "hash" in lower or "not supported" in lower:
            return None, None
        return None, friendly_error(result.stderr, remote)
    match = _SHA256_RE.search(result.stdout or "")
    return (match.group(1).lower() if match else None), None


def _remote_sha256_by_download(remote_path: str, rclone_bin: str,
                               timeout: int) -> str | None:
    """Compute the remote SHA-256 by downloading it (works on Google Drive)."""
    try:
        result = _run(
            [rclone_bin, "hashsum", "SHA-256", remote_path, "--download"],
            timeout=timeout,
        )
    except (FileNotFoundError, subprocess.TimeoutExpired, OSError):
        return None
    if result.returncode != 0:
        return None
    match = _SHA256_RE.search(result.stdout or "")
    return match.group(1).lower() if match else None


def _delete_remote(remote_path: str, rclone_bin: str) -> None:
    try:
        _run([rclone_bin, "deletefile", remote_path], timeout=TEST_TIMEOUT_SECONDS)
    except Exception as exc:  # best effort; never hide the checksum failure
        log.warning("Could not delete mismatched remote file %s: %s", remote_path, _short(str(exc)))


def upload_file(local_path: str | Path, remote: str, folder: str,
                sha256_expected: str, *, created_at: datetime | None = None,
                rclone_bin: str = "rclone",
                timeout: int = DEFAULT_TIMEOUT_SECONDS) -> tuple[bool, str, str | None]:
    """Upload one verified backup and confirm its SHA-256 on the remote.

    Returns ``(ok, remote_path, error)``. The local file is always kept.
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
    if not rclone_installed(rclone_bin):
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

    try:
        mkdir = _run([rclone_bin, "mkdir", f"{remote}:{remote_dir}"], timeout=timeout)
        if mkdir.returncode != 0:
            return False, "", friendly_error(mkdir.stderr, remote)

        copied = _run(
            [rclone_bin, "copy", str(path), f"{remote}:{remote_dir}",
             "--checksum", "--immutable"],
            timeout=timeout,
        )
        if copied.returncode != 0:
            return False, "", friendly_error(copied.stderr, remote)
    except FileNotFoundError:
        return False, "", _missing_binary_message()
    except subprocess.TimeoutExpired:
        return False, "", "Google Drive upload timed out; it will be retried"
    except OSError as exc:
        return False, "", f"Could not start rclone: {_short(str(exc))}"

    remote_sha, error = _remote_sha256(remote_path, rclone_bin, remote, timeout)
    if error is not None:
        return False, "", error
    if remote_sha is None:
        # Google Drive does not expose SHA-256 metadata: download-and-hash.
        remote_sha = _remote_sha256_by_download(remote_path, rclone_bin, timeout)
    if remote_sha is None:
        _delete_remote(remote_path, rclone_bin)
        return False, "", "Could not verify the uploaded file checksum on Google Drive"

    if remote_sha != local_sha:
        _delete_remote(remote_path, rclone_bin)
        return False, "", (
            "checksum mismatch: the file on Google Drive does not match the local backup "
            "(the remote copy was deleted and the upload will be retried)"
        )

    return True, remote_path, None
