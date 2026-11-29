"""NTP clock-drift measurement (stdlib only, read-only).

The shop LAN may be offline-only, so this module NEVER blocks or fails startup:
a background task attempts a sync immediately and then every configured
interval.  Failures are logged as warnings and retried later.

It only *measures* the offset.  The OS clock is never changed automatically.
"""
from __future__ import annotations

import asyncio
import logging
import socket
import struct
import threading
import time
from datetime import datetime, timezone
from typing import Any

from app.core.config import settings

logger = logging.getLogger("app.time_sync")

NTP_PORT = 123
NTP_PACKET_SIZE = 48
NTP_EPOCH_DELTA = 2_208_988_800  # seconds between 1900-01-01 and 1970-01-01

_lock = threading.Lock()
_status: dict[str, Any] = {
    "status": "pending",
    "server": None,
    "offset_ms": None,
    "stratum": None,
    "last_sync_utc": None,
    "last_attempt_utc": None,
    "error": None,
}


def _ntp_timestamp_to_unix(seconds: int, fraction: int) -> float:
    return (seconds - NTP_EPOCH_DELTA) + (fraction / 2**32)


def query_ntp(server: str, timeout_seconds: float = 3.0) -> dict[str, Any]:
    """Query one SNTP server and return offset/stratum.

    Raises on DNS failure, timeout, malformed reply or a kiss-o'-death packet.
    """
    addresses = socket.getaddrinfo(server, NTP_PORT, socket.AF_INET, socket.SOCK_DGRAM)
    if not addresses:
        raise OSError(f"cannot resolve {server}")
    address = addresses[0][4]

    # LI=0, VN=4, Mode=3 (client). Remaining 47 bytes are zero.
    request = b"\x1b" + 47 * b"\x00"
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        sock.settimeout(timeout_seconds)
        t1 = time.time()
        sock.sendto(request, address)
        data, _ = sock.recvfrom(512)
        t4 = time.time()

    if len(data) < NTP_PACKET_SIZE:
        raise ValueError(f"short NTP reply from {server}")
    stratum = data[1]
    if stratum == 0:
        # Kiss-o'-death / unsynchronised server: do not trust the timestamps.
        raise ValueError(f"NTP server {server} returned stratum 0")

    receive_sec, receive_frac = struct.unpack("!II", data[32:40])
    transmit_sec, transmit_frac = struct.unpack("!II", data[40:48])
    t2 = _ntp_timestamp_to_unix(receive_sec, receive_frac)
    t3 = _ntp_timestamp_to_unix(transmit_sec, transmit_frac)

    offset_seconds = ((t2 - t1) + (t3 - t4)) / 2.0
    round_trip_seconds = (t4 - t1) - (t3 - t2)
    return {
        "server": server,
        "offset_ms": round(offset_seconds * 1000.0, 3),
        "stratum": int(stratum),
        "round_trip_ms": round(round_trip_seconds * 1000.0, 3),
    }


def _configured_servers() -> list[str]:
    return [item.strip() for item in (settings.ltpos_ntp_servers or "").split(",") if item.strip()]


def sync_once() -> dict[str, Any]:
    """Try each configured server in order. Never raises."""
    attempt_utc = datetime.now(timezone.utc).isoformat(timespec="seconds")
    if not settings.ltpos_ntp_enabled:
        with _lock:
            _status.update({"status": "disabled", "last_attempt_utc": attempt_utc, "error": None})
        return dict(_status)

    last_error: str | None = None
    for server in _configured_servers():
        try:
            result = query_ntp(server, timeout_seconds=3.0)
        except Exception as exc:  # network/DNS/timeout: try the next server
            last_error = f"{server}: {exc}"
            logger.warning(
                "ntp sync attempt failed",
                extra={
                    "event": "ntp_sync_failed",
                    "server": server,
                    "offset_ms": None,
                    "stratum": None,
                    "ok": False,
                    "error": str(exc),
                },
            )
            continue

        with _lock:
            _status.update(
                {
                    "status": "ok",
                    "server": result["server"],
                    "offset_ms": result["offset_ms"],
                    "stratum": result["stratum"],
                    "last_sync_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                    "last_attempt_utc": attempt_utc,
                    "error": None,
                }
            )
        logger.info(
            "ntp sync ok",
            extra={
                "event": "ntp_sync_ok",
                "server": result["server"],
                "offset_ms": result["offset_ms"],
                "stratum": result["stratum"],
                "round_trip_ms": result["round_trip_ms"],
                "ok": True,
            },
        )
        return dict(_status)

    with _lock:
        _status.update(
            {
                "status": "error",
                "last_attempt_utc": attempt_utc,
                "error": last_error or "no NTP servers configured",
            }
        )
    return dict(_status)


def get_time_status() -> dict[str, Any]:
    with _lock:
        return dict(_status)


async def _sync_loop() -> None:
    interval_seconds = max(60, int(settings.ltpos_ntp_interval_minutes) * 60)
    while True:
        try:
            await asyncio.to_thread(sync_once)
        except asyncio.CancelledError:
            raise
        except Exception:  # defensive: the loop must survive
            logger.exception("ntp sync loop error", extra={"event": "ntp_loop_error"})
        await asyncio.sleep(interval_seconds)


def start_time_sync() -> asyncio.Task | None:
    """Start the background task without awaiting the first network call."""
    if not settings.ltpos_ntp_enabled:
        with _lock:
            _status.update({"status": "disabled", "error": None})
        return None
    return asyncio.create_task(_sync_loop())


def stop_time_sync(task: asyncio.Task | None) -> None:
    if task is not None and not task.done():
        task.cancel()
