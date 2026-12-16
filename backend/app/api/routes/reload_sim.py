"""Chunk 7a - Reload & SIM backend API.

Tabs/data are server-side permission gated:
* ``RELOAD_SIM_VIEW``  - view tab and create entries (cashier default)
* ``RELOAD_SIM_EDIT``  - edit entries and view profit (admin default)
* ``RELOAD_SIM_BRAND_MANAGE`` - manage brands (admin default)

Admin bypasses the permission dependency through ``require_permission`` as
elsewhere in the app.  Reload/SIM never post ``ledger_entries``; Day End
expected cash queries these tables directly.
"""
from __future__ import annotations

import uuid
from datetime import date, datetime, timezone
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, joinedload

from app.api.deps import (
    db_session,
    effective_permission_codes,
    require_permission,
)
from app.core.time import today_local
from app.models.master import User
from app.models.reload_sim import (
    ReloadCustomerSale,
    ReloadSimBrand,
    ReloadTopup,
    SimBuy,
    SimSale,
)
from app.models.security import AuditLog
from app.services.reload_sim import (
    build_reload_dashboard,
    build_sim_dashboard,
    money,
    wallet_balances,
)

router = APIRouter(prefix="/reload-sim", tags=["reload-sim"])

CENT = Decimal("0.01")
ZERO = Decimal("0")


# ---------------------------------------------------------------------------
# Shared validation / audit / permission helpers
# ---------------------------------------------------------------------------
def _can_view_profit(user: User, db: Session) -> bool:
    if user.role.code.upper() == "ADMIN":
        return True
    return "RELOAD_SIM_EDIT" in effective_permission_codes(user, db)


def _can_manage_brands(user: User, db: Session) -> bool:
    if user.role.code.upper() == "ADMIN":
        return True
    return "RELOAD_SIM_BRAND_MANAGE" in effective_permission_codes(user, db)


def _parse_uuid(value, *, status: int = 400, label: str = "Record") -> uuid.UUID:
    try:
        return uuid.UUID(str(value))
    except (ValueError, TypeError, AttributeError):
        raise HTTPException(status, f"{label} not found")


def _parse_decimal(value, field: str) -> Decimal:
    if value is None or isinstance(value, bool):
        raise HTTPException(400, f"{field} is required")
    try:
        parsed = Decimal(str(value).strip())
    except (InvalidOperation, ValueError, TypeError):
        raise HTTPException(400, f"{field} must be a number")
    if not parsed.is_finite():
        raise HTTPException(400, f"{field} must be a number")
    return parsed.quantize(CENT, rounding=ROUND_HALF_UP)


def _parse_positive_money(value, field: str) -> Decimal:
    parsed = _parse_decimal(value, field)
    if parsed <= ZERO:
        raise HTTPException(400, f"{field} must be greater than 0")
    return parsed


def _parse_profit_percent(value) -> Decimal | None:
    if value is None:
        return None
    parsed = _parse_decimal(value, "reload_profit_percent")
    if parsed < ZERO or parsed > Decimal("100"):
        raise HTTPException(400, "reload_profit_percent must be between 0 and 100")
    return parsed


def _parse_positive_int(value, field: str) -> int:
    if value is None or isinstance(value, bool):
        raise HTTPException(400, f"{field} must be a positive integer")
    if isinstance(value, int):
        parsed = value
    elif isinstance(value, float):
        if not value.is_integer():
            raise HTTPException(400, f"{field} must be a positive integer")
        parsed = int(value)
    elif isinstance(value, str):
        raw = value.strip()
        if not raw or not raw.isdigit():
            raise HTTPException(400, f"{field} must be a positive integer")
        parsed = int(raw)
    else:
        raise HTTPException(400, f"{field} must be a positive integer")
    if parsed <= 0:
        raise HTTPException(400, f"{field} must be greater than 0")
    return parsed


def _parse_version(value) -> int:
    if value is None or isinstance(value, bool):
        raise HTTPException(409, "Version is required; reload the record")
    if isinstance(value, int):
        return value
    if isinstance(value, str) and value.strip().isdigit():
        return int(value.strip())
    raise HTTPException(400, "Version must be an integer")


def _parse_business_date(value, *, default_today: bool) -> date:
    if value is None or (isinstance(value, str) and not value.strip()):
        if default_today:
            return today_local()
        raise HTTPException(400, "business_date is required")
    if isinstance(value, date) and not isinstance(value, datetime):
        return value
    try:
        return date.fromisoformat(str(value).strip())
    except (ValueError, TypeError):
        raise HTTPException(400, "business_date must be YYYY-MM-DD")


def _parse_choice(value, field: str, allowed: set[str]) -> str:
    if not isinstance(value, str):
        raise HTTPException(400, f"{field} is invalid")
    normalized = value.strip().upper()
    if normalized not in allowed:
        raise HTTPException(400, f"{field} must be one of: {', '.join(sorted(allowed))}")
    return normalized


def _parse_bool(value, field: str) -> bool:
    if not isinstance(value, bool):
        raise HTTPException(400, f"{field} must be a boolean")
    return value


def _parse_notes(value) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str):
        raise HTTPException(400, "notes must be text")
    return value.strip() or None


def _parse_name(value) -> str:
    if not isinstance(value, str):
        raise HTTPException(400, "Brand name is required")
    name = value.strip()
    if not name:
        raise HTTPException(400, "Brand name is required")
    if len(name) > 100:
        raise HTTPException(400, "Brand name is too long (max 100 characters)")
    return name


def _active_brand(db: Session, raw_brand_id) -> ReloadSimBrand:
    if raw_brand_id is None or str(raw_brand_id).strip() == "":
        raise HTTPException(400, "brand_id is required")
    brand_id = _parse_uuid(raw_brand_id, status=400, label="Brand")
    brand = db.get(ReloadSimBrand, brand_id)
    if brand is None:
        raise HTTPException(400, "Brand not found")
    if not brand.is_active:
        raise HTTPException(400, "Brand is inactive")
    return brand


def _audit(
    db: Session,
    user: User,
    action_type: str,
    entity_type: str,
    entity_id: uuid.UUID,
    *,
    before: dict | None = None,
    after: dict | None = None,
) -> None:
    db.add(
        AuditLog(
            branch_id=user.branch_id,
            actor_user_id=user.id,
            action_type=action_type,
            entity_type=entity_type,
            entity_id=entity_id,
            timestamp=datetime.now(timezone.utc),
            before_json=before,
            after_json=after,
            source_transaction_id=entity_id,
        )
    )


def _brand_out(row: ReloadSimBrand, *, include_profit: bool) -> dict:
    out = {
        "id": str(row.id),
        "name": row.name,
        "is_active": row.is_active,
        "created_at": row.created_at,
        "updated_at": row.updated_at,
    }
    if include_profit:
        out["reload_profit_percent"] = row.reload_profit_percent
    return out


def _brand_audit(row: ReloadSimBrand) -> dict:
    return {
        "name": row.name,
        "is_active": row.is_active,
        "reload_profit_percent": str(row.reload_profit_percent)
        if row.reload_profit_percent is not None
        else None,
    }


def _topup_audit(row: ReloadTopup) -> dict:
    return {
        "branch_id": str(row.branch_id),
        "brand_id": str(row.brand_id),
        "amount": str(row.amount),
        "source": row.source,
        "business_date": row.business_date.isoformat(),
        "notes": row.notes,
        "version": row.version,
    }


def _customer_sale_audit(row: ReloadCustomerSale) -> dict:
    return {
        "branch_id": str(row.branch_id),
        "brand_id": str(row.brand_id),
        "payment_method": row.payment_method,
        "amount": str(row.amount),
        "business_date": row.business_date.isoformat(),
        "notes": row.notes,
        "version": row.version,
    }


def _sim_buy_audit(row: SimBuy) -> dict:
    return {
        "branch_id": str(row.branch_id),
        "brand_id": str(row.brand_id),
        "unit_buy_price": str(row.unit_buy_price),
        "quantity": row.quantity,
        "total_cost": str(row.total_cost),
        "drawer_effect": row.drawer_effect,
        "business_date": row.business_date.isoformat(),
        "notes": row.notes,
        "version": row.version,
    }


def _sim_sale_audit(row: SimSale) -> dict:
    return {
        "branch_id": str(row.branch_id),
        "brand_id": str(row.brand_id),
        "unit_sale_price": str(row.unit_sale_price),
        "quantity": row.quantity,
        "total_amount": str(row.total_amount),
        "payment_method": row.payment_method,
        "business_date": row.business_date.isoformat(),
        "notes": row.notes,
        "version": row.version,
    }


def _out_topup(row: ReloadTopup, brand_name: str | None) -> dict:
    return {
        "id": str(row.id),
        "branch_id": str(row.branch_id),
        "brand_id": str(row.brand_id),
        "brand_name": brand_name,
        "amount": row.amount,
        "source": row.source,
        "business_date": row.business_date,
        "notes": row.notes,
        "created_by": str(row.created_by),
        "updated_by": str(row.updated_by) if row.updated_by else None,
        "created_at": row.created_at,
        "updated_at": row.updated_at,
        "version": row.version,
    }


def _out_customer_sale(row: ReloadCustomerSale, brand_name: str | None) -> dict:
    return {
        "id": str(row.id),
        "branch_id": str(row.branch_id),
        "brand_id": str(row.brand_id),
        "brand_name": brand_name,
        "payment_method": row.payment_method,
        "amount": row.amount,
        "business_date": row.business_date,
        "notes": row.notes,
        "created_by": str(row.created_by),
        "updated_by": str(row.updated_by) if row.updated_by else None,
        "created_at": row.created_at,
        "updated_at": row.updated_at,
        "version": row.version,
    }


def _out_sim_buy(row: SimBuy, brand_name: str | None) -> dict:
    return {
        "id": str(row.id),
        "branch_id": str(row.branch_id),
        "brand_id": str(row.brand_id),
        "brand_name": brand_name,
        "unit_buy_price": row.unit_buy_price,
        "quantity": row.quantity,
        "total_cost": row.total_cost,
        "drawer_effect": row.drawer_effect,
        "business_date": row.business_date,
        "notes": row.notes,
        "created_by": str(row.created_by),
        "updated_by": str(row.updated_by) if row.updated_by else None,
        "created_at": row.created_at,
        "updated_at": row.updated_at,
        "version": row.version,
    }


def _out_sim_sale(row: SimSale, brand_name: str | None) -> dict:
    return {
        "id": str(row.id),
        "branch_id": str(row.branch_id),
        "brand_id": str(row.brand_id),
        "brand_name": brand_name,
        "unit_sale_price": row.unit_sale_price,
        "quantity": row.quantity,
        "total_amount": row.total_amount,
        "payment_method": row.payment_method,
        "business_date": row.business_date,
        "notes": row.notes,
        "created_by": str(row.created_by),
        "updated_by": str(row.updated_by) if row.updated_by else None,
        "created_at": row.created_at,
        "updated_at": row.updated_at,
        "version": row.version,
    }


def _parse_optional_uuid_filter(value: str | None, label: str) -> uuid.UUID | None:
    if value is None or str(value).strip() == "":
        return None
    return _parse_uuid(value, status=400, label=label)


def _validate_date_range(date_from: date | None, date_to: date | None) -> None:
    if date_from and date_to and date_to < date_from:
        raise HTTPException(400, "End date cannot be before start date")


def _apply_date_filters(stmt, model, date_from, date_to, brand_id):
    if date_from is not None:
        stmt = stmt.where(model.business_date >= date_from)
    if date_to is not None:
        stmt = stmt.where(model.business_date <= date_to)
    if brand_id is not None:
        stmt = stmt.where(model.brand_id == brand_id)
    return stmt


# ---------------------------------------------------------------------------
# Part C - Brands
# ---------------------------------------------------------------------------
@router.get("/brands")
def list_reload_sim_brands(
    q: str = "",
    include_inactive: bool = False,
    user: User = Depends(require_permission("RELOAD_SIM_VIEW")),
    db: Session = Depends(db_session),
):
    include_profit = _can_view_profit(user, db)
    can_manage = _can_manage_brands(user, db)
    if not can_manage:
        include_inactive = False
    stmt = select(ReloadSimBrand)
    if not include_inactive:
        stmt = stmt.where(ReloadSimBrand.is_active.is_(True))
    term = q.strip().lower()
    if term:
        stmt = stmt.where(func.lower(ReloadSimBrand.name).contains(term))
    rows = db.scalars(
        stmt.order_by(func.lower(ReloadSimBrand.name), ReloadSimBrand.name)
    ).all()
    return [_brand_out(row, include_profit=include_profit) for row in rows]


@router.post("/brands")
def create_reload_sim_brand(
    payload: dict,
    user: User = Depends(require_permission("RELOAD_SIM_BRAND_MANAGE")),
    db: Session = Depends(db_session),
):
    name = _parse_name(payload.get("name"))
    is_active = True
    if "is_active" in payload:
        is_active = _parse_bool(payload.get("is_active"), "is_active")
    percent = _parse_profit_percent(payload.get("reload_profit_percent"))
    duplicate = db.scalar(
        select(ReloadSimBrand.id).where(func.lower(ReloadSimBrand.name) == name.lower())
    )
    if duplicate:
        raise HTTPException(409, "Brand already exists")
    row = ReloadSimBrand(
        name=name,
        is_active=is_active,
        reload_profit_percent=percent,
    )
    db.add(row)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Brand already exists")
    _audit(
        db,
        user,
        "RELOAD_SIM_BRAND_CREATED",
        "RELOAD_SIM_BRAND",
        row.id,
        after=_brand_audit(row),
    )
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Brand already exists")
    db.refresh(row)
    return _brand_out(row, include_profit=True)


@router.put("/brands/{brand_id}")
def update_reload_sim_brand(
    brand_id: str,
    payload: dict,
    user: User = Depends(require_permission("RELOAD_SIM_BRAND_MANAGE")),
    db: Session = Depends(db_session),
):
    row = db.scalar(
        select(ReloadSimBrand)
        .where(ReloadSimBrand.id == _parse_uuid(brand_id, status=404, label="Brand"))
        .with_for_update()
    )
    if row is None:
        raise HTTPException(404, "Brand not found")

    new_name = row.name
    if "name" in payload:
        new_name = _parse_name(payload.get("name"))
        if new_name.lower() != row.name.lower():
            duplicate = db.scalar(
                select(ReloadSimBrand.id).where(
                    func.lower(ReloadSimBrand.name) == new_name.lower(),
                    ReloadSimBrand.id != row.id,
                )
            )
            if duplicate:
                raise HTTPException(409, "Brand already exists")

    new_active = row.is_active
    if "is_active" in payload:
        new_active = _parse_bool(payload.get("is_active"), "is_active")

    new_percent = row.reload_profit_percent
    if "reload_profit_percent" in payload:
        new_percent = _parse_profit_percent(payload.get("reload_profit_percent"))

    before = _brand_audit(row)
    changed = (
        new_name != row.name
        or new_active != row.is_active
        or new_percent != row.reload_profit_percent
    )
    if not changed:
        return _brand_out(row, include_profit=True)

    row.name = new_name
    row.is_active = new_active
    row.reload_profit_percent = new_percent
    row.updated_at = datetime.now(timezone.utc)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Brand already exists")
    _audit(
        db,
        user,
        "RELOAD_SIM_BRAND_UPDATED",
        "RELOAD_SIM_BRAND",
        row.id,
        before=before,
        after=_brand_audit(row),
    )
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Brand already exists")
    db.refresh(row)
    return _brand_out(row, include_profit=True)


@router.delete("/brands/{brand_id}")
def delete_reload_sim_brand(
    brand_id: str,
    user: User = Depends(require_permission("RELOAD_SIM_BRAND_MANAGE")),
    db: Session = Depends(db_session),
):
    row = db.scalar(
        select(ReloadSimBrand)
        .where(ReloadSimBrand.id == _parse_uuid(brand_id, status=404, label="Brand"))
        .with_for_update()
    )
    if row is None:
        raise HTTPException(404, "Brand not found")

    refs = (
        int(db.scalar(select(func.count(ReloadTopup.id)).where(ReloadTopup.brand_id == row.id)) or 0)
        + int(
            db.scalar(
                select(func.count(ReloadCustomerSale.id)).where(
                    ReloadCustomerSale.brand_id == row.id
                )
            )
            or 0
        )
        + int(db.scalar(select(func.count(SimBuy.id)).where(SimBuy.brand_id == row.id)) or 0)
        + int(db.scalar(select(func.count(SimSale.id)).where(SimSale.brand_id == row.id)) or 0)
    )
    if refs:
        raise HTTPException(
            409,
            "Cannot delete brand: it is referenced by reload/SIM entries. Deactivate it instead.",
        )
    row_id = row.id
    before = _brand_audit(row)
    _audit(
        db,
        user,
        "RELOAD_SIM_BRAND_DELETED",
        "RELOAD_SIM_BRAND",
        row_id,
        before=before,
    )
    db.delete(row)
    db.commit()
    return {"id": str(row_id), "deleted": True}


# ---------------------------------------------------------------------------
# Part D - Reload topups
# ---------------------------------------------------------------------------
@router.get("/topups")
def list_topups(
    date_from: date | None = None,
    date_to: date | None = None,
    brand_id: str | None = None,
    limit: int = Query(default=200, ge=1, le=1000),
    offset: int = Query(default=0, ge=0),
    user: User = Depends(require_permission("RELOAD_SIM_VIEW")),
    db: Session = Depends(db_session),
):
    _validate_date_range(date_from, date_to)
    brand_uuid = _parse_optional_uuid_filter(brand_id, "Brand")
    stmt = select(ReloadTopup).options(joinedload(ReloadTopup.brand))
    stmt = _apply_date_filters(stmt, ReloadTopup, date_from, date_to, brand_uuid)
    stmt = stmt.where(ReloadTopup.branch_id == user.branch_id)
    stmt = (
        stmt.order_by(
            ReloadTopup.business_date.desc(),
            ReloadTopup.created_at.desc(),
            ReloadTopup.id.desc(),
        )
        .offset(offset)
        .limit(limit)
    )
    rows = db.scalars(stmt).all()
    return [_out_topup(row, row.brand.name if row.brand else None) for row in rows]


@router.get("/topups/{topup_id}")
def get_topup(
    topup_id: str,
    user: User = Depends(require_permission("RELOAD_SIM_VIEW")),
    db: Session = Depends(db_session),
):
    row = db.scalar(
        select(ReloadTopup)
        .options(joinedload(ReloadTopup.brand))
        .where(
            ReloadTopup.id == _parse_uuid(topup_id, status=404, label="Top-up"),
            ReloadTopup.branch_id == user.branch_id,
        )
    )
    if row is None:
        raise HTTPException(404, "Top-up not found")
    return _out_topup(row, row.brand.name if row.brand else None)


@router.post("/topups", status_code=201)
def create_topup(
    payload: dict,
    user: User = Depends(require_permission("RELOAD_SIM_VIEW")),
    db: Session = Depends(db_session),
):
    brand = _active_brand(db, payload.get("brand_id"))
    amount = _parse_positive_money(payload.get("amount"), "Amount")
    source = _parse_choice(payload.get("source"), "Source", {"DRAWER", "OWNER"})
    business_date = _parse_business_date(
        payload.get("business_date"), default_today=True
    )
    notes = _parse_notes(payload.get("notes"))
    row = ReloadTopup(
        branch_id=user.branch_id,
        brand_id=brand.id,
        amount=amount,
        source=source,
        business_date=business_date,
        notes=notes,
        created_by=user.id,
        updated_by=None,
        version=1,
    )
    db.add(row)
    db.flush()
    _audit(
        db,
        user,
        "RELOAD_TOPUP_CREATED",
        "RELOAD_TOPUP",
        row.id,
        after=_topup_audit(row),
    )
    db.commit()
    db.refresh(row)
    return _out_topup(row, brand.name)


@router.put("/topups/{topup_id}")
def update_topup(
    topup_id: str,
    payload: dict,
    user: User = Depends(require_permission("RELOAD_SIM_EDIT")),
    db: Session = Depends(db_session),
):
    row = db.scalar(
        select(ReloadTopup)
        .where(
            ReloadTopup.id == _parse_uuid(topup_id, status=404, label="Top-up"),
            ReloadTopup.branch_id == user.branch_id,
        )
        .with_for_update()
    )
    if row is None:
        raise HTTPException(404, "Top-up not found")
    if row.version != _parse_version(payload.get("version")):
        raise HTTPException(409, "Entry changed; reload before editing")

    new_brand_id = row.brand_id
    if "brand_id" in payload:
        new_brand_id = _active_brand(db, payload.get("brand_id")).id
    new_amount = (
        _parse_positive_money(payload.get("amount"), "Amount")
        if "amount" in payload
        else row.amount
    )
    new_source = (
        _parse_choice(payload.get("source"), "Source", {"DRAWER", "OWNER"})
        if "source" in payload
        else row.source
    )
    new_date = (
        _parse_business_date(payload.get("business_date"), default_today=False)
        if "business_date" in payload
        else row.business_date
    )
    new_notes = _parse_notes(payload.get("notes")) if "notes" in payload else row.notes
    before = _topup_audit(row)
    row.brand_id = new_brand_id
    row.amount = new_amount
    row.source = new_source
    row.business_date = new_date
    row.notes = new_notes
    row.updated_by = user.id
    row.version += 1
    row.updated_at = datetime.now(timezone.utc)
    db.flush()
    _audit(
        db,
        user,
        "RELOAD_TOPUP_UPDATED",
        "RELOAD_TOPUP",
        row.id,
        before=before,
        after=_topup_audit(row),
    )
    db.commit()
    db.refresh(row)
    brand = db.get(ReloadSimBrand, row.brand_id)
    return _out_topup(row, brand.name if brand else None)


# ---------------------------------------------------------------------------
# Part E - Reload customer sales (day-end totals)
# ---------------------------------------------------------------------------
_DUPLICATE_SALE_DETAIL = "Entry already exists for this brand/payment/date, use edit"


@router.get("/customer-sales")
def list_customer_sales(
    date_from: date | None = None,
    date_to: date | None = None,
    brand_id: str | None = None,
    limit: int = Query(default=200, ge=1, le=1000),
    offset: int = Query(default=0, ge=0),
    user: User = Depends(require_permission("RELOAD_SIM_VIEW")),
    db: Session = Depends(db_session),
):
    _validate_date_range(date_from, date_to)
    brand_uuid = _parse_optional_uuid_filter(brand_id, "Brand")
    stmt = select(ReloadCustomerSale).options(joinedload(ReloadCustomerSale.brand))
    stmt = _apply_date_filters(stmt, ReloadCustomerSale, date_from, date_to, brand_uuid)
    stmt = stmt.where(ReloadCustomerSale.branch_id == user.branch_id)
    stmt = (
        stmt.order_by(
            ReloadCustomerSale.business_date.desc(),
            ReloadCustomerSale.created_at.desc(),
            ReloadCustomerSale.id.desc(),
        )
        .offset(offset)
        .limit(limit)
    )
    rows = db.scalars(stmt).all()
    return [
        _out_customer_sale(row, row.brand.name if row.brand else None) for row in rows
    ]


@router.get("/customer-sales/{sale_id}")
def get_customer_sale(
    sale_id: str,
    user: User = Depends(require_permission("RELOAD_SIM_VIEW")),
    db: Session = Depends(db_session),
):
    row = db.scalar(
        select(ReloadCustomerSale)
        .options(joinedload(ReloadCustomerSale.brand))
        .where(
            ReloadCustomerSale.id == _parse_uuid(sale_id, status=404, label="Entry"),
            ReloadCustomerSale.branch_id == user.branch_id,
        )
    )
    if row is None:
        raise HTTPException(404, "Entry not found")
    return _out_customer_sale(row, row.brand.name if row.brand else None)


@router.post("/customer-sales", status_code=201)
def create_customer_sale(
    payload: dict,
    user: User = Depends(require_permission("RELOAD_SIM_VIEW")),
    db: Session = Depends(db_session),
):
    brand = _active_brand(db, payload.get("brand_id"))
    payment_method = _parse_choice(
        payload.get("payment_method"), "payment_method", {"CASH", "ONLINE"}
    )
    amount = _parse_positive_money(payload.get("amount"), "Amount")
    business_date = _parse_business_date(
        payload.get("business_date"), default_today=True
    )
    notes = _parse_notes(payload.get("notes"))
    duplicate = db.scalar(
        select(ReloadCustomerSale.id).where(
            ReloadCustomerSale.branch_id == user.branch_id,
            ReloadCustomerSale.brand_id == brand.id,
            ReloadCustomerSale.payment_method == payment_method,
            ReloadCustomerSale.business_date == business_date,
        )
    )
    if duplicate:
        raise HTTPException(409, _DUPLICATE_SALE_DETAIL)
    row = ReloadCustomerSale(
        branch_id=user.branch_id,
        brand_id=brand.id,
        payment_method=payment_method,
        amount=amount,
        business_date=business_date,
        notes=notes,
        created_by=user.id,
        updated_by=None,
        version=1,
    )
    db.add(row)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, _DUPLICATE_SALE_DETAIL)
    _audit(
        db,
        user,
        "RELOAD_CUSTOMER_SALE_CREATED",
        "RELOAD_CUSTOMER_SALE",
        row.id,
        after=_customer_sale_audit(row),
    )
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, _DUPLICATE_SALE_DETAIL)
    db.refresh(row)
    return _out_customer_sale(row, brand.name)


@router.put("/customer-sales/{sale_id}")
def update_customer_sale(
    sale_id: str,
    payload: dict,
    user: User = Depends(require_permission("RELOAD_SIM_EDIT")),
    db: Session = Depends(db_session),
):
    row = db.scalar(
        select(ReloadCustomerSale)
        .where(
            ReloadCustomerSale.id == _parse_uuid(sale_id, status=404, label="Entry"),
            ReloadCustomerSale.branch_id == user.branch_id,
        )
        .with_for_update()
    )
    if row is None:
        raise HTTPException(404, "Entry not found")
    if row.version != _parse_version(payload.get("version")):
        raise HTTPException(409, "Entry changed; reload before editing")

    new_brand_id = row.brand_id
    if "brand_id" in payload:
        new_brand_id = _active_brand(db, payload.get("brand_id")).id
    new_payment = (
        _parse_choice(payload.get("payment_method"), "payment_method", {"CASH", "ONLINE"})
        if "payment_method" in payload
        else row.payment_method
    )
    new_amount = (
        _parse_positive_money(payload.get("amount"), "Amount")
        if "amount" in payload
        else row.amount
    )
    new_date = (
        _parse_business_date(payload.get("business_date"), default_today=False)
        if "business_date" in payload
        else row.business_date
    )
    new_notes = _parse_notes(payload.get("notes")) if "notes" in payload else row.notes
    duplicate = db.scalar(
        select(ReloadCustomerSale.id).where(
            ReloadCustomerSale.branch_id == user.branch_id,
            ReloadCustomerSale.brand_id == new_brand_id,
            ReloadCustomerSale.payment_method == new_payment,
            ReloadCustomerSale.business_date == new_date,
            ReloadCustomerSale.id != row.id,
        )
    )
    if duplicate:
        raise HTTPException(409, _DUPLICATE_SALE_DETAIL)
    before = _customer_sale_audit(row)
    row.brand_id = new_brand_id
    row.payment_method = new_payment
    row.amount = new_amount
    row.business_date = new_date
    row.notes = new_notes
    row.updated_by = user.id
    row.version += 1
    row.updated_at = datetime.now(timezone.utc)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, _DUPLICATE_SALE_DETAIL)
    _audit(
        db,
        user,
        "RELOAD_CUSTOMER_SALE_UPDATED",
        "RELOAD_CUSTOMER_SALE",
        row.id,
        before=before,
        after=_customer_sale_audit(row),
    )
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, _DUPLICATE_SALE_DETAIL)
    db.refresh(row)
    brand = db.get(ReloadSimBrand, row.brand_id)
    return _out_customer_sale(row, brand.name if brand else None)


# ---------------------------------------------------------------------------
# Part F - SIM buys
# ---------------------------------------------------------------------------
@router.get("/sim-buys")
def list_sim_buys(
    date_from: date | None = None,
    date_to: date | None = None,
    brand_id: str | None = None,
    limit: int = Query(default=200, ge=1, le=1000),
    offset: int = Query(default=0, ge=0),
    user: User = Depends(require_permission("RELOAD_SIM_VIEW")),
    db: Session = Depends(db_session),
):
    _validate_date_range(date_from, date_to)
    brand_uuid = _parse_optional_uuid_filter(brand_id, "Brand")
    stmt = select(SimBuy).options(joinedload(SimBuy.brand))
    stmt = _apply_date_filters(stmt, SimBuy, date_from, date_to, brand_uuid)
    stmt = stmt.where(SimBuy.branch_id == user.branch_id)
    stmt = (
        stmt.order_by(
            SimBuy.business_date.desc(),
            SimBuy.created_at.desc(),
            SimBuy.id.desc(),
        )
        .offset(offset)
        .limit(limit)
    )
    rows = db.scalars(stmt).all()
    return [_out_sim_buy(row, row.brand.name if row.brand else None) for row in rows]


@router.get("/sim-buys/{buy_id}")
def get_sim_buy(
    buy_id: str,
    user: User = Depends(require_permission("RELOAD_SIM_VIEW")),
    db: Session = Depends(db_session),
):
    row = db.scalar(
        select(SimBuy)
        .options(joinedload(SimBuy.brand))
        .where(
            SimBuy.id == _parse_uuid(buy_id, status=404, label="Entry"),
            SimBuy.branch_id == user.branch_id,
        )
    )
    if row is None:
        raise HTTPException(404, "Entry not found")
    return _out_sim_buy(row, row.brand.name if row.brand else None)


@router.post("/sim-buys", status_code=201)
def create_sim_buy(
    payload: dict,
    user: User = Depends(require_permission("RELOAD_SIM_VIEW")),
    db: Session = Depends(db_session),
):
    brand = _active_brand(db, payload.get("brand_id"))
    unit_buy_price = _parse_positive_money(
        payload.get("unit_buy_price"), "unit_buy_price"
    )
    quantity = _parse_positive_int(payload.get("quantity"), "quantity")
    total_cost = money(unit_buy_price * quantity)
    if total_cost <= ZERO:
        raise HTTPException(400, "total_cost must be greater than 0")
    if "total_cost" in payload and payload.get("total_cost") is not None:
        supplied = _parse_decimal(payload.get("total_cost"), "total_cost")
        if supplied != total_cost:
            raise HTTPException(400, "total_cost must equal unit_buy_price x quantity")
    drawer_effect = True
    if "drawer_effect" in payload:
        drawer_effect = _parse_bool(payload.get("drawer_effect"), "drawer_effect")
    business_date = _parse_business_date(
        payload.get("business_date"), default_today=True
    )
    notes = _parse_notes(payload.get("notes"))
    row = SimBuy(
        branch_id=user.branch_id,
        brand_id=brand.id,
        unit_buy_price=unit_buy_price,
        quantity=quantity,
        total_cost=total_cost,
        drawer_effect=drawer_effect,
        business_date=business_date,
        notes=notes,
        created_by=user.id,
        updated_by=None,
        version=1,
    )
    db.add(row)
    db.flush()
    _audit(
        db,
        user,
        "SIM_BUY_CREATED",
        "SIM_BUY",
        row.id,
        after=_sim_buy_audit(row),
    )
    db.commit()
    db.refresh(row)
    return _out_sim_buy(row, brand.name)


@router.put("/sim-buys/{buy_id}")
def update_sim_buy(
    buy_id: str,
    payload: dict,
    user: User = Depends(require_permission("RELOAD_SIM_EDIT")),
    db: Session = Depends(db_session),
):
    row = db.scalar(
        select(SimBuy)
        .where(
            SimBuy.id == _parse_uuid(buy_id, status=404, label="Entry"),
            SimBuy.branch_id == user.branch_id,
        )
        .with_for_update()
    )
    if row is None:
        raise HTTPException(404, "Entry not found")
    if row.version != _parse_version(payload.get("version")):
        raise HTTPException(409, "Entry changed; reload before editing")

    new_brand_id = row.brand_id
    if "brand_id" in payload:
        new_brand_id = _active_brand(db, payload.get("brand_id")).id
    new_price = (
        _parse_positive_money(payload.get("unit_buy_price"), "unit_buy_price")
        if "unit_buy_price" in payload
        else row.unit_buy_price
    )
    new_qty = (
        _parse_positive_int(payload.get("quantity"), "quantity")
        if "quantity" in payload
        else row.quantity
    )
    new_total = money(new_price * new_qty)
    new_drawer = (
        _parse_bool(payload.get("drawer_effect"), "drawer_effect")
        if "drawer_effect" in payload
        else row.drawer_effect
    )
    new_date = (
        _parse_business_date(payload.get("business_date"), default_today=False)
        if "business_date" in payload
        else row.business_date
    )
    new_notes = _parse_notes(payload.get("notes")) if "notes" in payload else row.notes
    before = _sim_buy_audit(row)
    row.brand_id = new_brand_id
    row.unit_buy_price = new_price
    row.quantity = new_qty
    row.total_cost = new_total
    row.drawer_effect = new_drawer
    row.business_date = new_date
    row.notes = new_notes
    row.updated_by = user.id
    row.version += 1
    row.updated_at = datetime.now(timezone.utc)
    db.flush()
    _audit(
        db,
        user,
        "SIM_BUY_UPDATED",
        "SIM_BUY",
        row.id,
        before=before,
        after=_sim_buy_audit(row),
    )
    db.commit()
    db.refresh(row)
    brand = db.get(ReloadSimBrand, row.brand_id)
    return _out_sim_buy(row, brand.name if brand else None)


# ---------------------------------------------------------------------------
# Part G - SIM sales
# ---------------------------------------------------------------------------
@router.get("/sim-sales")
def list_sim_sales(
    date_from: date | None = None,
    date_to: date | None = None,
    brand_id: str | None = None,
    limit: int = Query(default=200, ge=1, le=1000),
    offset: int = Query(default=0, ge=0),
    user: User = Depends(require_permission("RELOAD_SIM_VIEW")),
    db: Session = Depends(db_session),
):
    _validate_date_range(date_from, date_to)
    brand_uuid = _parse_optional_uuid_filter(brand_id, "Brand")
    stmt = select(SimSale).options(joinedload(SimSale.brand))
    stmt = _apply_date_filters(stmt, SimSale, date_from, date_to, brand_uuid)
    stmt = stmt.where(SimSale.branch_id == user.branch_id)
    stmt = (
        stmt.order_by(
            SimSale.business_date.desc(),
            SimSale.created_at.desc(),
            SimSale.id.desc(),
        )
        .offset(offset)
        .limit(limit)
    )
    rows = db.scalars(stmt).all()
    return [_out_sim_sale(row, row.brand.name if row.brand else None) for row in rows]


@router.get("/sim-sales/{sale_id}")
def get_sim_sale(
    sale_id: str,
    user: User = Depends(require_permission("RELOAD_SIM_VIEW")),
    db: Session = Depends(db_session),
):
    row = db.scalar(
        select(SimSale)
        .options(joinedload(SimSale.brand))
        .where(
            SimSale.id == _parse_uuid(sale_id, status=404, label="Entry"),
            SimSale.branch_id == user.branch_id,
        )
    )
    if row is None:
        raise HTTPException(404, "Entry not found")
    return _out_sim_sale(row, row.brand.name if row.brand else None)


@router.post("/sim-sales", status_code=201)
def create_sim_sale(
    payload: dict,
    user: User = Depends(require_permission("RELOAD_SIM_VIEW")),
    db: Session = Depends(db_session),
):
    brand = _active_brand(db, payload.get("brand_id"))
    unit_sale_price = _parse_positive_money(
        payload.get("unit_sale_price"), "unit_sale_price"
    )
    quantity = _parse_positive_int(payload.get("quantity"), "quantity")
    total_amount = money(unit_sale_price * quantity)
    if total_amount <= ZERO:
        raise HTTPException(400, "total_amount must be greater than 0")
    if "total_amount" in payload and payload.get("total_amount") is not None:
        supplied = _parse_decimal(payload.get("total_amount"), "total_amount")
        if supplied != total_amount:
            raise HTTPException(
                400, "total_amount must equal unit_sale_price x quantity"
            )
    payment_method = _parse_choice(
        payload.get("payment_method"), "payment_method", {"CASH", "ONLINE"}
    )
    business_date = _parse_business_date(
        payload.get("business_date"), default_today=True
    )
    notes = _parse_notes(payload.get("notes"))
    row = SimSale(
        branch_id=user.branch_id,
        brand_id=brand.id,
        unit_sale_price=unit_sale_price,
        quantity=quantity,
        total_amount=total_amount,
        payment_method=payment_method,
        business_date=business_date,
        notes=notes,
        created_by=user.id,
        updated_by=None,
        version=1,
    )
    db.add(row)
    db.flush()
    _audit(
        db,
        user,
        "SIM_SALE_CREATED",
        "SIM_SALE",
        row.id,
        after=_sim_sale_audit(row),
    )
    db.commit()
    db.refresh(row)
    return _out_sim_sale(row, brand.name)


@router.put("/sim-sales/{sale_id}")
def update_sim_sale(
    sale_id: str,
    payload: dict,
    user: User = Depends(require_permission("RELOAD_SIM_EDIT")),
    db: Session = Depends(db_session),
):
    row = db.scalar(
        select(SimSale)
        .where(
            SimSale.id == _parse_uuid(sale_id, status=404, label="Entry"),
            SimSale.branch_id == user.branch_id,
        )
        .with_for_update()
    )
    if row is None:
        raise HTTPException(404, "Entry not found")
    if row.version != _parse_version(payload.get("version")):
        raise HTTPException(409, "Entry changed; reload before editing")

    new_brand_id = row.brand_id
    if "brand_id" in payload:
        new_brand_id = _active_brand(db, payload.get("brand_id")).id
    new_price = (
        _parse_positive_money(payload.get("unit_sale_price"), "unit_sale_price")
        if "unit_sale_price" in payload
        else row.unit_sale_price
    )
    new_qty = (
        _parse_positive_int(payload.get("quantity"), "quantity")
        if "quantity" in payload
        else row.quantity
    )
    new_total = money(new_price * new_qty)
    new_payment = (
        _parse_choice(payload.get("payment_method"), "payment_method", {"CASH", "ONLINE"})
        if "payment_method" in payload
        else row.payment_method
    )
    new_date = (
        _parse_business_date(payload.get("business_date"), default_today=False)
        if "business_date" in payload
        else row.business_date
    )
    new_notes = _parse_notes(payload.get("notes")) if "notes" in payload else row.notes
    before = _sim_sale_audit(row)
    row.brand_id = new_brand_id
    row.unit_sale_price = new_price
    row.quantity = new_qty
    row.total_amount = new_total
    row.payment_method = new_payment
    row.business_date = new_date
    row.notes = new_notes
    row.updated_by = user.id
    row.version += 1
    row.updated_at = datetime.now(timezone.utc)
    db.flush()
    _audit(
        db,
        user,
        "SIM_SALE_UPDATED",
        "SIM_SALE",
        row.id,
        before=before,
        after=_sim_sale_audit(row),
    )
    db.commit()
    db.refresh(row)
    brand = db.get(ReloadSimBrand, row.brand_id)
    return _out_sim_sale(row, brand.name if brand else None)


# ---------------------------------------------------------------------------
# Part H / J - Dashboard and wallet balance
# ---------------------------------------------------------------------------
@router.get("/dashboard")
def reload_sim_dashboard(
    date_from: date | None = None,
    date_to: date | None = None,
    user: User = Depends(require_permission("RELOAD_SIM_VIEW")),
    db: Session = Depends(db_session),
):
    today = today_local()
    df = date_from or today
    dt = date_to or today
    _validate_date_range(df, dt)
    include_profit = _can_view_profit(user, db)
    reload_data = build_reload_dashboard(
        db,
        branch_id=user.branch_id,
        date_from=df,
        date_to=dt,
        include_profit=include_profit,
    )
    sim_data = build_sim_dashboard(
        db,
        branch_id=user.branch_id,
        date_from=df,
        date_to=dt,
        include_profit=include_profit,
    )
    return {
        "date_from": df,
        "date_to": dt,
        "reload": reload_data,
        "sim": sim_data,
    }


@router.get("/wallet-balance")
def reload_sim_wallet_balance(
    brand_id: str | None = None,
    user: User = Depends(require_permission("RELOAD_SIM_VIEW")),
    db: Session = Depends(db_session),
):
    brand_uuid = None
    if brand_id is not None and brand_id.strip() != "":
        brand_uuid = _parse_uuid(brand_id, status=404, label="Brand")
        brand = db.get(ReloadSimBrand, brand_uuid)
        if brand is None:
            raise HTTPException(404, "Brand not found")
    balances = wallet_balances(
        db, branch_id=user.branch_id, brand_id=brand_uuid
    )
    if brand_uuid is not None:
        return balances[0] if balances else None
    return balances
