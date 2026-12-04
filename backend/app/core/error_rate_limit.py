"""Chunk 20 - in-memory limiter for the public error ingest endpoint.

The POS deployment is a single uvicorn worker on a shop LAN (same trade-off as
``app.core.rate_limit`` for backup endpoints), so process-local buckets are
acceptable. The bucket is independent from the setup/backup limiter: a noisy
browser must never consume backup attempts.

Default: 30 events / 60 seconds / IP. Tests may override the env vars before
import, or adjust the exported ``error_limit`` attributes.
"""
from __future__ import annotations

import os
import threading
import time
from dataclasses import dataclass


@dataclass
class Decision:
    allowed: bool
    retry_after_seconds: int
    attempts: int


class SlidingWindowLimiter:
    def __init__(self, max_attempts: int, window_seconds: int) -> None:
        self.max_attempts = max_attempts
        self.window_seconds = window_seconds
        self._lock = threading.Lock()
        self._buckets: dict[str, list[float]] = {}
        self._records_since_prune = 0

    def check(self, key: str) -> Decision:
        now = time.time()
        with self._lock:
            bucket = [t for t in self._buckets.get(key, []) if now - t < self.window_seconds]
            if len(bucket) >= self.max_attempts:
                retry = max(1, int(self.window_seconds - (now - bucket[0])) + 1)
                self._buckets[key] = bucket
                return Decision(False, retry, len(bucket))
            if bucket != self._buckets.get(key, []):
                self._buckets[key] = bucket
            return Decision(True, 0, len(bucket))

    def record(self, key: str) -> int:
        now = time.time()
        with self._lock:
            bucket = [t for t in self._buckets.get(key, []) if now - t < self.window_seconds]
            bucket.append(now)
            self._buckets[key] = bucket
            self._records_since_prune += 1
            if self._records_since_prune >= 500:
                # Drop empty/stale keys so a long-lived server does not leak
                # one small list per client IP forever.
                self._records_since_prune = 0
                stale = [
                    k for k, v in self._buckets.items()
                    if not v or now - v[-1] >= self.window_seconds
                ]
                for k in stale:
                    self._buckets.pop(k, None)
            return len(bucket)

    def reset(self, key: str) -> None:
        with self._lock:
            self._buckets.pop(key, None)

    def reset_all(self) -> None:
        with self._lock:
            self._buckets.clear()


WINDOW_SECONDS = int(os.getenv('CHUNK20_ERROR_RATE_WINDOW_SECONDS', '60'))
MAX_ATTEMPTS = int(os.getenv('CHUNK20_ERROR_RATE_MAX_ATTEMPTS', '30'))

error_limit = SlidingWindowLimiter(MAX_ATTEMPTS, WINDOW_SECONDS)
