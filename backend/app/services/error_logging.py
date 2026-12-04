"""Chunk 20 - persist operational errors without ever breaking the request.

Two callers:
  * the public frontend ingest endpoint (scheduled as a background task);
  * the FastAPI unhandled-exception handler (one extra INSERT during a 500).

Every write uses its own SQLAlchemy session so a failed business transaction
cannot poison the telemetry row, and every failure is swallowed with a plain
warning log. The shop must never see a second error because error logging
failed.

PII rules (mandatory):
  * messages/stacks are scrubbed for bearer tokens and ``password=...``,
    ``token: ...`` style key/value pairs plus e-mail addresses;
  * context keys such as password/token/customer/phone/address/email/nic are
    redacted recursively by the shared JSON-logging redactor;
  * oversized context is replaced with a small summary, never stored whole.
"""
from __future__ import annotations

import json
import logging
import re
import traceback
import uuid
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import select
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from app.core.logging import get_request_id, get_user_id
from app.db.session import get_session_factory
from app.models.error_log import ErrorLog
from app.models.master import Branch, User

log = logging.getLogger('app.error_logging')

REDACTED = '[REDACTED]'
MAX_MESSAGE = 5000
MAX_STACK = 20000
MAX_CONTEXT_JSON = 16000

_BEARER_RE = re.compile(r'(?i)\bBearer\s+[A-Za-z0-9._~+/=-]+')
_EMAIL_RE = re.compile(r'[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}')
_SECRET_KV_RE = re.compile(
    r'(?i)\b(password|passwd|pwd|secret|token|api[_-]?key|authorization|credential)'
    r'\s*[:=]\s*("[^"]*"|\'[^\']*\'|[^\s,;&]+)'
)
_SENSITIVE_CONTEXT_KEY_RE = re.compile(
    r'(authorization|cookie|password|passwd|pwd|secret|token|api[_-]?key|'
    r'emergency[_-]?key|credential|session[_-]?id|customer|phone|contact|'
    r'address|email|nic|whatsapp|note)',
    re.IGNORECASE,
)


def redact_text(value: str | None) -> str | None:
    """Scrub common secret shapes from free-form messages and stack traces."""
    if value is None:
        return None
    text = str(value)
    text = _BEARER_RE.sub('Bearer ' + REDACTED, text)
    text = _SECRET_KV_RE.sub(lambda m: f'{m.group(1)}={REDACTED}', text)
    text = _EMAIL_RE.sub('[REDACTED_EMAIL]', text)
    return text


def _sanitize(value: Any, key: str | None = None, depth: int = 0) -> Any:
    if depth > 6:
        return '[TRUNCATED]'
    if key is not None and _SENSITIVE_CONTEXT_KEY_RE.search(str(key)):
        return REDACTED
    if isinstance(value, dict):
        return {
            str(k): _sanitize(v, str(k), depth + 1)
            for k, v in value.items()
        }
    if isinstance(value, (list, tuple, set)):
        return [_sanitize(item, None, depth + 1) for item in value]
    if isinstance(value, str):
        return redact_text(value)
    if isinstance(value, (int, float, bool)) or value is None:
        return value
    return redact_text(str(value))


def sanitize_context(context: dict[str, Any] | None) -> dict[str, Any] | None:
    if not context:
        return None
    try:
        cleaned = _sanitize(context)
    except Exception:  # noqa: BLE001 - never let redaction break ingest
        return {'redaction_failed': True}
    try:
        serialized = json.dumps(cleaned, default=str)
    except Exception:  # noqa: BLE001
        return {'redaction_failed': True}
    if len(serialized) > MAX_CONTEXT_JSON:
        keys = list(context.keys())[:50] if isinstance(context, dict) else []
        return {
            'truncated': True,
            'original_bytes': len(serialized),
            'keys': keys,
        }
    return cleaned


def _as_uuid(value: Any) -> uuid.UUID | None:
    if value is None:
        return None
    try:
        return uuid.UUID(str(value))
    except (ValueError, TypeError, AttributeError):
        return None


def _branch_for_user(db: Session, user_id: uuid.UUID | None) -> uuid.UUID | None:
    """Attach the shop's single branch; prefer the authenticated user's branch."""
    if user_id is not None:
        branch_id = db.scalar(select(User.branch_id).where(User.id == user_id))
        if branch_id is not None:
            return branch_id
    return db.scalar(select(Branch.id).order_by(Branch.created_at).limit(1))


def persist_error(
    *,
    source: str,
    severity: str,
    message: str,
    error_type: str | None = None,
    stack_trace: str | None = None,
    context_json: dict[str, Any] | None = None,
    request_id: str | None = None,
    user_id: uuid.UUID | str | None = None,
    occurred_at: datetime | None = None,
) -> None:
    """Insert one error row. Never raises."""
    parsed_user = _as_uuid(user_id)
    try:
        factory = get_session_factory()
        with factory() as db:
            branch_id = _branch_for_user(db, parsed_user)
            row = ErrorLog(
                branch_id=branch_id,
                occurred_at=occurred_at or datetime.now(timezone.utc),
                source=source,
                severity=severity,
                error_type=(redact_text(error_type) or None)[:128] if error_type else None,
                message=(redact_text(message) or 'Unknown error')[:MAX_MESSAGE],
                stack_trace=(redact_text(stack_trace) or None)[:MAX_STACK] if stack_trace else None,
                context_json=sanitize_context(context_json),
                request_id=(request_id or None)[:64] if request_id else None,
                user_id=parsed_user,
                resolved=False,
            )
            db.add(row)
            db.commit()
    except Exception:  # noqa: BLE001 - telemetry must never break the app
        log.warning('error_log_write_failed source=%s severity=%s', source, severity)


def is_database_failure(exc: BaseException) -> bool:
    """A lost DB connection is FATAL for a shop; a code bug is ERROR."""
    if isinstance(exc, OperationalError):
        return True
    try:
        import psycopg

        return isinstance(exc, psycopg.OperationalError)
    except Exception:  # noqa: BLE001
        return False


def record_backend_exception(request, exc: BaseException) -> None:
    """Build the row for an unhandled 500. Caller has already logged it."""
    try:
        request_id = getattr(getattr(request, 'state', None), 'request_id', None) or get_request_id()
        state_user = getattr(getattr(request, 'state', None), 'user_id', None)
        user_id = state_user or get_user_id()
        path = getattr(getattr(request, 'url', None), 'path', None)
        method = getattr(request, 'method', None)
        severity = 'FATAL' if is_database_failure(exc) else 'ERROR'
        stack = ''.join(
            traceback.format_exception(type(exc), exc, exc.__traceback__)
        )
        persist_error(
            source='BACKEND',
            severity=severity,
            error_type=type(exc).__name__,
            message=str(exc) or type(exc).__name__,
            stack_trace=stack,
            context_json={
                'route': path,
                'method': method,
                'status': 500,
                'build_sha': getattr(request.app.state, 'build_sha', None),
            },
            request_id=request_id,
            user_id=user_id,
        )
    except Exception:  # noqa: BLE001 - handler must still return JSON 500
        log.warning('error_log_backend_capture_failed')
