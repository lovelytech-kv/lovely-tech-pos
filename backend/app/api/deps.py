from __future__ import annotations
import hashlib, secrets
from datetime import datetime, timedelta, timezone
from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select, update
from sqlalchemy.orm import Session
from app.core.config import settings
from app.core.logging import set_user_id
from app.db.session import get_session_factory
from app.models.auth import UserSession
from app.models.master import User, Permission, RolePermission
from app.models.security import AuditLog
from app.services.session_settings import get_session_settings

bearer = HTTPBearer(auto_error=False)
PERMISSION_CHANGED_DETAIL = "Your permissions changed. Please login again."

def db_session():
    db = get_session_factory()()
    try:
        yield db
    finally:
        db.close()

def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()

def issue_session(db: Session, user: User) -> tuple[str, datetime]:
    now = datetime.now(timezone.utc)
    cfg = get_session_settings(db)
    is_admin = user.role.code.upper() == "ADMIN"
    absolute_hours = cfg['admin_hours'] if is_admin else cfg['cashier_hours']
    # 0 = never expires → far future (100 years)
    expires = now + timedelta(hours=absolute_hours if absolute_hours > 0 else 876000)
    raw = secrets.token_urlsafe(48)
    db.add(UserSession(user_id=user.id, token_hash=token_hash(raw), created_at=now, expires_at=expires, last_seen_at=now))
    return raw, expires

def _revoked_by_permission_change(db: Session, session: UserSession, user: User) -> bool:
    """True when ``session`` was revoked by a permission/role edit.

    The session table intentionally has no extra migration-backed reason
    column, so we compare the exact revocation timestamp with the audit rows
    written by the permission endpoints in the same transaction.
    """
    if session.revoked_at is None:
        return False
    rows = db.execute(
        select(AuditLog.action_type, AuditLog.entity_id, AuditLog.context_json).where(
            AuditLog.timestamp == session.revoked_at,
            AuditLog.action_type.in_(
                ("USER_PERMISSIONS_EDITED", "ROLE_PERMISSIONS_EDITED", "USER_ROLE_CHANGED")
            ),
        )
    ).all()
    for action_type, entity_id, context in rows:
        if action_type in ("USER_PERMISSIONS_EDITED", "USER_ROLE_CHANGED"):
            if entity_id == session.user_id:
                return True
        elif action_type == "ROLE_PERMISSIONS_EDITED":
            if isinstance(context, dict) and str(context.get("role_id")) == str(user.role_id):
                return True
    return False


def current_user(request: Request, credentials: HTTPAuthorizationCredentials = Depends(bearer), db: Session = Depends(db_session)) -> User:
    if credentials is None or credentials.scheme.lower() != "bearer":
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Authentication required")
    now = datetime.now(timezone.utc)
    session = db.scalar(select(UserSession).where(UserSession.token_hash == token_hash(credentials.credentials)))
    if session is None or session.expires_at <= now:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Session expired or revoked")
    user = db.get(User, session.user_id)
    if session.revoked_at is not None:
        if user is not None and _revoked_by_permission_change(db, session, user):
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=PERMISSION_CHANGED_DETAIL)
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Session expired or revoked")
    if user is None or not user.is_active:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="User inactive")
    # Correlation only; never the token or password. Request.state is shared
    # with the ASGI middleware, which emits the access line after the response.
    set_user_id(str(user.id))
    request.state.user_id = str(user.id)

    cfg = get_session_settings(db)
    is_admin = user.role.code.upper() == "ADMIN"
    idle_minutes = cfg['admin_minutes'] if is_admin else cfg['cashier_minutes']
    # Idle check (0 = disabled)
    if idle_minutes > 0 and session.last_seen_at + timedelta(minutes=idle_minutes) <= now:
        session.revoked_at = now
        db.commit()
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Session locked due to inactivity")

    # Absolute expiry is fixed at issue_session() time (created_at + absolute_hours).
    # Never extend expires_at here — that would turn absolute expiry into a sliding window.
    # Single atomic UPDATE: no row lock is held for the duration of the request.
    db.execute(update(UserSession).where(UserSession.id == session.id).values(last_seen_at=now))
    db.commit()

    if user.must_change_password and not request.url.path.endswith(("/auth/change-password", "/auth/logout", "/auth/me")):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="PASSWORD_CHANGE_REQUIRED: change your temporary password first")
    return user

def effective_permission_codes(user: User, db: Session) -> set[str]:
    """Permission codes that apply to ``user`` right now.

    Chunk 42 — a non-NULL ``users.override_permissions`` JSON list replaces the
    role defaults completely for that user (an empty list means no rights).
    NULL keeps the historical role-based behaviour.
    """
    override = user.override_permissions
    if isinstance(override, list):
        return {str(code) for code in override}
    rows = db.scalars(
        select(Permission.code)
        .join(RolePermission, RolePermission.permission_id == Permission.id)
        .where(RolePermission.role_id == user.role_id)
    ).all()
    return set(rows)


def require_permission(code: str):
    def dependency(user: User = Depends(current_user), db: Session = Depends(db_session)) -> User:
        if user.role.code.upper() == "ADMIN":
            return user
        if code not in effective_permission_codes(user, db):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=f"Permission required: {code}")
        return user
    return dependency

def require_any_permission(*codes: str):
    """Allow the request when the user holds at least one of the listed permissions.

    C6 — used by read endpoints so a cashier with a view permission can read
    masters/documents while the corresponding write endpoints stay locked.
    Chunk 42 — per-user overrides are honoured here too.
    """
    def dependency(user: User = Depends(current_user), db: Session = Depends(db_session)) -> User:
        if user.role.code.upper() == "ADMIN":
            return user
        if not effective_permission_codes(user, db).intersection(codes):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=f"Permission required: {' or '.join(codes)}")
        return user
    return dependency