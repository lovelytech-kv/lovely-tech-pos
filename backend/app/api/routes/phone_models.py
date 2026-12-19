"""Chunk 6a — dynamic Phone Model catalog CRUD (per brand, audited)."""
from __future__ import annotations

import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, joinedload

from app.api.deps import db_session, require_any_permission, require_permission
from app.models.master import Brand, Item, ItemCompatibility, PhoneModel, User
from app.models.security import AuditLog

router = APIRouter(prefix="/phone-models", tags=["phone-models"])


def _out_model(row: PhoneModel) -> dict:
    return {
        "id": str(row.id),
        "brand_id": str(row.brand_id),
        "brand_name": row.brand.name if row.brand else None,
        "name": row.name,
        "is_active": row.is_active,
        "created_at": row.created_at,
        "updated_at": row.updated_at,
    }


def _parse_uuid(value: str, label: str = "Phone model") -> uuid.UUID:
    try:
        return uuid.UUID(str(value))
    except (ValueError, TypeError):
        raise HTTPException(404, f"{label} not found")


def _audit(db: Session, user: User, action_type: str, row: PhoneModel, *,
           before: dict | None = None, after: dict | None = None) -> None:
    db.add(AuditLog(
        branch_id=user.branch_id,
        actor_user_id=user.id,
        action_type=action_type,
        entity_type="PHONE_MODEL",
        entity_id=row.id,
        timestamp=datetime.now(timezone.utc),
        before_json=before,
        after_json=after,
    ))


@router.get("")
def list_phone_models(brand_id: str | None = None, q: str = "", include_inactive: bool = False,
                      user: User = Depends(require_any_permission("ITEM_VIEW", "ITEM_EDIT", "ITEM_ADD", "ITEM_CATEGORY_MANAGE", "STOCK_VIEW")),
                      db: Session = Depends(db_session)):
    stmt = select(PhoneModel).options(joinedload(PhoneModel.brand))
    if brand_id:
        try:
            brand_uuid = uuid.UUID(brand_id)
        except (ValueError, TypeError):
            raise HTTPException(400, "Invalid brand_id")
        stmt = stmt.where(PhoneModel.brand_id == brand_uuid)
    if not include_inactive:
        stmt = stmt.where(PhoneModel.is_active.is_(True))
    term = q.strip().lower()
    if term:
        stmt = stmt.where(func.lower(PhoneModel.name).contains(term))
    rows = db.scalars(stmt).all()
    rows = sorted(rows, key=lambda r: ((r.brand.name.lower() if r.brand else ""), r.name.lower(), r.name))
    return [_out_model(row) for row in rows]


@router.post("")
def create_phone_model(payload: dict,
                       user: User = Depends(require_permission("ITEM_CATEGORY_MANAGE")),
                       db: Session = Depends(db_session)):
    raw_brand = payload.get("brand_id")
    name = str(payload.get("name", "")).strip()
    if not raw_brand:
        raise HTTPException(400, "Brand is required for a phone model")
    try:
        brand_uuid = uuid.UUID(str(raw_brand))
    except (ValueError, TypeError):
        raise HTTPException(400, "Brand not found")
    brand = db.get(Brand, brand_uuid)
    if not brand:
        raise HTTPException(400, "Brand not found")
    if not name:
        raise HTTPException(400, "Phone model name is required")
    if len(name) > 100:
        raise HTTPException(400, "Phone model name is too long (max 100 characters)")
    duplicate = db.scalar(
        select(PhoneModel.id).where(
            PhoneModel.brand_id == brand.id,
            func.lower(PhoneModel.name) == name.lower(),
        )
    )
    if duplicate:
        raise HTTPException(409, "Phone model already exists for this brand")
    row = PhoneModel(brand_id=brand.id, name=name, is_active=True)
    db.add(row)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Phone model already exists for this brand")
    _audit(db, user, "PHONE_MODEL_CREATED", row,
           after={"brand_id": str(row.brand_id), "name": row.name, "is_active": row.is_active})
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Phone model already exists for this brand")
    row = db.scalar(select(PhoneModel).options(joinedload(PhoneModel.brand)).where(PhoneModel.id == row.id))
    return _out_model(row)


@router.put("/{model_id}")
def update_phone_model(model_id: str, payload: dict,
                       user: User = Depends(require_permission("ITEM_CATEGORY_MANAGE")),
                       db: Session = Depends(db_session)):
    row = db.scalar(select(PhoneModel).where(PhoneModel.id == _parse_uuid(model_id)).with_for_update())
    if not row:
        raise HTTPException(404, "Phone model not found")
    new_name = str(payload.get("name", row.name)).strip() if "name" in payload else row.name
    if not new_name:
        raise HTTPException(400, "Phone model name is required")
    if len(new_name) > 100:
        raise HTTPException(400, "Phone model name is too long (max 100 characters)")
    new_brand_id = row.brand_id
    if "brand_id" in payload and payload.get("brand_id"):
        try:
            new_brand_id = uuid.UUID(str(payload["brand_id"]))
        except (ValueError, TypeError):
            raise HTTPException(400, "Brand not found")
        if not db.get(Brand, new_brand_id):
            raise HTTPException(400, "Brand not found")
    new_active = bool(payload.get("is_active", row.is_active)) if "is_active" in payload else row.is_active
    if new_name.lower() != row.name.lower() or new_brand_id != row.brand_id:
        duplicate = db.scalar(
            select(PhoneModel.id).where(
                PhoneModel.brand_id == new_brand_id,
                func.lower(PhoneModel.name) == new_name.lower(),
                PhoneModel.id != row.id,
            )
        )
        if duplicate:
            raise HTTPException(409, "Phone model already exists for this brand")
    before = {"brand_id": str(row.brand_id), "name": row.name, "is_active": row.is_active}
    name_changed = new_name != row.name or new_brand_id != row.brand_id
    active_changed = new_active != row.is_active
    if not name_changed and not active_changed:
        return _out_model(row)
    row.name = new_name
    row.brand_id = new_brand_id
    row.is_active = new_active
    row.updated_at = datetime.now(timezone.utc)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Phone model already exists for this brand")
    if name_changed:
        _audit(db, user, "PHONE_MODEL_RENAMED", row, before=before,
               after={"brand_id": str(row.brand_id), "name": row.name})
    if active_changed:
        _audit(db, user, "PHONE_MODEL_ACTIVATED" if row.is_active else "PHONE_MODEL_DEACTIVATED", row,
               before={"is_active": before["is_active"]}, after={"is_active": row.is_active})
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Phone model already exists for this brand")
    row = db.scalar(select(PhoneModel).options(joinedload(PhoneModel.brand)).where(PhoneModel.id == row.id))
    return _out_model(row)


@router.delete("/{model_id}")
def delete_phone_model(model_id: str,
                       user: User = Depends(require_permission("ITEM_CATEGORY_MANAGE")),
                       db: Session = Depends(db_session)):
    row = db.scalar(select(PhoneModel).where(PhoneModel.id == _parse_uuid(model_id)).with_for_update())
    if not row:
        raise HTTPException(404, "Phone model not found")
    item_count = db.scalar(select(func.count(Item.id)).where(Item.model_id == row.id)) or 0
    compat_count = db.scalar(
        select(func.count(ItemCompatibility.id)).where(ItemCompatibility.model_id == row.id)
    ) or 0
    if item_count or compat_count:
        raise HTTPException(
            409,
            f"Cannot delete phone model: it is used by {item_count} item(s) and {compat_count} compatibility row(s). "
            "Deactivate it instead.",
        )
    before = {"brand_id": str(row.brand_id), "name": row.name, "is_active": row.is_active}
    _audit(db, user, "PHONE_MODEL_DELETED", row, before=before)
    db.delete(row)
    db.commit()
    return {"id": str(row.id), "deleted": True}
