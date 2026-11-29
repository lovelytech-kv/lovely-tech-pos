"""Short-timeout database ping used by /health.

Deliberately uses a fresh psycopg connection with an explicit connect timeout:
the SQLAlchemy pool can block for a long time when the DB host is unreachable,
and /health must answer quickly so the client can show "server offline".
"""
from __future__ import annotations

import math

import psycopg

from app.core.config import settings


def ping_database(timeout_seconds: float = 2.0) -> tuple[bool, str | None]:
    url = settings.database_url.replace("postgresql+psycopg://", "postgresql://")
    connect_timeout = max(1, math.ceil(timeout_seconds))
    try:
        with psycopg.connect(
            url,
            connect_timeout=connect_timeout,
            options=f"-c statement_timeout={int(timeout_seconds * 1000)}",
        ) as conn:
            conn.execute("SELECT 1")
        return True, None
    except Exception as exc:
        # Only the exception class is exposed to callers/logs, never the DSN.
        return False, type(exc).__name__
