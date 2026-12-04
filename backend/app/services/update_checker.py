"""Chunk 19 — GitHub releases update checker.

The desktop app must never auto-download or auto-install anything. This module
only answers one question: "is there a newer published release?" The answer is
cached for six hours and exposed to the UI; installing remains a manual action.

No third-party HTTP dependency is used (``urllib`` from the standard library).
The GitHub repository is public, so no token is stored or required.
"""
from __future__ import annotations

import json
import logging
import re
import threading
import time
import urllib.error
import urllib.request
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from typing import Any

from app.core.config import settings

log = logging.getLogger("app.update_checker")

_VERSION_RE = re.compile(
    r"^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z][0-9A-Za-z.-]*))?(?:\+[0-9A-Za-z.-]+)?$"
)

_USER_AGENT = "LovelyTechPOS-Updater/1.0 (+https://github.com/lovelytech-kv/lovely-tech-pos)"
_MIN_AUTOMATIC_INTERVAL_SECONDS = 60 * 60  # one automatic GitHub call per hour

_cache_lock = threading.Lock()
_cache_result: "UpdateCheckResult | None" = None
_cache_at_monotonic: float = 0.0
_last_network_at_monotonic: float = 0.0


class VersionParseError(ValueError):
    pass


def parse_version(value: str) -> tuple[int, int, int, int]:
    """Return a sortable key for a semver-ish tag.

    ``v0.6.1`` → (0, 6, 1, 1). A prerelease (``0.7.0-rc.1``) sorts below the
    final ``0.7.0`` because the last element is 0 instead of 1. Build metadata
    is ignored. Missing patch/minor components are treated as zero.
    """
    text = (value or "").strip()
    match = _VERSION_RE.match(text)
    if not match:
        raise VersionParseError(f"Not a semantic version: {value!r}")
    major, minor, patch, prerelease = match.groups()
    return (
        int(major),
        int(minor or 0),
        int(patch or 0),
        0 if prerelease else 1,
    )


def is_newer_version(latest: str, current: str) -> bool:
    return parse_version(latest) > parse_version(current)


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _excerpt(text: str | None, limit: int = 600) -> str | None:
    if not text:
        return None
    cleaned = " ".join(str(text).split())
    return cleaned[:limit] + ("…" if len(cleaned) > limit else "")


@dataclass
class UpdateCheckResult:
    current_version: str
    latest_version: str | None
    update_available: bool
    release_url: str | None
    release_notes_excerpt: str | None
    checked_at: str | None
    error: str | None = None
    from_cache: bool = False
    rate_limited: bool = False
    published_at: str | None = None
    extra: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def _current_version() -> str:
    return str(settings.app_version)


def _base_result(*, error: str | None = None, checked_at: str | None = None) -> UpdateCheckResult:
    return UpdateCheckResult(
        current_version=_current_version(),
        latest_version=None,
        update_available=False,
        release_url=None,
        release_notes_excerpt=None,
        checked_at=checked_at,
        error=error,
    )


def _cached_copy(*, from_cache: bool = True) -> UpdateCheckResult | None:
    with _cache_lock:
        if _cache_result is None:
            return None
        data = _cache_result.to_dict()
    data["from_cache"] = from_cache
    return UpdateCheckResult(**data)


def _store(result: UpdateCheckResult) -> None:
    global _cache_result, _cache_at_monotonic
    with _cache_lock:
        _cache_result = result
        _cache_at_monotonic = time.monotonic()


def _cache_is_fresh() -> bool:
    with _cache_lock:
        if _cache_result is None:
            return False
        return (time.monotonic() - _cache_at_monotonic) < max(
            60.0, settings.update_cache_ttl_hours * 3600.0
        )


def _automatic_rate_limited() -> bool:
    with _cache_lock:
        if _last_network_at_monotonic <= 0:
            return False
        return (time.monotonic() - _last_network_at_monotonic) < _MIN_AUTOMATIC_INTERVAL_SECONDS


def _mark_network() -> None:
    global _last_network_at_monotonic
    with _cache_lock:
        _last_network_at_monotonic = time.monotonic()


def _github_get(url: str, timeout: float = 8.0) -> tuple[int, dict[str, Any], dict[str, str]]:
    request = urllib.request.Request(
        url,
        method="GET",
        headers={
            "Accept": "application/vnd.github+json",
            "User-Agent": _USER_AGENT,
            "X-GitHub-Api-Version": "2022-11-28",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            body = response.read().decode("utf-8", errors="replace")
            headers = {k.lower(): v for k, v in response.headers.items()}
            try:
                parsed = json.loads(body or "{}")
            except ValueError:
                return response.status, {"_bad_json": body[:200]}, headers
            return response.status, parsed, headers
    except urllib.error.HTTPError as exc:
        try:
            body = json.loads(exc.read().decode("utf-8", errors="replace") or "{}")
        except Exception:  # noqa: BLE001
            body = {}
        headers = {k.lower(): v for k, v in (exc.headers or {}).items()}
        return int(exc.code), body, headers
    except urllib.error.URLError as exc:
        return 0, {"_network_error": str(exc.reason or exc)}, {}
    except TimeoutError:
        return 0, {"_network_error": "timeout"}, {}
    except (ConnectionError, OSError) as exc:
        return 0, {"_network_error": str(exc)}, {}


def _result_from_payload(payload: dict[str, Any]) -> UpdateCheckResult:
    current = _current_version()
    tag = str(payload.get("tag_name") or "").strip()
    release_url = payload.get("html_url") or None
    notes = _excerpt(payload.get("body"))
    published_at = payload.get("published_at")
    checked_at = _utc_now_iso()

    if not tag:
        return UpdateCheckResult(
            current_version=current,
            latest_version=None,
            update_available=False,
            release_url=release_url,
            release_notes_excerpt=notes,
            checked_at=checked_at,
            error="The latest release has no version tag.",
            published_at=published_at,
        )

    try:
        newer = is_newer_version(tag, current)
    except VersionParseError as exc:
        return UpdateCheckResult(
            current_version=current,
            latest_version=tag,
            update_available=False,
            release_url=release_url,
            release_notes_excerpt=notes,
            checked_at=checked_at,
            error=str(exc),
            published_at=published_at,
        )

    return UpdateCheckResult(
        current_version=current,
        latest_version=tag,
        update_available=newer,
        release_url=release_url,
        release_notes_excerpt=notes,
        checked_at=checked_at,
        published_at=published_at,
    )


def _stale_or_error(error: str, *, rate_limited: bool = False) -> UpdateCheckResult:
    with _cache_lock:
        cached = _cache_result
        if cached is not None:
            # G5 — network failures never erase the last known answer. A check
            # that returned 404/offline is still a check attempt, so stamp a
            # fresh ``checked_at`` (a manual force check used to leave the old
            # timestamp visible on the next status poll). The cache age is left
            # untouched so a failure does not postpone the next retry by TTL.
            cached.error = error
            cached.rate_limited = rate_limited
            cached.checked_at = _utc_now_iso()
            data = cached.to_dict()
        else:
            data = None
    if data is not None:
        data["from_cache"] = True
        return UpdateCheckResult(**data)
    result = _base_result(error=error, checked_at=_utc_now_iso())
    result.rate_limited = rate_limited
    # Keep the friendly failure visible on the next GET, and show "Last checked"
    # in the UI even when GitHub is unreachable / has no releases yet.
    _store(result)
    return result


def check_for_updates(*, force: bool = False) -> UpdateCheckResult:
    """Fetch the latest public release, honouring the cache/TTL.

    Automatic callers are limited to one network request per hour. An explicit
    admin "Check for updates" bypasses the six-hour cache and the hourly
    automatic throttle, but is still rate-limited by GitHub itself.
    """
    if not settings.update_check_enabled:
        return _stale_or_error("Automatic update checks are disabled (LTPOS_UPDATE_CHECK_ENABLED=false).")

    if not force and _cache_is_fresh():
        cached = _cached_copy(from_cache=True)
        if cached is not None:
            return cached

    if not force and _automatic_rate_limited():
        cached = _cached_copy(from_cache=True)
        if cached is not None:
            cached.error = "Checked less than an hour ago; showing the cached result."
            return cached

    url = (settings.update_repo_url or "").strip()
    if not url:
        return _stale_or_error("No update repository URL is configured.")

    _mark_network()
    status, payload, headers = _github_get(url)

    if status == 200:
        try:
            result = _result_from_payload(payload)
        except Exception as exc:  # noqa: BLE001 — malformed response must not 500
            log.warning(json.dumps({"event": "update_check_parse_failed", "error_type": type(exc).__name__}))
            return _stale_or_error("The update service returned an unexpected reply.")
        _store(result)
        log.info(json.dumps({
            "event": "update_check_ok",
            "current_version": result.current_version,
            "latest_version": result.latest_version,
            "update_available": result.update_available,
            "from_cache": False,
        }, sort_keys=True))
        return result

    if status == 404:
        return _stale_or_error("No published releases were found for this app.")
    if status in (403, 429):
        remaining = headers.get("x-ratelimit-remaining")
        if remaining == "0" or status == 429:
            reset = headers.get("x-ratelimit-reset")
            detail = f"GitHub rate limit reached{f'; resets at {reset}' if reset else ''}."
            log.warning(json.dumps({"event": "update_check_rate_limited", "reset": reset}))
            return _stale_or_error(detail, rate_limited=True)
        return _stale_or_error("GitHub refused the update check (HTTP 403).")
    if status == 0:
        log.warning(json.dumps({"event": "update_check_network_error", "detail": payload.get("_network_error")}))
        return _stale_or_error(
            "Cannot reach GitHub. Check the internet connection; the POS keeps working normally."
        )
    return _stale_or_error(f"Update service returned HTTP {status}.")


def get_cached_status() -> dict[str, Any] | None:
    cached = _cached_copy(from_cache=True)
    return cached.to_dict() if cached is not None else None


def get_status() -> dict[str, Any]:
    cached = get_cached_status()
    if cached is not None:
        return cached
    return _base_result(error="Update check has not run yet.").to_dict()


def force_check() -> dict[str, Any]:
    return check_for_updates(force=True).to_dict()


def reset_cache() -> None:
    """Test helper: clear the in-memory cache and throttle timestamps."""
    global _cache_result, _cache_at_monotonic, _last_network_at_monotonic
    with _cache_lock:
        _cache_result = None
        _cache_at_monotonic = 0.0
        _last_network_at_monotonic = 0.0


async def run_update_check_loop() -> None:
    """Initial check + every ``update_check_interval_hours`` while the app runs."""
    import asyncio

    if not settings.update_check_enabled:
        log.info('{"event":"update_check_loop_skipped","reason":"disabled"}')
        return
    try:
        await asyncio.to_thread(check_for_updates, force=False)
    except Exception:  # noqa: BLE001 — never block startup
        log.exception("initial update check failed")
    interval = max(3600.0, settings.update_check_interval_hours * 3600.0)
    while True:
        await asyncio.sleep(interval)
        try:
            await asyncio.to_thread(check_for_updates, force=False)
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001
            log.exception("scheduled update check failed")
