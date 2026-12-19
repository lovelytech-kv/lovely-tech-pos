"""Chunk 6a — dynamic Brand catalog CRUD (audited, case-insensitive dedup)."""
from __future__ import annotations

import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import db_session, require_any_permission, require_permission
from app.models.master import Brand, Item, ItemCompatibility, PhoneModel, User
from app.models.security import AuditLog

router = APIRouter(prefix="/brands", tags=["brands"])


def _out_brand(row: Brand) -> dict:
    return {
        "id": str(row.id),
        "name": row.name,
        "is_active": row.is_active,
        "created_at": row.created_at,
        "updated_at": row.updated_at,
    }


def _parse_uuid(value: str, label: str = "Brand") -> uuid.UUID:
    try:
        return uuid.UUID(str(value))
    except (ValueError, TypeError):
        raise HTTPException(404, f"{label} not found")


def _audit(db: Session, user: User, action_type: str, row: Brand, *,
           before: dict | None = None, after: dict | None = None) -> None:
    db.add(AuditLog(
        branch_id=user.branch_id,
        actor_user_id=user.id,
        action_type=action_type,
        entity_type="BRAND",
        entity_id=row.id,
        timestamp=datetime.now(timezone.utc),
        before_json=before,
        after_json=after,
    ))


@router.get("")
def list_brands(q: str = "", include_inactive: bool = False,
                user: User = Depends(require_any_permission("ITEM_VIEW", "ITEM_EDIT", "ITEM_ADD", "ITEM_CATEGORY_MANAGE", "STOCK_VIEW")),
                db: Session = Depends(db_session)):
    stmt = select(Brand)
    if not include_inactive:
        stmt = stmt.where(Brand.is_active.is_(True))
    term = q.strip().lower()
    if term:
        stmt = stmt.where(func.lower(Brand.name).contains(term))
    rows = db.scalars(stmt.order_by(func.lower(Brand.name), Brand.name)).all()
    return [_out_brand(row) for row in rows]


@router.post("")
def create_brand(payload: dict,
                 user: User = Depends(require_permission("ITEM_CATEGORY_MANAGE")),
                 db: Session = Depends(db_session)):
    name = str(payload.get("name", "")).strip()
    if not name:
        raise HTTPException(400, "Brand name is required")
    if len(name) > 100:
        raise HTTPException(400, "Brand name is too long (max 100 characters)")
    duplicate = db.scalar(select(Brand.id).where(func.lower(Brand.name) == name.lower()))
    if duplicate:
        raise HTTPException(409, "Brand already exists")
    row = Brand(name=name, is_active=True)
    db.add(row)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Brand already exists")
    _audit(db, user, "BRAND_CREATED", row, after={"name": row.name, "is_active": row.is_active})
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Brand already exists")
    db.refresh(row)
    return _out_brand(row)


@router.put("/{brand_id}")
def update_brand(brand_id: str, payload: dict,
                 user: User = Depends(require_permission("ITEM_CATEGORY_MANAGE")),
                 db: Session = Depends(db_session)):
    row = db.scalar(select(Brand).where(Brand.id == _parse_uuid(brand_id)).with_for_update())
    if not row:
        raise HTTPException(404, "Brand not found")
    new_name = str(payload.get("name", row.name)).strip() if "name" in payload else row.name
    if not new_name:
        raise HTTPException(400, "Brand name is required")
    if len(new_name) > 100:
        raise HTTPException(400, "Brand name is too long (max 100 characters)")
    if new_name.lower() != row.name.lower():
        duplicate = db.scalar(
            select(Brand.id).where(func.lower(Brand.name) == new_name.lower(), Brand.id != row.id)
        )
        if duplicate:
            raise HTTPException(409, "Brand already exists")
    new_active = bool(payload.get("is_active", row.is_active)) if "is_active" in payload else row.is_active
    before = {"name": row.name, "is_active": row.is_active}
    name_changed = new_name != row.name
    active_changed = new_active != row.is_active
    if not name_changed and not active_changed:
        return _out_brand(row)
    row.name = new_name
    row.is_active = new_active
    row.updated_at = datetime.now(timezone.utc)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Brand already exists")
    if name_changed:
        _audit(db, user, "BRAND_RENAMED", row, before=before, after={"name": row.name})
    if active_changed:
        _audit(db, user, "BRAND_ACTIVATED" if row.is_active else "BRAND_DEACTIVATED", row,
               before={"is_active": before["is_active"]}, after={"is_active": row.is_active})
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Brand already exists")
    db.refresh(row)
    return _out_brand(row)


@router.delete("/{brand_id}")
def delete_brand(brand_id: str,
                 user: User = Depends(require_permission("ITEM_CATEGORY_MANAGE")),
                 db: Session = Depends(db_session)):
    row = db.scalar(select(Brand).where(Brand.id == _parse_uuid(brand_id)).with_for_update())
    if not row:
        raise HTTPException(404, "Brand not found")
    item_count = db.scalar(select(func.count(Item.id)).where(Item.brand_id == row.id)) or 0
    compat_count = db.scalar(
        select(func.count(ItemCompatibility.id)).where(ItemCompatibility.brand_id == row.id)
    ) or 0
    if item_count or compat_count:
        raise HTTPException(
            409,
            f"Cannot delete brand: it is used by {item_count} item(s) and {compat_count} compatibility row(s). "
            "Deactivate it instead.",
        )
    model_count = db.scalar(select(func.count(PhoneModel.id)).where(PhoneModel.brand_id == row.id)) or 0
    if model_count:
        raise HTTPException(
            409,
            f"Cannot delete brand: {model_count} phone model(s) belong to it. Deactivate it instead.",
        )
    before = {"name": row.name, "is_active": row.is_active}
    _audit(db, user, "BRAND_DELETED", row, before=before)
    db.delete(row)
    db.commit()
    return {"id": str(row.id), "deleted": True}
