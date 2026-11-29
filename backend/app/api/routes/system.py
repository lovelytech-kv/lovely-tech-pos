"""Public system time endpoint (no auth, no secrets).

The desktop client uses this to convert server time into business dates.  The
response is cached for a few seconds so a misbehaving client cannot hammer it.
"""
from __future__ import annotations

import threading
import time
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter

from app.core.time_sync import get_time_status

router = APIRouter()

_CACHE_SECONDS = 5.0
_cache_lock = threading.Lock()
_cache_at = 0.0
_cache_payload: dict[str, Any] | None = None


def _build_payload() -> dict[str, Any]:
    now_utc = datetime.now(timezone.utc)
    now_local = now_utc.astimezone()
    offset = now_local.utcoffset()
    ntp = get_time_status()
    return {
        "server_time_utc": now_utc.isoformat(timespec="milliseconds"),
        "server_time_local": now_local.isoformat(timespec="milliseconds"),
        "utc_offset_seconds": int(offset.total_seconds()) if offset is not None else 0,
        "ntp": {
            "last_sync_utc": ntp.get("last_sync_utc"),
            "offset_ms": ntp.get("offset_ms"),
            "status": ntp.get("status"),
        },
    }


@router.get("/system/time", tags=["system"])
def system_time() -> dict[str, Any]:
    global _cache_at, _cache_payload
    now = time.monotonic()
    with _cache_lock:
        if _cache_payload is not None and (now - _cache_at) < _CACHE_SECONDS:
            return _cache_payload
        payload = _build_payload()
        _cache_payload = payload
        _cache_at = now
        return payload
