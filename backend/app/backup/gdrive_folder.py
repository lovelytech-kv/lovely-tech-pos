"""Google Drive for desktop folder sync helper (Chunk 16h).

Simple, reliable off-site backup with zero OAuth / Google Cloud credentials:
the POS copies verified ``.ltbak`` backup files into the local folder synced
by Google Drive for desktop (for example ``G:\\My Drive\\LovelyTechPOS Backups``).
Google Drive for desktop handles cloud upload automatically.

Safety rules:
* Filesystem operations only — never invokes a shell or external command.
* Atomic copy: write to a sibling ``.part`` file, verify byte size matches the
  source, then ``os.replace`` onto the final ``.ltbak`` filename.
* Optional retention deletes only oldest ``.ltbak`` files inside the configured
  Drive folder itself; local backups and database data are never touched.
* Missing drives / disconnected folders fail gracefully with clear messages.
"""
from __future__ import annotations

import logging
import os
import shutil
import uuid
from pathlib import Path

log = logging.getLogger(__name__)

DEFAULT_SUBFOLDER = "LovelyTechPOS Backups"
_PROBE_PREFIX = ".ltpos-write-test-"


def validate_folder_path(raw: str | None) -> Path:
    """Validate and normalize a local Google Drive folder path."""
    value = (raw or "").strip().strip('"').strip("'")
    if not value:
        raise ValueError("Google Drive folder path is required.")
    if "\x00" in value or "\n" in value or "\r" in value:
        raise ValueError("Google Drive folder path contains invalid characters.")

    candidate = Path(value).expanduser()
    if not candidate.is_absolute():
        raise ValueError(
            "Enter a full folder path, for example G:\\My Drive\\LovelyTechPOS Backups."
        )
    if ".." in candidate.parts:
        raise ValueError("Google Drive folder path must not contain '..' segments.")
    return candidate


def _friendly_os_error(exc: OSError, folder: Path) -> str:
    anchor = folder.anchor
    if isinstance(exc, PermissionError):
        return (
            f"Permission denied accessing '{folder}'. "
            "Check that this Windows user can write to the Google Drive folder."
        )
    if anchor and not Path(anchor).exists():
        return (
            f"Drive '{anchor}' is not available. "
            "Make sure Google Drive for desktop is running and signed in."
        )
    if isinstance(exc, FileNotFoundError):
        return (
            f"Folder '{folder}' could not be found or created. "
            "Make sure Google Drive for desktop is running and the path is correct."
        )
    return f"Could not access Google Drive folder '{folder}': {exc.strerror or exc}"


def test_folder(raw_path: str | None) -> tuple[bool, str | None, str | None]:
    """Verify the target Drive folder exists (creating it if needed) and is writable.

    Returns ``(ok, normalized_path, friendly_error)``.
    """
    try:
        folder = validate_folder_path(raw_path)
    except ValueError as exc:
        return False, None, str(exc)

    normalized = str(folder)
    anchor = folder.anchor
    if anchor and not Path(anchor).exists():
        return (
            False,
            normalized,
            (
                f"Drive '{anchor}' is not available. "
                "Make sure Google Drive for desktop is running and signed in."
            ),
        )

    probe: Path | None = None
    try:
        folder.mkdir(parents=True, exist_ok=True)
        if not folder.is_dir():
            return False, normalized, f"'{normalized}' is not a folder."
        probe = folder / f"{_PROBE_PREFIX}{uuid.uuid4().hex[:8]}.tmp"
        payload = b"ltpos-gdrive-folder-check"
        with open(probe, "wb") as handle:
            handle.write(payload)
            handle.flush()
            os.fsync(handle.fileno())
        if probe.read_bytes() != payload:
            return False, normalized, f"Write verification failed in '{normalized}'."
        return True, normalized, None
    except OSError as exc:
        return False, normalized, _friendly_os_error(exc, folder)
    finally:
        if probe is not None:
            try:
                if probe.exists():
                    probe.unlink()
            except OSError:
                pass


def copy_backup_to_folder(
    local_file: str | Path,
    dest_folder: str | None,
) -> tuple[bool, str, str | None]:
    """Atomically copy one verified ``.ltbak`` file into the Drive sync folder.

    Verifies the copied file byte size matches the source before reporting
    success. Returns ``(ok, dest_file_path, error)``.
    """
    src = Path(local_file)
    if not src.is_file():
        return False, "", "Local backup file not found; nothing was copied."

    try:
        folder = validate_folder_path(dest_folder)
    except ValueError as exc:
        return False, "", str(exc)

    anchor = folder.anchor
    if anchor and not Path(anchor).exists():
        return (
            False,
            "",
            (
                f"Drive '{anchor}' is not available. "
                "Make sure Google Drive for desktop is running and signed in."
            ),
        )

    try:
        src_size = src.stat().st_size
    except OSError as exc:
        return False, "", f"Could not read local backup file: {exc.strerror or exc}"

    safe_name = src.name
    if not safe_name.lower().endswith(".ltbak"):
        return False, "", "Only .ltbak backup files can be copied to Google Drive."

    final_path = folder / safe_name
    part_path = folder / f".{safe_name}.{uuid.uuid4().hex[:8]}.part"
    try:
        folder.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, part_path)
        part_size = part_path.stat().st_size
        if part_size != src_size:
            return (
                False,
                "",
                f"Copied file size mismatch ({part_size} vs {src_size} bytes). Copy aborted.",
            )
        os.replace(part_path, final_path)
        final_size = final_path.stat().st_size
        if final_size != src_size:
            try:
                final_path.unlink()
            except OSError:
                pass
            return (
                False,
                "",
                f"Copied file size mismatch after save ({final_size} vs {src_size} bytes).",
            )
        return True, str(final_path), None
    except OSError as exc:
        return False, "", _friendly_os_error(exc, folder)
    finally:
        try:
            if part_path.exists():
                part_path.unlink()
        except OSError:
            pass


def prune_old_copies(
    dest_folder: str | None,
    retention_count: int | None,
    *,
    protected_filename: str | None = None,
) -> tuple[int, str | None]:
    """Delete oldest ``.ltbak`` files inside ``dest_folder`` beyond ``retention_count``.

    Only regular ``.ltbak`` files directly inside the configured Drive folder
    are considered; subdirectories, non-backup files, and local backups are
    never touched. ``None`` or ``0`` keeps all copies.
    """
    if retention_count is None or int(retention_count) <= 0:
        return 0, None
    keep = int(retention_count)
    try:
        folder = validate_folder_path(dest_folder)
    except ValueError as exc:
        return 0, str(exc)

    if not folder.is_dir():
        return 0, None

    try:
        entries: list[tuple[float, str, Path]] = []
        for entry in folder.iterdir():
            if not entry.is_file():
                continue
            if not entry.name.lower().endswith(".ltbak"):
                continue
            if entry.name.startswith("."):
                continue
            try:
                stat = entry.stat()
            except OSError:
                continue
            entries.append((stat.st_mtime, entry.name, entry))
    except OSError as exc:
        return 0, _friendly_os_error(exc, folder)

    # Newest first; tie-break by filename descending.
    entries.sort(key=lambda item: (item[0], item[1]), reverse=True)
    to_remove = entries[keep:]
    removed = 0
    errors: list[str] = []
    for _mtime, name, path in to_remove:
        if protected_filename and name == protected_filename:
            continue
        try:
            path.unlink()
            removed += 1
        except OSError as exc:
            errors.append(f"{name}: {exc.strerror or exc}")
    if errors:
        return removed, "; ".join(errors[:3])
    return removed, None


def is_gdrive_configured(config) -> bool:
    """True when either folder sync or legacy rclone is enabled and configured."""
    if not getattr(config, "gdrive_enabled", False):
        return False
    mode = (getattr(config, "gdrive_sync_mode", "folder") or "folder").strip().lower()
    if mode == "folder":
        return bool((getattr(config, "gdrive_local_path", None) or "").strip())
    return bool((getattr(config, "gdrive_remote", None) or "").strip())


def detect_suggested_gdrive_paths() -> list[str]:
    """Read-only scan for common Google Drive for desktop mount points."""
    suggestions: list[str] = []
    candidates: list[Path] = []
    if os.name == "nt":
        for drive in ("G", "H", "I", "F", "E"):
            candidates.append(Path(f"{drive}:\\My Drive"))
    home = Path.home()
    candidates.extend([
        home / "Google Drive" / "My Drive",
        home / "My Drive",
    ])
    for root in candidates:
        try:
            if root.is_dir():
                suggestions.append(str(root / DEFAULT_SUBFOLDER))
        except OSError:
            continue
    return suggestions
