"""System endpoints: server time, per-machine autostart, and update status.

``/system/time`` is public (it only exposes the clock). Everything below it
requires an authenticated user; mutating endpoints additionally require an
admin and the existing re-authentication pattern.
"""
from __future__ import annotations

import logging
import threading
import time
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.deps import current_user, db_session, require_permission
from app.core.time_sync import get_time_status
from app.models.machine_identity import MachineIdentity
from app.models.master import User
from app.models.security import AuditLog
from app.security.reauth import require_admin_reauth
from app.services import machine_prefs, update_checker

router = APIRouter()
log = logging.getLogger("app.system_routes")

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


# --------------------------------------------------------------------------- models


class AutostartIn(BaseModel):
    enabled: bool
    # True when the Tauri desktop shell's autostart plugin already created the
    # current user's Run value; the backend must not write a duplicate.
    client_autostart_handled: bool = False
    admin_password: str | None = Field(default=None, max_length=200)


class AutostartOut(BaseModel):
    enabled: bool
    supported: bool
    platform: str
    machine_role: str
    registry_client_present: bool
    registry_backend_present: bool
    client_command: str | None = None
    backend_command: str | None = None
    # Chunk 30a — SERVER backend is registered through Task Scheduler.
    scheduled_task_present: bool = False
    scheduled_task_name: str | None = None
    backend_autostart_method: str = "schtasks"
    task_user: str | None = None
    client_autostart_handled: bool = False
    stored_enabled: bool
    updated_at: str | None = None
    error: str | None = None


class UpdateStatusOut(BaseModel):
    current_version: str
    latest_version: str | None = None
    update_available: bool
    release_url: str | None = None
    release_notes_excerpt: str | None = None
    checked_at: str | None = None
    error: str | None = None
    from_cache: bool = False
    rate_limited: bool = False
    published_at: str | None = None
    extra: dict[str, Any] = Field(default_factory=dict)


class UpdateCheckIn(BaseModel):
    admin_password: str | None = Field(default=None, max_length=200)


class UpdateCheckOut(UpdateStatusOut):
    pass


# --------------------------------------------------------------------------- helpers


def _machine(db: Session) -> MachineIdentity | None:
    return db.scalar(select(MachineIdentity).limit(1))


def _machine_role(db: Session) -> str:
    machine = _machine(db)
    return (machine.machine_role if machine else "SERVER").upper()


def _audit(
    db: Session,
    *,
    user: User,
    action_type: str,
    entity_id: Any,
    before: dict[str, Any] | None,
    after: dict[str, Any] | None,
) -> None:
    """Audit is required, but an audit insert must not undo a completed action."""
    try:
        db.add(
            AuditLog(
                branch_id=user.branch_id,
                actor_user_id=user.id,
                action_type=action_type,
                entity_type="MACHINE" if action_type.startswith("AUTOSTART") else "SYSTEM_UPDATE",
                entity_id=entity_id,
                timestamp=datetime.now(timezone.utc),
                before_json=before,
                after_json=after,
            )
        )
        db.commit()
    except Exception:  # noqa: BLE001
        db.rollback()
        log.exception("system audit write failed: %s", action_type)


# --------------------------------------------------------------------------- autostart


@router.get("/system/autostart", response_model=AutostartOut, tags=["system"])
def get_autostart(
    user: User = Depends(current_user),
    db: Session = Depends(db_session),
) -> AutostartOut:
    """Per-machine autostart state. Cashiers may read it; only admins may change it."""
    status = machine_prefs.get_autostart_status(_machine_role(db))
    return AutostartOut(**status)


@router.post("/system/autostart", response_model=AutostartOut, tags=["system"])
def set_autostart(
    payload: AutostartIn,
    user: User = Depends(require_permission("ADMIN_PANEL")),
    db: Session = Depends(db_session),
) -> AutostartOut:
    require_admin_reauth(
        user=user,
        password=payload.admin_password,
        db=db,
        action="Windows autostart change",
    )
    machine = _machine(db)
    before = machine_prefs.get_autostart_status(_machine_role(db))
    try:
        status = machine_prefs.set_autostart(
            payload.enabled,
            _machine_role(db),
            client_autostart_handled=payload.client_autostart_handled,
        )
    except machine_prefs.AutostartError as exc:
        raise HTTPException(503, str(exc)) from exc
    _audit(
        db,
        user=user,
        action_type="AUTOSTART_ENABLED" if payload.enabled else "AUTOSTART_DISABLED",
        entity_id=machine.id if machine else None,
        before=before,
        after=status,
    )
    return AutostartOut(**status)


# --------------------------------------------------------------------------- updates


@router.get("/system/update-status", response_model=UpdateStatusOut, tags=["system"])
def get_update_status(user: User = Depends(current_user)) -> UpdateStatusOut:
    """Cached GitHub release status.

    On a CLIENT laptop the frontend routes this path to the SERVER, so every
    cashier sees the same answer for the shop.
    """
    return UpdateStatusOut(**update_checker.get_status())


@router.post("/system/update-check", response_model=UpdateCheckOut, tags=["system"])
def force_update_check(
    payload: UpdateCheckIn,
    user: User = Depends(require_permission("ADMIN_PANEL")),
    db: Session = Depends(db_session),
) -> UpdateCheckOut:
    """Admin-triggered check. Bypasses the six-hour cache; audited."""
    require_admin_reauth(
        user=user,
        password=payload.admin_password,
        db=db,
        action="manual update check",
    )
    before = update_checker.get_cached_status()
    result = update_checker.force_check()
    _audit(
        db,
        user=user,
        action_type="UPDATE_CHECK_MANUAL",
        entity_id=None,
        before=before,
        after=result,
    )
    return UpdateCheckOut(**result)
