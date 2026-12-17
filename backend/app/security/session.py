"""Session invalidation helpers.

Permission changes (role grants or per-user overrides) must not leave a user
holding a stale permission snapshot.  Revoking every active session for the
affected user forces a fresh login, which rebuilds the frontend permission
cache from ``GET /permissions/mine``.
"""
from __future__ import annotations

from datetime import datetime, timezone

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.models.auth import UserSession
from app.models.master import User


def invalidate_user_sessions(db: Session, user_id, *, now: datetime | None = None) -> int:
    """Revoke every active session belonging to ``user_id``.

    Returns the number of sessions revoked.  The caller owns the transaction
    so the revocation commits atomically with the permission change and audit
    entry.
    """
    at = now or datetime.now(timezone.utc)
    result = db.execute(
        update(UserSession)
        .where(UserSession.user_id == user_id, UserSession.revoked_at.is_(None))
        .values(revoked_at=at)
    )
    return int(result.rowcount or 0)


def invalidate_role_sessions(db: Session, role_id, *, now: datetime | None = None) -> int:
    """Revoke active sessions for every user that currently has ``role_id``."""
    at = now or datetime.now(timezone.utc)
    user_ids = select(User.id).where(User.role_id == role_id)
    result = db.execute(
        update(UserSession)
        .where(
            UserSession.user_id.in_(user_ids),
            UserSession.revoked_at.is_(None),
        )
        .values(revoked_at=at)
    )
    return int(result.rowcount or 0)


# Backwards-friendly aliases for callers that think in terms of "logout all".
revoke_user_sessions = invalidate_user_sessions
revoke_role_sessions = invalidate_role_sessions
