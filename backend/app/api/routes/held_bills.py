"""Held bills API (Chunk 9).

Cashiers can park a POS sale or purchase entry and resume it later.  Holds are
persisted server-side (shared across LAN clients), do not reserve stock, and
are visible only to their owner unless the caller is an Admin.  Cross-branch
access always returns 404.  No endpoint touches stock, FIFO, ledger, sales or
purchases.

Permissions reuse the existing codes: SALE_CREATE for SALE holds and
PURCHASE_ENTRY for PURCHASE holds.  Cleanup reuses the Admin cleanup pattern
(ADMIN_PANEL) from error logs.
"""
from __future__ import annotations

import uuid
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from app.api.deps import current_user, db_session, require_permission
from app.models.master import User
from app.schemas.held_bill import (
    HeldBillCleanupIn,
    HeldBillCleanupOut,
    HeldBillCreateIn,
    HeldBillDeleteOut,
    HeldBillOut,
    HeldBillSummary,
    HeldBillUpdateIn,
)
from app.services import held_bills as service

router = APIRouter(prefix='/held-bills', tags=['held-bills'])

admin_only = require_permission('ADMIN_PANEL')


def _parse_id(value: str) -> uuid.UUID:
    try:
        return uuid.UUID(str(value))
    except (ValueError, TypeError, AttributeError):
        raise HTTPException(404, 'Held bill not found') from None


def _raise_http(exc: service.HeldBillError) -> None:
    if isinstance(exc, service.HeldBillNotFoundError):
        raise HTTPException(404, str(exc)) from None
    if isinstance(exc, service.HeldBillPermissionError):
        raise HTTPException(403, str(exc)) from None
    if isinstance(exc, service.HeldBillConflictError):
        raise HTTPException(409, str(exc)) from None
    raise HTTPException(400, str(exc)) from None


@router.post('', response_model=HeldBillOut, status_code=201)
def create_held_bill(
    payload: HeldBillCreateIn,
    user: User = Depends(current_user),
    db: Session = Depends(db_session),
) -> HeldBillOut:
    try:
        result = service.create_held_bill(
            db, user,
            hold_type=payload.hold_type,
            label=payload.label,
            payload=payload.payload,
            item_count=payload.item_count,
            total_amount=payload.total_amount,
        )
    except service.HeldBillError as exc:
        db.rollback()
        _raise_http(exc)
    return HeldBillOut(**result)


@router.get('', response_model=list[HeldBillSummary])
def list_held_bills(
    hold_type: Literal['SALE', 'PURCHASE'] | None = Query(default=None),
    q: str | None = Query(default=None, max_length=120),
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    user: User = Depends(current_user),
    db: Session = Depends(db_session),
) -> list[HeldBillSummary]:
    try:
        rows = service.list_held_bills(
            db, user,
            hold_type=hold_type,
            q=q,
            limit=limit,
            offset=offset,
        )
    except service.HeldBillError as exc:
        _raise_http(exc)
    return [HeldBillSummary(**row) for row in rows]


@router.post('/cleanup', response_model=HeldBillCleanupOut)
def cleanup_held_bills(
    payload: HeldBillCleanupIn,
    user: User = Depends(admin_only),
    db: Session = Depends(db_session),
) -> HeldBillCleanupOut:
    try:
        deleted = service.cleanup_held_bills(
            db, user, older_than_days=payload.older_than_days
        )
    except service.HeldBillError as exc:
        db.rollback()
        _raise_http(exc)
    return HeldBillCleanupOut(
        deleted=deleted, older_than_days=payload.older_than_days
    )


@router.get('/{hold_id}', response_model=HeldBillOut)
def get_held_bill(
    hold_id: str,
    user: User = Depends(current_user),
    db: Session = Depends(db_session),
) -> HeldBillOut:
    try:
        result = service.get_held_bill(db, user, _parse_id(hold_id))
    except service.HeldBillError as exc:
        _raise_http(exc)
    return HeldBillOut(**result)


@router.put('/{hold_id}', response_model=HeldBillOut)
def update_held_bill(
    hold_id: str,
    payload: HeldBillUpdateIn,
    user: User = Depends(current_user),
    db: Session = Depends(db_session),
) -> HeldBillOut:
    try:
        result = service.update_held_bill(
            db, user, _parse_id(hold_id),
            fields_set=set(payload.model_fields_set),
            label=payload.label,
            payload=payload.payload,
            item_count=payload.item_count,
            total_amount=payload.total_amount,
            version=payload.version,
        )
    except service.HeldBillError as exc:
        db.rollback()
        _raise_http(exc)
    return HeldBillOut(**result)


@router.delete('/{hold_id}', response_model=HeldBillDeleteOut)
def delete_held_bill(
    hold_id: str,
    user: User = Depends(current_user),
    db: Session = Depends(db_session),
) -> HeldBillDeleteOut:
    parsed = _parse_id(hold_id)
    try:
        service.delete_held_bill(db, user, parsed)
    except service.HeldBillError as exc:
        db.rollback()
        _raise_http(exc)
    return HeldBillDeleteOut(deleted=True, id=parsed)


@router.post('/{hold_id}/resume', response_model=HeldBillOut)
def resume_held_bill(
    hold_id: str,
    user: User = Depends(current_user),
    db: Session = Depends(db_session),
) -> HeldBillOut:
    try:
        result = service.resume_held_bill(db, user, _parse_id(hold_id))
    except service.HeldBillError as exc:
        db.rollback()
        _raise_http(exc)
    return HeldBillOut(**result)
