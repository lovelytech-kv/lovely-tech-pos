"""Operational error capture (Chunk 20).

Public ingest
-------------
``POST /system/errors`` is intentionally unauthenticated: a crash on the login
screen must still reach the shop's admin. Abuse is contained by a strict
IP rate limit (30/min) and by accepting only ``FRONTEND`` rows. The HTTP
response returns immediately; redaction, branch attribution, optional user
correlation and the INSERT run in a Starlette background task so a slow DB can
never stall the browser.

Admin console
-------------
Everything under ``/admin/error-logs`` requires ADMIN_PANEL. Resolving (single
or bulk) additionally requires the standard admin re-authentication. Cleanup
only ever deletes rows that are already resolved *and* older than the cutoff;
unresolved errors are never deleted automatically.
"""
from __future__ import annotations

import hashlib
import logging
from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, Request
from sqlalchemy import delete, func, select, update
from sqlalchemy.orm import Session

from app.api.deps import db_session, require_permission
from app.core.error_rate_limit import error_limit
from app.core.logging import get_request_id
from app.models.auth import UserSession
from app.models.error_log import ErrorLog
from app.models.master import User
from app.models.security import AuditLog
from app.schemas.error_log import (
    ErrorIngestIn,
    ErrorIngestOut,
    ErrorLogBulkResolveIn,
    ErrorLogBulkResolveOut,
    ErrorLogCleanupOut,
    ErrorLogListOut,
    ErrorLogOut,
    ErrorLogResolveIn,
    ErrorLogResolveOut,
    ErrorLogStatsOut,
)
from app.security.reauth import require_admin_reauth
from app.services.error_logging import persist_error

router = APIRouter()
log = logging.getLogger('app.error_routes')

admin_only = require_permission('ADMIN_PANEL')


def _client_ip(request: Request) -> str:
    return request.client.host if request.client else 'unknown'


def _user_from_bearer(db: Session, header: str | None) -> User | None:
    """Resolve a live session from an optional Authorization header.

    Never raises: ingest must succeed even for an expired token. The token is
    hashed and discarded; it is never written to the error row or a log line.
    """
    if not header or not header.lower().startswith('bearer '):
        return None
    token = header.split(' ', 1)[1].strip()
    if not token or len(token) > 512:
        return None
    token_hash = hashlib.sha256(token.encode()).hexdigest()
    now = datetime.now(timezone.utc)
    session = db.scalar(
        select(UserSession).where(
            UserSession.token_hash == token_hash,
            UserSession.revoked_at.is_(None),
            UserSession.expires_at > now,
        )
    )
    if session is None:
        return None
    user = db.get(User, session.user_id)
    if user is None or not user.is_active:
        return None
    return user


def _ingest_task(payload: ErrorIngestIn, request_id: str | None, auth_header: str | None) -> None:
    """Background: correlate the user, then write one row (own session)."""
    user_id = None
    try:
        from app.db.session import get_session_factory

        with get_session_factory()() as db:
            user = _user_from_bearer(db, auth_header)
            if user is not None:
                user_id = user.id
    except Exception:  # noqa: BLE001 - attribution is best-effort
        pass
    persist_error(
        source=payload.source,
        severity=payload.severity,
        error_type=payload.error_type,
        message=payload.message,
        stack_trace=payload.stack_trace,
        context_json=payload.context_json,
        request_id=request_id,
        user_id=user_id,
    )


@router.post('/system/errors', response_model=ErrorIngestOut, tags=['system'])
def ingest_error(
    payload: ErrorIngestIn,
    background_tasks: BackgroundTasks,
    request: Request,
) -> ErrorIngestOut:
    """Public, rate-limited error ingestion. Returns before the DB write."""
    ip = _client_ip(request)
    decision = error_limit.check(ip)
    if not decision.allowed:
        raise HTTPException(
            status_code=429,
            detail='Too many error reports. Slow down.',
            headers={'Retry-After': str(decision.retry_after_seconds)},
        )
    error_limit.record(ip)

    background_tasks.add_task(
        _ingest_task,
        payload,
        get_request_id(),
        request.headers.get('authorization'),
    )
    return ErrorIngestOut()


# --------------------------------------------------------------------------- admin


def _user_names(db: Session, rows: list[ErrorLog]) -> dict[Any, str]:
    ids: set[Any] = set()
    for row in rows:
        if row.user_id:
            ids.add(row.user_id)
        if row.resolved_by:
            ids.add(row.resolved_by)
    if not ids:
        return {}
    return {
        user_id: display_name
        for user_id, display_name in db.execute(
            select(User.id, User.display_name).where(User.id.in_(ids))
        ).all()
    }


def _to_out(row: ErrorLog, names: dict[Any, str]) -> ErrorLogOut:
    return ErrorLogOut(
        id=row.id,
        branch_id=row.branch_id,
        occurred_at=row.occurred_at,
        source=row.source,
        severity=row.severity,
        error_type=row.error_type,
        message=row.message,
        stack_trace=row.stack_trace,
        context_json=row.context_json,
        request_id=row.request_id,
        user_id=row.user_id,
        user_display_name=names.get(row.user_id) if row.user_id else None,
        resolved=row.resolved,
        resolved_at=row.resolved_at,
        resolved_by=row.resolved_by,
        resolved_by_name=names.get(row.resolved_by) if row.resolved_by else None,
        resolution_note=row.resolution_note,
    )


@router.get('/admin/error-logs', response_model=ErrorLogListOut, tags=['admin-error-logs'])
def list_error_logs(
    resolved: str = Query(default='false', pattern='^(true|false|all)$'),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    severity: str | None = Query(default=None, pattern='^(ERROR|FATAL|WARN)$'),
    source: str | None = Query(default=None, pattern='^(FRONTEND|BACKEND)$'),
    from_: datetime | None = Query(default=None, alias='from'),
    to: datetime | None = Query(default=None),
    user: User = Depends(admin_only),
    db: Session = Depends(db_session),
) -> ErrorLogListOut:
    filters = []
    if resolved != 'all':
        filters.append(ErrorLog.resolved.is_(resolved == 'true'))
    if severity:
        filters.append(ErrorLog.severity == severity)
    if source:
        filters.append(ErrorLog.source == source)
    if from_ is not None:
        filters.append(ErrorLog.occurred_at >= from_)
    if to is not None:
        # A date-only `to` should include the whole day.
        end = to if (to.hour or to.minute or to.second or to.microsecond) else to + timedelta(days=1)
        filters.append(ErrorLog.occurred_at < end)

    total = db.scalar(select(func.count()).select_from(ErrorLog).where(*filters)) or 0
    rows = list(
        db.scalars(
            select(ErrorLog)
            .where(*filters)
            .order_by(ErrorLog.occurred_at.desc())
            .limit(limit)
            .offset(offset)
        )
    )
    names = _user_names(db, rows)
    return ErrorLogListOut(
        total=total,
        limit=limit,
        offset=offset,
        items=[_to_out(row, names) for row in rows],
    )


@router.get('/admin/error-logs/stats', response_model=ErrorLogStatsOut, tags=['admin-error-logs'])
def error_log_stats(
    user: User = Depends(admin_only),
    db: Session = Depends(db_session),
) -> ErrorLogStatsOut:
    now = datetime.now(timezone.utc)
    unresolved = ErrorLog.resolved.is_(False)

    total_unresolved = db.scalar(
        select(func.count()).select_from(ErrorLog).where(unresolved)
    ) or 0
    last_24h = db.scalar(
        select(func.count()).select_from(ErrorLog).where(
            ErrorLog.occurred_at >= now - timedelta(hours=24)
        )
    ) or 0
    last_7d = db.scalar(
        select(func.count()).select_from(ErrorLog).where(
            ErrorLog.occurred_at >= now - timedelta(days=7)
        )
    ) or 0
    by_source = {
        str(k): int(v)
        for k, v in db.execute(
            select(ErrorLog.source, func.count()).where(unresolved).group_by(ErrorLog.source)
        ).all()
    }
    by_severity = {
        str(k): int(v)
        for k, v in db.execute(
            select(ErrorLog.severity, func.count()).where(unresolved).group_by(ErrorLog.severity)
        ).all()
    }
    return ErrorLogStatsOut(
        total_unresolved=int(total_unresolved),
        last_24h=int(last_24h),
        last_7d=int(last_7d),
        by_source=by_source,
        by_severity=by_severity,
    )


@router.get('/admin/error-logs/{error_id}', response_model=ErrorLogOut, tags=['admin-error-logs'])
def get_error_log(
    error_id: str,
    user: User = Depends(admin_only),
    db: Session = Depends(db_session),
) -> ErrorLogOut:
    row = db.get(ErrorLog, _parse_id(error_id))
    if row is None:
        raise HTTPException(404, 'Error log not found')
    return _to_out(row, _user_names(db, [row]))


@router.post(
    '/admin/error-logs/{error_id}/resolve',
    response_model=ErrorLogResolveOut,
    tags=['admin-error-logs'],
)
def resolve_error_log(
    error_id: str,
    payload: ErrorLogResolveIn,
    user: User = Depends(admin_only),
    db: Session = Depends(db_session),
) -> ErrorLogResolveOut:
    require_admin_reauth(
        user=user,
        password=payload.admin_password,
        db=db,
        action='resolve error log',
    )
    row = db.get(ErrorLog, _parse_id(error_id))
    if row is None:
        raise HTTPException(404, 'Error log not found')
    if row.resolved:
        return ErrorLogResolveOut(
            id=row.id, resolved=True, resolved_at=row.resolved_at, already_resolved=True
        )
    row.resolved = True
    row.resolved_at = datetime.now(timezone.utc)
    row.resolved_by = user.id
    row.resolution_note = payload.resolution_note.strip()
    db.commit()
    db.refresh(row)
    return ErrorLogResolveOut(id=row.id, resolved=True, resolved_at=row.resolved_at)


@router.post(
    '/admin/error-logs/bulk-resolve',
    response_model=ErrorLogBulkResolveOut,
    tags=['admin-error-logs'],
)
def bulk_resolve_error_logs(
    payload: ErrorLogBulkResolveIn,
    user: User = Depends(admin_only),
    db: Session = Depends(db_session),
) -> ErrorLogBulkResolveOut:
    require_admin_reauth(
        user=user,
        password=payload.admin_password,
        db=db,
        action='bulk resolve error logs',
    )
    now = datetime.now(timezone.utc)
    result = db.execute(
        update(ErrorLog)
        .where(ErrorLog.id.in_(payload.ids), ErrorLog.resolved.is_(False))
        .values(
            resolved=True,
            resolved_at=now,
            resolved_by=user.id,
            resolution_note=payload.resolution_note.strip(),
        )
    )
    db.commit()
    return ErrorLogBulkResolveOut(
        requested=len(payload.ids),
        resolved_count=int(result.rowcount or 0),
    )


@router.delete(
    '/admin/error-logs/cleanup',
    response_model=ErrorLogCleanupOut,
    tags=['admin-error-logs'],
)
def cleanup_error_logs(
    older_than_days: int = Query(default=30, ge=1, le=3650),
    user: User = Depends(admin_only),
    db: Session = Depends(db_session),
) -> ErrorLogCleanupOut:
    """Delete only rows that are resolved AND older than the cutoff.

    No admin password is required because the operation can never touch an
    unresolved error. The deletion itself is audited.
    """
    cutoff = datetime.now(timezone.utc) - timedelta(days=older_than_days)
    result = db.execute(
        delete(ErrorLog).where(
            ErrorLog.resolved.is_(True),
            ErrorLog.resolved_at.is_not(None),
            ErrorLog.resolved_at < cutoff,
        )
    )
    deleted = int(result.rowcount or 0)
    try:
        db.add(
            AuditLog(
                branch_id=user.branch_id,
                actor_user_id=user.id,
                action_type='ERROR_LOG_CLEANUP',
                entity_type='ERROR_LOG',
                timestamp=datetime.now(timezone.utc),
                context_json={
                    'deleted': deleted,
                    'older_than_days': older_than_days,
                },
            )
        )
        db.commit()
    except Exception:  # noqa: BLE001 - cleanup succeeded; audit must not undo it
        db.rollback()
        log.warning('error log cleanup audit failed deleted=%s', deleted)
    return ErrorLogCleanupOut(deleted=deleted, older_than_days=older_than_days)


def _parse_id(value: str):
    import uuid as _uuid

    try:
        return _uuid.UUID(value)
    except (ValueError, TypeError, AttributeError):
        raise HTTPException(404, 'Error log not found') from None
