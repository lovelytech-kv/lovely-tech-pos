"""Stock movement audit trail (Chunk 28).

The Stock tab is an audit view: every change to on-hand quantity is one row in
``stock_movements``.  This service turns those rows into an owner-readable
ledger by attaching the item, a human movement label, a reference number
(purchase reference, invoice number, repair number, ...) and the acting user
where the source record carries one.

References are resolved in batches per movement type, so a page of 500 rows
costs a handful of queries instead of one query per row.  Unknown source types
still render with a readable fallback instead of being dropped.
"""
from __future__ import annotations

from collections import defaultdict
from datetime import date, datetime
from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import case, func, or_, select
from sqlalchemy.orm import Session

from app.core.time import local_day_bounds
from app.models.inventory import DamageLossRecord, Purchase, PurchaseLine, StockAdjustment, StockMovement
from app.models.master import Item, User
from app.models.sales import Repair, RepairPart, Return, Sale, SaleLine
from app.models.warranty import WarrantyClaim

MOVEMENT_LABELS = {
    'PURCHASE': 'Purchase In',
    'PURCHASE_PENDING': 'Purchase In',
    'PURCHASE_CORRECTION': 'Purchase Correction',
    'SALE': 'Sale Out',
    'SALE_VOID': 'Sale Void',
    'RETURN': 'Return In',
    'DAMAGE_RETURN': 'Damage Return',
    'REPAIR_PART': 'Repair Part Usage',
    'REPAIR_PART_RETURN': 'Repair Part Return',
    'DAMAGE_LOSS': 'Damage / Loss',
    'DAMAGE_RESTOCK': 'Damage Restock',
    'STOCK_ADJUSTMENT': 'Physical Adjustment',
    'WARRANTY_REPLACEMENT': 'Warranty Replacement',
}

MOVEMENT_TONES = {
    'PURCHASE': 'in',
    'PURCHASE_PENDING': 'in',
    'PURCHASE_CORRECTION': 'adjust',
    'SALE': 'out',
    'SALE_VOID': 'in',
    'RETURN': 'in',
    'DAMAGE_RETURN': 'out',
    'REPAIR_PART': 'out',
    'REPAIR_PART_RETURN': 'in',
    'DAMAGE_LOSS': 'out',
    'DAMAGE_RESTOCK': 'in',
    'STOCK_ADJUSTMENT': 'adjust',
    'WARRANTY_REPLACEMENT': 'in',
}

# A purchase entered without a cost is still the same physical "Purchase In"
# movement as a completed purchase, so the filter folds both source types into
# one dropdown option instead of showing "Purchase In" twice.
PURCHASE_SOURCE_TYPES = ('PURCHASE', 'PURCHASE_PENDING')

MOVEMENT_TYPE_OPTIONS = [
    {'value': key, 'label': label}
    for key, label in MOVEMENT_LABELS.items()
    if key != 'PURCHASE_PENDING'
]


def _conditions(branch_id, date_from: date | None, date_to: date | None, movement_type: str | None, q: str | None):
    conditions = [StockMovement.branch_id == branch_id]
    if date_from is not None:
        conditions.append(StockMovement.occurred_at >= local_day_bounds(date_from)[0])
    if date_to is not None:
        conditions.append(StockMovement.occurred_at < local_day_bounds(date_to)[1])
    if movement_type:
        selected = movement_type.strip().upper()
        if selected == 'PURCHASE':
            conditions.append(StockMovement.source_type.in_(PURCHASE_SOURCE_TYPES))
        else:
            conditions.append(StockMovement.source_type == selected)
    if q and q.strip():
        term = f"%{q.strip()}%"
        conditions.append(or_(Item.item_code.ilike(term), Item.description.ilike(term)))
    return conditions


def _resolve_references(db: Session, rows: list[tuple[StockMovement, Item]]) -> dict[tuple[str, UUID], dict[str, Any]]:
    ids_by_type: dict[str, set[UUID]] = defaultdict(set)
    for movement, _item in rows:
        ids_by_type[movement.source_type].add(movement.source_id)

    resolved: dict[tuple[str, UUID], dict[str, Any]] = {}

    def put(source_type: str, source_id, reference: str | None, user_name: str | None, reason: str | None = None):
        resolved[(source_type, source_id)] = {
            'reference': reference,
            'user': user_name,
            'reason': reason,
        }

    ids = ids_by_type.get('SALE', set()) | ids_by_type.get('SALE_VOID', set())
    if ids:
        data = db.execute(
            select(SaleLine.id, Sale.invoice_no, User.display_name)
            .join(Sale, Sale.id == SaleLine.sale_id)
            .outerjoin(User, User.id == Sale.cashier_id)
            .where(SaleLine.id.in_(ids))
        ).all()
        for line_id, invoice_no, user_name in data:
            for source_type in ('SALE', 'SALE_VOID'):
                put(source_type, line_id, invoice_no, user_name)

    ids = ids_by_type.get('PURCHASE', set()) | ids_by_type.get('PURCHASE_PENDING', set())
    if ids:
        data = db.execute(
            select(Purchase.id, Purchase.reference_no)
            .where(Purchase.id.in_(ids))
        ).all()
        for purchase_id, reference_no in data:
            for source_type in ('PURCHASE', 'PURCHASE_PENDING'):
                put(source_type, purchase_id, reference_no, None)

    ids = ids_by_type.get('PURCHASE_CORRECTION', set())
    if ids:
        data = db.execute(
            select(PurchaseLine.id, Purchase.reference_no)
            .join(Purchase, Purchase.id == PurchaseLine.purchase_id)
            .where(PurchaseLine.id.in_(ids))
        ).all()
        for line_id, reference_no in data:
            put('PURCHASE_CORRECTION', line_id, reference_no, None)

    ids = ids_by_type.get('REPAIR_PART', set())
    if ids:
        data = db.execute(
            select(RepairPart.id, Repair.repair_no, User.display_name)
            .join(Repair, Repair.id == RepairPart.repair_id)
            .outerjoin(User, User.id == Repair.authorized_by)
            .where(RepairPart.id.in_(ids))
        ).all()
        for part_id, repair_no, user_name in data:
            put('REPAIR_PART', part_id, repair_no, user_name)

    ids = ids_by_type.get('REPAIR_PART_RETURN', set())
    if ids:
        data = db.execute(
            select(Repair.id, Repair.repair_no, User.display_name)
            .outerjoin(User, User.id == Repair.authorized_by)
            .where(Repair.id.in_(ids))
        ).all()
        for repair_id, repair_no, user_name in data:
            put('REPAIR_PART_RETURN', repair_id, repair_no, user_name)

    ids = ids_by_type.get('RETURN', set()) | ids_by_type.get('DAMAGE_RETURN', set())
    if ids:
        data = db.execute(
            select(Return.id, Return.return_no, User.display_name)
            .outerjoin(User, User.id == Return.cashier_id)
            .where(Return.id.in_(ids))
        ).all()
        for return_id, return_no, user_name in data:
            for source_type in ('RETURN', 'DAMAGE_RETURN'):
                put(source_type, return_id, return_no, user_name)

    ids = ids_by_type.get('STOCK_ADJUSTMENT', set())
    if ids:
        data = db.execute(
            select(StockAdjustment.id, StockAdjustment.reason, User.display_name)
            .outerjoin(User, User.id == StockAdjustment.approved_by)
            .where(StockAdjustment.id.in_(ids))
        ).all()
        for adjustment_id, reason, user_name in data:
            put('STOCK_ADJUSTMENT', adjustment_id, 'STOCK-ADJ', user_name, reason)

    ids = ids_by_type.get('DAMAGE_LOSS', set()) | ids_by_type.get('DAMAGE_RESTOCK', set())
    if ids:
        data = db.execute(
            select(DamageLossRecord.id, DamageLossRecord.reason, User.display_name)
            .outerjoin(User, User.id == DamageLossRecord.approved_by)
            .where(DamageLossRecord.id.in_(ids))
        ).all()
        for record_id, reason, user_name in data:
            for source_type in ('DAMAGE_LOSS', 'DAMAGE_RESTOCK'):
                put(source_type, record_id, 'DMG-LOSS', user_name, reason)

    ids = ids_by_type.get('WARRANTY_REPLACEMENT', set())
    if ids:
        data = db.execute(
            select(WarrantyClaim.id, WarrantyClaim.claim_no, User.display_name)
            .outerjoin(User, User.id == WarrantyClaim.created_by)
            .where(WarrantyClaim.id.in_(ids))
        ).all()
        for claim_id, claim_no, user_name in data:
            put('WARRANTY_REPLACEMENT', claim_id, claim_no, user_name)

    return resolved


def list_movements(
    db: Session,
    *,
    branch_id,
    date_from: date | None = None,
    date_to: date | None = None,
    movement_type: str | None = None,
    q: str | None = None,
    limit: int = 500,
    offset: int = 0,
) -> dict[str, Any]:
    conditions = _conditions(branch_id, date_from, date_to, movement_type, q)

    total = db.scalar(
        select(func.count())
        .select_from(StockMovement)
        .join(Item, Item.id == StockMovement.item_id)
        .where(*conditions)
    ) or 0

    summary_row = db.execute(
        select(
            func.coalesce(func.sum(case((StockMovement.quantity_delta > 0, StockMovement.quantity_delta), else_=0)), 0),
            func.coalesce(func.sum(case((StockMovement.quantity_delta < 0, -StockMovement.quantity_delta), else_=0)), 0),
        )
        .select_from(StockMovement)
        .join(Item, Item.id == StockMovement.item_id)
        .where(*conditions)
    ).one()
    total_in = Decimal(summary_row[0] or 0)
    total_out = Decimal(summary_row[1] or 0)

    rows = db.execute(
        select(StockMovement, Item)
        .join(Item, Item.id == StockMovement.item_id)
        .where(*conditions)
        .order_by(StockMovement.occurred_at.desc(), StockMovement.id.desc())
        .limit(max(1, min(limit, 2000)))
        .offset(max(0, offset))
    ).all()

    resolved = _resolve_references(db, rows)
    result = []
    for movement, item in rows:
        meta = resolved.get((movement.source_type, movement.source_id), {})
        label = MOVEMENT_LABELS.get(movement.source_type, movement.source_type.replace('_', ' ').title())
        tone = MOVEMENT_TONES.get(movement.source_type, 'adjust')
        reference = meta.get('reference')
        if not reference:
            reference = f"{label} {str(movement.source_id)[:8]}"
        result.append({
            'movement_id': str(movement.id),
            'occurred_at': movement.occurred_at,
            'item_id': str(item.id),
            'item_code': item.item_code,
            'description': item.description,
            'movement_type': movement.source_type,
            'movement_label': label,
            'tone': tone,
            'direction': 'IN' if Decimal(movement.quantity_delta) > 0 else 'OUT',
            'quantity_delta': movement.quantity_delta,
            'reference': reference,
            'user': meta.get('user'),
            'reason': movement.reason or meta.get('reason') or '',
        })

    return {
        'rows': result,
        'total': total,
        'limit': limit,
        'offset': offset,
        'summary': {
            'total_in': total_in,
            'total_out': total_out,
            'net': total_in - total_out,
        },
        'movement_types': MOVEMENT_TYPE_OPTIONS,
    }
