"""Held bill service (Chunk 9).

Pure storage for parked POS sales and purchase entries.  Nothing in this module
touches stock, FIFO lots, ledger entries, sales, purchases or documents.  The
payload is stored verbatim as JSONB; only the minimal top-level contract
(``lines`` is a list of objects) is checked here so future cart fields do not
need a schema migration.
"""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.api.deps import effective_permission_codes
from app.models.held_bill import HeldBill
from app.models.master import User
from app.models.security import AuditLog

SALE = 'SALE'
PURCHASE = 'PURCHASE'
HOLD_TYPES = (SALE, PURCHASE)

# The existing POS sale permission is SALE_CREATE (the seed has no POS_CREATE
# row; no new permission is introduced by Chunk 9). POS_CREATE is honoured as
# an alias only for per-user override lists so older docs/tests that name it
# still work without adding a permission row or changing any role seed.
HOLD_PERMISSION_CODES = {
    SALE: ('SALE_CREATE', 'POS_CREATE'),
    PURCHASE: ('PURCHASE_ENTRY',),
}
HOLD_PERMISSION = {SALE: 'SALE_CREATE', PURCHASE: 'PURCHASE_ENTRY'}


class HeldBillError(Exception):
    """Base service error mapped to an HTTP response by the route layer."""


class HeldBillValidationError(HeldBillError):
    pass


class HeldBillPermissionError(HeldBillError):
    pass


class HeldBillNotFoundError(HeldBillError):
    pass


class HeldBillConflictError(HeldBillError):
    pass


def _is_admin(user: User) -> bool:
    return getattr(getattr(user, 'role', None), 'code', '').upper() == 'ADMIN'


def _validate_hold_type(hold_type: str) -> str:
    value = str(hold_type or '').upper()
    if value not in HOLD_TYPES:
        raise HeldBillValidationError('hold_type must be SALE or PURCHASE')
    return value


def _validate_payload(payload: Any) -> dict:
    if not isinstance(payload, dict):
        raise HeldBillValidationError('payload must be a JSON object')
    lines = payload.get('lines')
    if not isinstance(lines, list):
        raise HeldBillValidationError('payload.lines must be a list')
    if any(not isinstance(line, dict) for line in lines):
        raise HeldBillValidationError('payload.lines entries must be objects')
    return payload


def _normalise_label(label: str | None) -> str | None:
    if label is None:
        return None
    text = str(label).strip()
    if not text:
        return None
    if len(text) > 120:
        raise HeldBillValidationError('label must be 120 characters or fewer')
    return text


def _allowed_codes(hold_type: str) -> tuple[str, ...]:
    return HOLD_PERMISSION_CODES.get(hold_type, (HOLD_PERMISSION.get(hold_type, ''),))


def require_permission_for_type(db: Session, user: User, hold_type: str, *, all_permissions: bool = False) -> None:
    if _is_admin(user):
        return
    codes = effective_permission_codes(user, db)
    if all_permissions:
        if not any(any(code in codes for code in _allowed_codes(t)) for t in HOLD_TYPES):
            raise HeldBillPermissionError('Permission required: SALE_CREATE or PURCHASE_ENTRY')
        return
    if not any(code in codes for code in _allowed_codes(hold_type)):
        raise HeldBillPermissionError(f'Permission required: {HOLD_PERMISSION[hold_type]}')


def _cashier_name(db: Session, cashier_id: uuid.UUID) -> str:
    user = db.get(User, cashier_id)
    if user is None:
        return 'Unknown'
    return user.display_name or user.username or str(cashier_id)


def _summary(row: HeldBill, cashier_name: str) -> dict:
    return {
        'id': row.id,
        'hold_type': row.hold_type,
        'label': row.label,
        'item_count': row.item_count,
        'total_amount': row.total_amount,
        'created_at': row.created_at,
        'updated_at': row.updated_at,
        'cashier_id': row.cashier_id,
        'cashier_name': cashier_name,
    }


def _out(row: HeldBill, cashier_name: str) -> dict:
    data = _summary(row, cashier_name)
    data.update({
        'branch_id': row.branch_id,
        'version': row.version,
        'payload': row.payload,
    })
    return data


def _scoped_query(user: User, *, for_update: bool = False):
    stmt = select(HeldBill).where(HeldBill.branch_id == user.branch_id)
    if not _is_admin(user):
        stmt = stmt.where(HeldBill.cashier_id == user.id)
    if for_update:
        stmt = stmt.with_for_update()
    return stmt


def _get_scoped(db: Session, user: User, hold_id: uuid.UUID, *, for_update: bool = False) -> HeldBill:
    stmt = _scoped_query(user, for_update=for_update).where(HeldBill.id == hold_id)
    row = db.scalar(stmt)
    if row is None:
        raise HeldBillNotFoundError('Held bill not found')
    return row


def _audit(
    db: Session,
    user: User,
    action_type: str,
    entity_id: uuid.UUID,
    *,
    context: dict | None = None,
    before: dict | None = None,
    after: dict | None = None,
) -> None:
    db.add(AuditLog(
        branch_id=user.branch_id,
        actor_user_id=user.id,
        action_type=action_type,
        entity_type='HELD_BILL',
        entity_id=entity_id,
        timestamp=datetime.now(timezone.utc),
        before_json=before,
        after_json=after,
        context_json=context,
    ))


def create_held_bill(
    db: Session,
    user: User,
    *,
    hold_type: str,
    label: str | None,
    payload: dict,
    item_count: int,
    total_amount: Decimal | None,
) -> dict:
    hold_type = _validate_hold_type(hold_type)
    require_permission_for_type(db, user, hold_type)
    payload = _validate_payload(payload)
    if item_count < 0:
        raise HeldBillValidationError('item_count must be 0 or more')
    if total_amount is not None and total_amount < 0:
        raise HeldBillValidationError('total_amount must be 0 or more')
    clean_label = _normalise_label(label)
    row = HeldBill(
        branch_id=user.branch_id,
        cashier_id=user.id,
        hold_type=hold_type,
        label=clean_label,
        payload=payload,
        item_count=int(item_count),
        total_amount=total_amount,
        version=1,
    )
    db.add(row)
    db.flush()
    _audit(
        db, user, 'HELD_BILL_CREATED', row.id,
        context={
            'hold_type': hold_type,
            'label': clean_label,
            'item_count': int(item_count),
            'total_amount': str(total_amount) if total_amount is not None else None,
        },
    )
    db.commit()
    return _out(row, _cashier_name(db, row.cashier_id))


def list_held_bills(
    db: Session,
    user: User,
    *,
    hold_type: str | None = None,
    q: str | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[dict]:
    admin = _is_admin(user)
    if hold_type:
        hold_type = _validate_hold_type(hold_type)
        require_permission_for_type(db, user, hold_type)
        types = [hold_type]
    elif admin:
        types = list(HOLD_TYPES)
    else:
        require_permission_for_type(db, user, SALE, all_permissions=True)
        codes = effective_permission_codes(user, db)
        types = [t for t in HOLD_TYPES if any(code in codes for code in _allowed_codes(t))]
        if not types:
            raise HeldBillPermissionError('Permission required: SALE_CREATE or PURCHASE_ENTRY')

    stmt = select(HeldBill).where(
        HeldBill.branch_id == user.branch_id,
        HeldBill.hold_type.in_(types),
    )
    if not admin:
        stmt = stmt.where(HeldBill.cashier_id == user.id)
    term = (q or '').strip()
    if term:
        escaped = term.replace('\\', '\\\\').replace('%', '\\%').replace('_', '\\_')
        stmt = stmt.where(HeldBill.label.ilike(f'%{escaped}%', escape='\\'))
    stmt = stmt.order_by(HeldBill.created_at.desc(), HeldBill.id.desc())
    stmt = stmt.limit(max(1, min(int(limit), 500))).offset(max(0, int(offset)))
    rows = db.scalars(stmt).all()

    names: dict[uuid.UUID, str] = {}
    cashier_ids = {r.cashier_id for r in rows}
    if cashier_ids:
        for uid, display_name, username in db.execute(
            select(User.id, User.display_name, User.username).where(User.id.in_(cashier_ids))
        ).all():
            names[uid] = display_name or username or str(uid)
    return [_summary(r, names.get(r.cashier_id, 'Unknown')) for r in rows]


def get_held_bill(db: Session, user: User, hold_id: uuid.UUID) -> dict:
    row = _get_scoped(db, user, hold_id)
    require_permission_for_type(db, user, row.hold_type)
    return _out(row, _cashier_name(db, row.cashier_id))


def update_held_bill(
    db: Session,
    user: User,
    hold_id: uuid.UUID,
    *,
    fields_set: set[str],
    label: str | None,
    payload: dict | None,
    item_count: int | None,
    total_amount: Decimal | None,
    version: int,
) -> dict:
    row = _get_scoped(db, user, hold_id, for_update=True)
    require_permission_for_type(db, user, row.hold_type)
    if row.version != version:
        raise HeldBillConflictError('Held bill changed; reload before editing')
    before = {
        'label': row.label,
        'item_count': row.item_count,
        'total_amount': str(row.total_amount) if row.total_amount is not None else None,
        'version': row.version,
    }
    if 'label' in fields_set:
        row.label = _normalise_label(label)
    if 'payload' in fields_set:
        if payload is None:
            raise HeldBillValidationError('payload must be a JSON object')
        row.payload = _validate_payload(payload)
    if 'item_count' in fields_set:
        if item_count is None or item_count < 0:
            raise HeldBillValidationError('item_count must be 0 or more')
        row.item_count = int(item_count)
    if 'total_amount' in fields_set:
        if total_amount is not None and total_amount < 0:
            raise HeldBillValidationError('total_amount must be 0 or more')
        row.total_amount = total_amount
    row.version += 1
    row.updated_at = datetime.now(timezone.utc)
    after = {
        'label': row.label,
        'item_count': row.item_count,
        'total_amount': str(row.total_amount) if row.total_amount is not None else None,
        'version': row.version,
    }
    _audit(db, user, 'HELD_BILL_UPDATED', row.id, before=before, after=after)
    db.commit()
    return _out(row, _cashier_name(db, row.cashier_id))


def delete_held_bill(db: Session, user: User, hold_id: uuid.UUID) -> None:
    row = _get_scoped(db, user, hold_id, for_update=True)
    require_permission_for_type(db, user, row.hold_type)
    _audit(
        db, user, 'HELD_BILL_DELETED', row.id,
        context={
            'hold_type': row.hold_type,
            'label': row.label,
            'item_count': row.item_count,
        },
    )
    db.delete(row)
    db.commit()


def resume_held_bill(db: Session, user: User, hold_id: uuid.UUID) -> dict:
    """Return the payload and delete the hold atomically in one transaction."""
    row = _get_scoped(db, user, hold_id, for_update=True)
    require_permission_for_type(db, user, row.hold_type)
    cashier_name = _cashier_name(db, row.cashier_id)
    out = _out(row, cashier_name)
    _audit(
        db, user, 'HELD_BILL_RESUMED', row.id,
        context={
            'hold_type': row.hold_type,
            'label': row.label,
            'item_count': row.item_count,
        },
    )
    db.delete(row)
    # Single commit: the payload is only returned if the delete commits.
    db.commit()
    return out


def cleanup_held_bills(db: Session, user: User, *, older_than_days: int) -> int:
    if older_than_days < 1 or older_than_days > 3650:
        raise HeldBillValidationError('older_than_days must be between 1 and 3650')
    cutoff = datetime.now(timezone.utc) - timedelta(days=int(older_than_days))
    result = db.execute(
        delete(HeldBill).where(
            HeldBill.branch_id == user.branch_id,
            HeldBill.created_at < cutoff,
        )
    )
    deleted = int(result.rowcount or 0)
    db.add(AuditLog(
        branch_id=user.branch_id,
        actor_user_id=user.id,
        action_type='HELD_BILLS_CLEANED',
        entity_type='HELD_BILL',
        entity_id=None,
        timestamp=datetime.now(timezone.utc),
        context_json={'deleted': deleted, 'older_than_days': int(older_than_days)},
    ))
    db.commit()
    return deleted
