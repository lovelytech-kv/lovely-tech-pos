"""Structured JSON logging (stdlib only) + request correlation.

Every log line is a single JSON object on stdout so a human can ``tail`` it and
a machine can parse it.  Request-scoped values (request id, authenticated user
id) travel in contextvars; the ASGI middleware sets/clears them per request.

Security rules:
  * request bodies are never logged;
  * Authorization/Cookie headers and password/token/secret fields are redacted;
  * the bearer token itself is never placed in a log record.
"""
from __future__ import annotations

import contextvars
import json
import logging
import re
import sys
import time
import uuid
from datetime import datetime, timezone
from typing import Any

from starlette.datastructures import MutableHeaders

request_id_var: contextvars.ContextVar[str | None] = contextvars.ContextVar(
    "ltpos_request_id", default=None
)
user_id_var: contextvars.ContextVar[str | None] = contextvars.ContextVar(
    "ltpos_user_id", default=None
)

# Keys whose values must never reach a log sink.
_SENSITIVE_KEY_RE = re.compile(
    r"(authorization|cookie|password|passwd|secret|token|api[_-]?key|"
    r"emergency[_-]?key|credential|session[_-]?id|request[_-]?body|body)",
    re.IGNORECASE,
)

# Standard LogRecord attributes (anything else is treated as structured extra).
_RESERVED = {
    "name", "msg", "args", "levelname", "levelno", "pathname", "filename",
    "module", "exc_info", "exc_text", "stack_info", "lineno", "funcName",
    "created", "msecs", "relativeCreated", "thread", "threadName",
    "processName", "process", "taskName", "message", "asctime",
    "request_id", "user_id", "color_message",
}

REDACTED = "[REDACTED]"


def set_request_id(value: str | None) -> None:
    request_id_var.set(value)


def get_request_id() -> str | None:
    return request_id_var.get()


def set_user_id(value: str | None) -> None:
    user_id_var.set(value)


def get_user_id() -> str | None:
    return user_id_var.get()


def redact(value: Any, key: str | None = None, _depth: int = 0) -> Any:
    """Recursively redact secrets. Safe for arbitrary JSON-ish values."""
    if _depth > 8:
        return "[TRUNCATED]"
    if key is not None and _SENSITIVE_KEY_RE.search(str(key)):
        return REDACTED
    if isinstance(value, dict):
        return {str(k): redact(v, str(k), _depth + 1) for k, v in value.items()}
    if isinstance(value, (list, tuple, set)):
        return [redact(item, None, _depth + 1) for item in value]
    if isinstance(value, str):
        # Bearer tokens can also appear as plain strings in third-party messages.
        return re.sub(r"(?i)\bBearer\s+[A-Za-z0-9._~+/=-]+", "Bearer " + REDACTED, value)
    if isinstance(value, (int, float, bool)) or value is None:
        return value
    return str(value)


def _iso_timestamp(created: float) -> str:
    # Local offset makes shop-side troubleshooting easier; the offset is explicit.
    return datetime.fromtimestamp(created, tz=timezone.utc).astimezone().isoformat(
        timespec="milliseconds"
    )


class JsonFormatter(logging.Formatter):
    """One-line JSON with request/user correlation and secret redaction."""

    def format(self, record: logging.LogRecord) -> str:
        payload: dict[str, Any] = {
            "timestamp": _iso_timestamp(record.created),
            "level": record.levelname,
            "logger": record.name,
            "message": redact(record.getMessage()),
            "module": record.module,
            "request_id": getattr(record, "request_id", None) or get_request_id(),
            "user_id": getattr(record, "user_id", None) or get_user_id(),
        }
        if record.exc_info:
            payload["exc_info"] = redact(self.formatException(record.exc_info))
        if record.stack_info:
            payload["stack"] = redact(record.stack_info)

        for key, value in record.__dict__.items():
            if key in _RESERVED or key.startswith("_"):
                continue
            payload[key] = redact(value, key)
        return json.dumps(payload, ensure_ascii=False, default=str)


def configure_logging(level: int = logging.INFO) -> None:
    """Install the JSON formatter on the root and uvicorn loggers.

    Idempotent: repeated calls replace handlers instead of stacking them.
    """
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(JsonFormatter())

    root = logging.getLogger()
    root.handlers = [handler]
    root.setLevel(level)

    # Uvicorn installs its own handlers; replace them so every line is JSON.
    for name in ("uvicorn", "uvicorn.error"):
        logger = logging.getLogger(name)
        logger.handlers = [handler]
        logger.propagate = False
        logger.setLevel(level)

    # Our request middleware emits the access line (it has request_id/user_id).
    # Keep uvicorn's own access logger JSON-formatted but quiet to avoid duplicates.
    access = logging.getLogger("uvicorn.access")
    access.handlers = [handler]
    access.propagate = False
    access.setLevel(logging.WARNING)


class RequestContextMiddleware:
    """Pure-ASGI middleware: request id, response echo, one structured access log."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope.get("type") != "http":
            await self.app(scope, receive, send)
            return

        incoming = None
        for name, value in scope.get("headers", []):
            if name.lower() == b"x-request-id":
                try:
                    candidate = value.decode("ascii", "ignore").strip()
                except Exception:
                    candidate = ""
                # Accept only a bounded, safe correlation id from the client.
                if candidate and re.fullmatch(r"[A-Za-z0-9._:-]{1,128}", candidate):
                    incoming = candidate
                break
        request_id = incoming or uuid.uuid4().hex
        request_token = request_id_var.set(request_id)
        user_token = user_id_var.set(None)
        # Shared with Request.state so sync (threadpool) dependencies can attach
        # the authenticated user id without relying on context propagation.
        state = scope.setdefault("state", {})
        state["request_id"] = request_id
        state["user_id"] = None
        start = time.perf_counter()
        status_code = 500
        method = scope.get("method", "")
        path = scope.get("path", "")

        async def send_with_request_id(message):
            nonlocal status_code
            if message["type"] == "http.response.start":
                status_code = message["status"]
                headers = MutableHeaders(scope=message)
                headers.append("X-Request-ID", request_id)
            await send(message)

        logger = logging.getLogger("app.request")
        try:
            await self.app(scope, receive, send_with_request_id)
        except Exception:
            logger.exception(
                "request failed",
                extra={
                    "event": "request_failed",
                    "method": method,
                    "path": path,
                    "status": status_code,
                    "duration_ms": round((time.perf_counter() - start) * 1000, 2),
                },
            )
            raise
        finally:
            state_user = state.get("user_id")
            if state_user:
                user_id_var.set(str(state_user))
            logger.info(
                "request completed",
                extra={
                    "event": "request_completed",
                    "method": method,
                    "path": path,
                    "status": status_code,
                    "duration_ms": round((time.perf_counter() - start) * 1000, 2),
                },
            )
            user_id_var.reset(user_token)
            request_id_var.reset(request_token)
