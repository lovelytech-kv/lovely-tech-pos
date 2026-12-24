from datetime import datetime, timezone
import re
import uuid
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, selectinload
from app.api.deps import db_session, require_permission, require_any_permission
from app.models.master import (
    User, Item, ItemBarcode, Category, ItemType, WarrantyDefault,
    Brand, PhoneModel, ItemCompatibility,
)
from app.models.inventory import Purchase, PurchaseLine, StockMovement
from app.models.sales import Repair, RepairPart
from app.models.security import AuditLog
from app.schemas.items import BarcodeIn, ItemCreateIn, ItemReviewIn, ItemUpdateIn, PendingReviewItemOut, WarrantyDefaultIn
from app.services.numbering import NumberingService
from app.services.unit_tracking import TRACKING_METHODS

router = APIRouter(prefix="/items", tags=["items"])

@router.get("/admin-list")
def admin_list_items(q: str = "", active_only: bool = False, kind: str | None = None, category_id: str | None = None,
                     limit: int | None = None, offset: int = 0,
                     user: User = Depends(require_any_permission("ITEM_VIEW", "ITEM_EDIT", "STOCK_VIEW")),
                     db: Session = Depends(db_session)):
    term = q.strip()
    stmt = select(Item).options(
        selectinload(Item.barcodes),
        selectinload(Item.warranty_defaults),
    )
    if active_only:
        stmt = stmt.where(Item.is_active.is_(True))
    if kind:
        kind_code = kind.strip().upper()
        if kind_code not in ('POS', 'REPAIR', 'CONSUMABLE'):
            raise HTTPException(400, "kind must be POS, REPAIR or CONSUMABLE")
        stmt = stmt.where(Item.item_kind == kind_code)
    if category_id:
        if kind:
            cat = db.get(Category, category_id)
            if cat is None:
                return []
            cat_kind = cat.category_kind or "POS"
            cat_explicit = bool(getattr(cat, "category_kind_explicit", False))
            if cat_kind != kind.strip().upper() and not (not cat_explicit and cat_kind == "POS" and kind.strip().upper() != "POS"):
                return []
        stmt = stmt.where(Item.category_id == category_id)
    if term:
        from sqlalchemy import and_, or_

        def _token_clause(tok: str):
            like = f"%{tok}%"
            single_brand = select(Brand.id).where(Brand.id == Item.brand_id, Brand.name.ilike(like)).exists()
            single_model = select(PhoneModel.id).where(PhoneModel.id == Item.model_id, PhoneModel.name.ilike(like)).exists()
            compat_match = (
                select(ItemCompatibility.id)
                .join(Brand, Brand.id == ItemCompatibility.brand_id)
                .join(PhoneModel, PhoneModel.id == ItemCompatibility.model_id)
                .where(
                    ItemCompatibility.item_id == Item.id,
                    or_(Brand.name.ilike(like), PhoneModel.name.ilike(like)),
                )
                .exists()
            )
            return or_(
                Item.item_code.ilike(like),
                Item.description.ilike(like),
                Item.quality_description.ilike(like),
                Item.brand.ilike(like),
                Item.model.ilike(like),
                Item.compatible_models.ilike(like),
                single_brand,
                single_model,
                compat_match,
                Item.id.in_(select(ItemBarcode.item_id).where(ItemBarcode.barcode.ilike(like))),
            )

        tokens = [t for t in term.split() if t]
        if len(tokens) > 1:
            stmt = stmt.where(or_(_token_clause(term), and_(*[_token_clause(tok) for tok in tokens])))
        else:
            stmt = stmt.where(_token_clause(term))
    # Newest items first so a newly-created item appears at the top of the list.
    stmt = stmt.order_by(Item.created_at.desc(), Item.item_code)
    if offset and offset > 0:
        stmt = stmt.offset(int(offset))
    if limit is not None:
        stmt = stmt.limit(max(1, min(int(limit), 1000)))
    rows = db.scalars(stmt).all()
    movement_ids: set = set()
    if rows:
        movement_ids = set(db.scalars(
            select(StockMovement.item_id).where(StockMovement.item_id.in_([x.id for x in rows])).distinct()
        ).all())
    out=[]
    for item in rows:
        bars=sorted(item.barcodes, key=lambda b: (not b.is_primary, b.barcode))
        item._warranty_default = next(
            (w for w in sorted(item.warranty_defaults, key=lambda w: w.created_at, reverse=True) if w.is_active),
            None,
        )
        out.append(_out(item,bars,has_movements=item.id in movement_ids))
    return out

def _category_out(x: Category, item_count: int = 0) -> dict:
    return {
        "id": str(x.id), "name": x.name,
        "parent_id": str(x.parent_id) if x.parent_id else None,
        "code_prefix": x.code_prefix, "unit_prefix": x.unit_prefix,
        "category_kind": x.category_kind or "POS",
        "category_kind_explicit": bool(getattr(x, "category_kind_explicit", False)),
        "item_count": int(item_count),
    }


def _normalize_category_kind(value, *, default: str | None = None) -> str | None:
    if value is None:
        return default
    kind = str(value).strip().upper()
    if not kind:
        return default
    if kind not in ("POS", "REPAIR", "CONSUMABLE"):
        raise HTTPException(400, "category_kind must be POS, REPAIR or CONSUMABLE")
    return kind


def _validate_item_category_kind(category: Category, item_kind: str) -> None:
    """Chunk 13b-2 — enforce category separation by item kind.

    Legacy categories (created before 0073 or with the implicit POS default)
    remain usable by existing REPAIR/CONSUMABLE items so old data keeps
    working.  Once a category kind is explicit, or for POS items, a mismatch
    is rejected with a clear message.
    """
    category_kind = category.category_kind or "POS"
    if category_kind == item_kind:
        return
    explicit = bool(getattr(category, "category_kind_explicit", False))
    if not explicit and category_kind == "POS" and item_kind != "POS":
        return
    raise HTTPException(
        400,
        f"Category kind {category_kind} does not match item kind {item_kind}. "
        f"Choose a {item_kind} category.",
    )


def _filter_categories_by_kind(cats: list[Category], kind: str | None, *, include_legacy: bool = True) -> list[Category]:
    if not kind:
        return cats
    kind_code = _normalize_category_kind(kind)
    out: list[Category] = []
    for cat in cats:
        cat_kind = cat.category_kind or "POS"
        explicit = bool(getattr(cat, "category_kind_explicit", False))
        if cat_kind == kind_code:
            out.append(cat)
        elif include_legacy and not explicit and cat_kind == "POS" and kind_code != "POS":
            out.append(cat)
    return out


@router.get("/masters")
def item_masters(kind: str | None = None, include_legacy: bool = True,
                 user: User = Depends(require_any_permission("ITEM_VIEW", "ITEM_EDIT", "ITEM_CATEGORY_MANAGE", "STOCK_VIEW")),
                 db: Session = Depends(db_session)):
    cats = db.scalars(select(Category).where(Category.is_active.is_(True)).order_by(Category.name)).all()
    cats = _filter_categories_by_kind(cats, kind, include_legacy=include_legacy)
    types = db.scalars(select(ItemType).where(ItemType.is_active.is_(True)).order_by(ItemType.name)).all()
    if kind:
        allowed_cat_ids = {c.id for c in cats}
        types = [t for t in types if t.category_id is None or t.category_id in allowed_cat_ids]
    category_counts = dict(db.execute(
        select(Item.category_id, func.count(Item.id))
        .where(Item.category_id.is_not(None))
        .group_by(Item.category_id)
    ).all())
    return {"categories":[ _category_out(x, category_counts.get(x.id, 0)) for x in cats],
            "item_types":[{"id":str(x.id),"code":x.code,"name":x.name,"is_serialized":x.is_serialized,
                           "category_id":str(x.category_id) if x.category_id else None} for x in types]}


@router.get("/categories")
def list_categories(kind: str | None = None, include_legacy: bool = True,
                    user: User = Depends(require_any_permission("ITEM_VIEW", "ITEM_EDIT", "ITEM_CATEGORY_MANAGE", "STOCK_VIEW")),
                    db: Session = Depends(db_session)):
    cats = db.scalars(select(Category).where(Category.is_active.is_(True)).order_by(Category.name)).all()
    cats = _filter_categories_by_kind(cats, kind, include_legacy=include_legacy)
    category_counts = dict(db.execute(
        select(Item.category_id, func.count(Item.id))
        .where(Item.category_id.is_not(None))
        .group_by(Item.category_id)
    ).all())
    return [_category_out(x, category_counts.get(x.id, 0)) for x in cats]


@router.get("/pending-review", response_model=list[PendingReviewItemOut])
def pending_review_items(user: User = Depends(require_permission("ITEM_EDIT")), db: Session = Depends(db_session)):
    """Admin queue: items whose buy cost is still unknown (cashier purchases)."""
    if user.role.code.upper() != "ADMIN":
        raise HTTPException(403, "Admin only")
    rows = db.execute(
        select(Item, Category)
        .outerjoin(Category, Category.id == Item.category_id)
        .where(Item.needs_admin_review.is_(True), Item.is_active.is_(True))
        .order_by(Item.created_at)
    ).all()
    creators: dict = {}
    if rows:
        creator_rows = db.execute(
            select(AuditLog.entity_id, User.display_name)
            .join(User, User.id == AuditLog.actor_user_id)
            .where(AuditLog.action_type == "ITEM_CREATED", AuditLog.entity_id.in_([item.id for item, _ in rows]))
        ).all()
        creators = {entity_id: name for entity_id, name in creator_rows}
    return [
        PendingReviewItemOut(
            item_id=item.id, item_code=item.item_code, description=item.description,
            category_name=category.name if category else None,
            created_by=creators.get(item.id), created_at=item.created_at,
            buy_cost=item.buy_cost, low_stock_threshold=item.low_stock_threshold,
        ) for item, category in rows
    ]


@router.get("/check-name")
def check_item_name(name: str = "", exclude_id: str | None = None,
                    user: User = Depends(require_permission("ITEM_EDIT")), db: Session = Depends(db_session)):
    """Cheap existence probe used by the item form while typing (case-insensitive)."""
    term = name.strip()
    if not term:
        return {"exists": False}
    stmt = select(Item.id).where(func.lower(Item.description) == term.lower())
    if exclude_id:
        try:
            stmt = stmt.where(Item.id != uuid.UUID(exclude_id))
        except ValueError:
            pass
    return {"exists": db.scalar(stmt) is not None}


@router.patch("/{item_id}/review")
def review_item_cost(item_id: str, payload: ItemReviewIn, user: User = Depends(require_permission("ITEM_EDIT")), db: Session = Depends(db_session)):
    """Admin enters the missing buy cost and clears the review flag (audited)."""
    if user.role.code.upper() != "ADMIN":
        raise HTTPException(403, "Admin only")
    item = db.scalar(select(Item).where(Item.id == item_id).with_for_update())
    if not item:
        raise HTTPException(404, "Item not found")
    before = {
        "buy_cost": str(item.buy_cost) if item.buy_cost is not None else None,
        "needs_admin_review": item.needs_admin_review,
    }
    item.buy_cost = payload.buy_cost
    item.needs_admin_review = False
    item.version += 1
    db.add(AuditLog(
        branch_id=user.branch_id, actor_user_id=user.id, action_type="ITEM_COST_REVIEWED",
        entity_type="ITEM", entity_id=item.id, timestamp=datetime.now(timezone.utc),
        before_json=before, after_json={"buy_cost": str(payload.buy_cost), "needs_admin_review": False},
    ))
    db.commit()
    return {
        "item_id": str(item.id), "buy_cost": item.buy_cost,
        "needs_admin_review": item.needs_admin_review, "version": item.version,
    }


VALID_COMPATIBILITY_MODES = {
    'MODEL_SPECIFIC', 'MULTIPLE_MODELS', 'PART_CONNECTOR_BASED', 'UNIVERSAL',
}


def _normalize_compatibility_mode(value: str | None) -> str | None:
    if value is None:
        return None
    mode = str(value).strip().upper()
    return mode or None


def _normalize_tracking_method(value, *, default: str = "QUANTITY_FIFO") -> str:
    if value is None:
        return default
    method = str(value).strip().upper()
    if method not in TRACKING_METHODS:
        raise HTTPException(400, "Unsupported tracking_method")
    return method


def _normalize_prefix(value, field: str) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str):
        raise HTTPException(400, f"{field} must be 1-10 alphanumeric characters")
    prefix = value.strip().upper()
    if not prefix:
        return None
    if len(prefix) > 10 or not re.fullmatch(r"[A-Z0-9]+", prefix):
        raise HTTPException(400, f"{field} must be 1-10 uppercase letters/numbers")
    return prefix


def _assert_prefix_unique(db: Session, field: str, value: str | None, *, exclude_id=None) -> None:
    if value is None:
        return
    column = Category.code_prefix if field == "code_prefix" else Category.unit_prefix
    stmt = select(Category.id).where(func.upper(column) == value)
    if exclude_id is not None:
        stmt = stmt.where(Category.id != exclude_id)
    if db.scalar(stmt.limit(1)) is not None:
        raise HTTPException(409, f"{field} is already used by another category")


def _pair_tuples(pairs) -> list:
    """Normalise raw compatibility input to (brand_id, model_id, is_primary) tuples."""
    if not pairs:
        return []
    out = []
    for entry in pairs:
        if isinstance(entry, (tuple, list)):
            b = entry[0]
            m = entry[1]
            p = bool(entry[2]) if len(entry) > 2 else False
            out.append((b, m, p))
            continue
        brand_id = getattr(entry, 'brand_id', None)
        model_id = getattr(entry, 'model_id', None)
        is_primary = bool(getattr(entry, 'is_primary', False))
        if isinstance(entry, dict):
            brand_id = entry.get('brand_id')
            model_id = entry.get('model_id')
            is_primary = bool(entry.get('is_primary', False))
        out.append((brand_id, model_id, is_primary))
    return out


def _validate_compatibility(db: Session, item_kind: str, mode_raw, brand_id, model_id, raw_pairs):
    """Chunk 6a — validate structured repair-item compatibility.

    Legacy rows keep ``compatibility_mode = NULL`` and are accepted unchanged.
    POS items are not subject to compatibility rules.
    """
    if item_kind != 'REPAIR':
        return None, None, None, []
    mode = _normalize_compatibility_mode(mode_raw)
    pairs = _pair_tuples(raw_pairs)
    if mode is None:
        if brand_id or model_id or pairs:
            raise HTTPException(400, "compatibility_mode is required when brand/model compatibility fields are supplied")
        return None, None, None, []
    if mode not in VALID_COMPATIBILITY_MODES:
        raise HTTPException(400, "Unsupported compatibility_mode")
    if mode == 'MODEL_SPECIFIC':
        if not brand_id:
            raise HTTPException(400, "brand_id is required for MODEL_SPECIFIC compatibility")
        if not model_id:
            raise HTTPException(400, "model_id is required for MODEL_SPECIFIC compatibility")
        if pairs:
            raise HTTPException(400, "item_compatibility must be empty for MODEL_SPECIFIC compatibility")
        brand = db.get(Brand, brand_id)
        if not brand:
            raise HTTPException(400, "Brand not found")
        model = db.get(PhoneModel, model_id)
        if not model:
            raise HTTPException(400, "Phone model not found")
        if model.brand_id != brand.id:
            raise HTTPException(400, "Phone model does not belong to the selected brand")
        return mode, brand.id, model.id, []
    if mode == 'MULTIPLE_MODELS':
        if brand_id or model_id:
            raise HTTPException(400, "brand_id and model_id must be empty for MULTIPLE_MODELS compatibility")
        if not pairs:
            raise HTTPException(400, "At least one brand/model compatibility pair is required for MULTIPLE_MODELS")
        seen = set()
        normalized = []
        primary_idx: int | None = None
        for idx, (pair_brand_id, pair_model_id, is_primary) in enumerate(pairs):
            if not pair_brand_id or not pair_model_id:
                raise HTTPException(400, "Each compatibility row requires both brand_id and model_id")
            brand = db.get(Brand, pair_brand_id)
            if not brand:
                raise HTTPException(400, "Brand not found")
            model = db.get(PhoneModel, pair_model_id)
            if not model:
                raise HTTPException(400, "Phone model not found")
            if model.brand_id != brand.id:
                raise HTTPException(400, "Phone model does not belong to the selected brand")
            key = (brand.id, model.id)
            if key in seen:
                raise HTTPException(400, "Duplicate compatibility pair")
            seen.add(key)
            if is_primary and primary_idx is None:
                primary_idx = len(normalized)
            normalized.append((brand.id, model.id, False))
        # Ensure exactly one primary pair (default to the first pair).
        chosen_primary = primary_idx if primary_idx is not None else 0
        final_pairs = [
            (b, m, i == chosen_primary)
            for i, (b, m, _) in enumerate(normalized)
        ]
        return mode, None, None, final_pairs
    # PART_CONNECTOR_BASED / UNIVERSAL
    if brand_id or model_id:
        raise HTTPException(400, f"brand_id and model_id must be empty for {mode} compatibility")
    if pairs:
        raise HTTPException(400, f"item_compatibility must be empty for {mode} compatibility")
    return mode, None, None, []


def _compat_pairs_out(item) -> list[dict]:
    rows = sorted(
        list(getattr(item, 'compatibility_rows', None) or []),
        key=lambda r: (not bool(getattr(r, 'is_primary', False)), r.created_at),
    )
    out = []
    for row in rows:
        brand = getattr(row, 'brand_ref', None)
        model = getattr(row, 'model_ref', None)
        out.append({
            "brand_id": str(row.brand_id),
            "brand_name": brand.name if brand else None,
            "model_id": str(row.model_id),
            "model_name": model.name if model else None,
            "is_primary": bool(getattr(row, 'is_primary', False)),
        })
    return out


def _item_has_movements(db: Session, item_id) -> bool:
    return db.scalar(select(StockMovement.id).where(StockMovement.item_id == item_id).limit(1)) is not None


def _out(item, barcodes, *, has_movements: bool | None = None):
    # Admin item-master responses may include the active default warranty. Never expose
    # purchase cost or profit through this endpoint.
    default = getattr(item, "_warranty_default", None)
    brand_ref = getattr(item, 'brand_ref', None)
    model_ref = getattr(item, 'model_ref', None)
    return {"item_id": str(item.id), "item_code": item.item_code, "description": item.description,
            "quality_description": item.quality_description,
            "has_stock_movements": bool(has_movements),
            "brand": item.brand, "model": item.model, "compatible_models": item.compatible_models, "category_id": str(item.category_id),
            "item_type_id": str(item.item_type_id) if item.item_type_id else None,
            "item_kind": item.item_kind or "POS",
            "tracking_method": item.tracking_method or "QUANTITY_FIFO",
            "compatibility_mode": item.compatibility_mode,
            "brand_id": str(item.brand_id) if item.brand_id else None,
            "brand_name": brand_ref.name if brand_ref else None,
            "model_id": str(item.model_id) if item.model_id else None,
            "model_name": model_ref.name if model_ref else None,
            "item_compatibility": _compat_pairs_out(item),
            "master_sale_price": item.master_sale_price,
            "low_stock_threshold": item.low_stock_threshold,
            "version": item.version, "is_active": item.is_active,
            "barcodes": [b.barcode for b in barcodes],
            "warranty_default": (
                {"warranty_type": default.warranty_type, "duration_value": default.duration_value,
                 "custom_rule": default.custom_rule, "is_active": default.is_active}
                if default else None
            )}

@router.post("")
def create_item(payload: ItemCreateIn, user: User = Depends(require_any_permission("ITEM_ADD", "ITEM_EDIT")), db: Session = Depends(db_session)):
    category = db.get(Category, payload.category_id)
    if not category:
        raise HTTPException(400, "Category not found")
    _validate_item_category_kind(category, payload.item_kind)
    item_type = db.get(ItemType, payload.item_type_id) if payload.item_type_id else None
    if payload.item_type_id and not item_type:
        raise HTTPException(400, "Item type not found")
    if item_type and item_type.category_id and item_type.category_id != payload.category_id:
        raise HTTPException(400, "This item type belongs to a different category")
    description = payload.description.strip()
    if db.scalar(select(Item.id).where(func.lower(Item.description) == description.lower())):
        raise HTTPException(422, "Item with this name already exists")
    tracking_method = _normalize_tracking_method(payload.tracking_method)
    if payload.item_kind == "REPAIR" and tracking_method == "IMEI":
        raise HTTPException(400, "REPAIR items cannot use IMEI tracking")
    if payload.item_kind == "CONSUMABLE" and tracking_method != "QUANTITY_FIFO":
        raise HTTPException(400, "CONSUMABLE items must use QUANTITY_FIFO tracking")
    if payload.item_code and user.role.code.upper() != 'ADMIN':
        raise HTTPException(403, 'Preserving an imported item code is Admin-only')
    if payload.item_code:
        code = payload.item_code.strip()
    else:
        # Chunk 6b — categories with a code_prefix allocate e.g. IMD0001.
        # Imported items may already own codes such as LVT0042: skip any number that is taken.
        for _ in range(10000):
            if category.code_prefix:
                code = NumberingService.next_number(
                    db, category.code_prefix, str(user.branch_id),
                    label=category.code_prefix, sep="", width=4,
                )
            else:
                code = NumberingService.next_number(db, "ITEM", str(user.branch_id), label="LVT", sep="", width=4)
            if not db.scalar(select(Item.id).where(Item.item_code == code)):
                break
        else:
            raise HTTPException(500, "Could not allocate a free item code")
    if db.scalar(select(Item.id).where(Item.item_code==code)):
        raise HTTPException(409, 'Item code already exists')
    compat_mode, compat_brand_id, compat_model_id, compat_pairs = _validate_compatibility(
        db, payload.item_kind, payload.compatibility_mode, payload.brand_id, payload.model_id,
        payload.item_compatibility,
    )
    quality_description = (payload.quality_description or "").strip() or None
    item = Item(item_code=code, description=description, quality_description=quality_description,
                brand=payload.brand, model=payload.model, compatible_models=(payload.compatible_models or None),
                category_id=payload.category_id, item_type_id=payload.item_type_id,
                item_kind=payload.item_kind, tracking_method=tracking_method,
                master_sale_price=payload.master_sale_price,
                low_stock_threshold=payload.low_stock_threshold,
                compatibility_mode=compat_mode, brand_id=compat_brand_id, model_id=compat_model_id)
    db.add(item); db.flush()
    for pair_brand_id, pair_model_id, is_primary in compat_pairs:
        db.add(ItemCompatibility(item_id=item.id, brand_id=pair_brand_id, model_id=pair_model_id, is_primary=is_primary))
    db.flush()
    if payload.barcode:
        db.add(ItemBarcode(item_id=item.id, barcode=payload.barcode.strip(), is_primary=True))
    db.add(AuditLog(branch_id=user.branch_id, actor_user_id=user.id, action_type="ITEM_CREATED",
                    entity_type="ITEM", entity_id=item.id, timestamp=datetime.now(timezone.utc),
                    after_json={"item_code": code, "description": item.description,
                                "tracking_method": item.tracking_method,
                                "compatibility_mode": item.compatibility_mode}))
    db.commit()
    db.refresh(item)
    return _out(item, list(db.scalars(select(ItemBarcode).where(ItemBarcode.item_id == item.id)).all()), has_movements=False)

@router.put("/{item_id}")
def update_item(item_id: str, payload: ItemUpdateIn, user: User = Depends(require_permission("ITEM_EDIT")), db: Session = Depends(db_session)):
    item = db.scalar(select(Item).where(Item.id == item_id).with_for_update())
    if not item: raise HTTPException(404, "Item not found")
    if item.version != payload.version: raise HTTPException(409, "Item was changed by another user; reload before editing")
    description = payload.description.strip()
    duplicate = db.scalar(
        select(Item.id).where(func.lower(Item.description) == description.lower(), Item.id != item.id)
    )
    if duplicate:
        raise HTTPException(422, "Item with this name already exists")
    item_type = db.get(ItemType, payload.item_type_id) if payload.item_type_id else None
    if payload.item_type_id and not item_type:
        raise HTTPException(400, "Item type not found")
    if item_type and item_type.category_id and item_type.category_id != payload.category_id:
        raise HTTPException(400, "This item type belongs to a different category")
    new_kind = payload.item_kind if payload.item_kind is not None else item.item_kind
    category = db.get(Category, payload.category_id)
    if not category:
        raise HTTPException(400, "Category not found")
    _validate_item_category_kind(category, new_kind)
    fields_set = payload.model_fields_set
    old_tracking = item.tracking_method or "QUANTITY_FIFO"
    if "tracking_method" in fields_set and payload.tracking_method is not None:
        new_tracking = _normalize_tracking_method(payload.tracking_method)
    else:
        new_tracking = old_tracking
    tracking_changed = new_tracking != old_tracking
    override_reason = (payload.override_reason or payload.reason or "").strip()
    if new_kind == "REPAIR" and new_tracking == "IMEI":
        raise HTTPException(400, "REPAIR items cannot use IMEI tracking")
    if new_kind == "CONSUMABLE" and new_tracking != "QUANTITY_FIFO":
        raise HTTPException(400, "CONSUMABLE items must use QUANTITY_FIFO tracking")
    if payload.admin_override and user.role.code.upper() != "ADMIN":
        raise HTTPException(403, "Admin only")
    if tracking_changed:
        has_movements = db.scalar(
            select(StockMovement.id).where(StockMovement.item_id == item.id).limit(1)
        ) is not None
        if has_movements:
            if not payload.admin_override:
                raise HTTPException(
                    400,
                    "Cannot change tracking_method for an item with existing stock movements; admin_override and a reason are required",
                )
            if not override_reason:
                raise HTTPException(400, "Override reason is required to change tracking_method")
            if user.role.code.upper() != "ADMIN":
                raise HTTPException(403, "Admin only")
    mode_provided = 'compatibility_mode' in fields_set
    mode_raw = payload.compatibility_mode if mode_provided else item.compatibility_mode
    mode_norm = _normalize_compatibility_mode(mode_raw)
    mode_changed = mode_norm != item.compatibility_mode
    if 'brand_id' in fields_set:
        candidate_brand_id = payload.brand_id
    elif mode_changed:
        candidate_brand_id = None
    else:
        candidate_brand_id = item.brand_id
    if 'model_id' in fields_set:
        candidate_model_id = payload.model_id
    elif mode_changed:
        candidate_model_id = None
    else:
        candidate_model_id = item.model_id
    if mode_changed and mode_norm in {'MULTIPLE_MODELS', 'PART_CONNECTOR_BASED', 'UNIVERSAL'}:
        # Switching away from MODEL_SPECIFIC clears the item-level brand/model.
        candidate_brand_id = None
        candidate_model_id = None
    old_pairs = [(row.brand_id, row.model_id, bool(getattr(row, 'is_primary', False))) for row in item.compatibility_rows]
    if 'item_compatibility' in fields_set:
        candidate_pairs = payload.item_compatibility or []
    elif mode_changed:
        candidate_pairs = []
    else:
        candidate_pairs = old_pairs
    compat_mode, compat_brand_id, compat_model_id, compat_pairs = _validate_compatibility(
        db, new_kind, mode_raw, candidate_brand_id, candidate_model_id, candidate_pairs,
    )
    before = {"description": item.description, "brand": item.brand, "model": item.model,
              "category_id": str(item.category_id), "item_type_id": str(item.item_type_id) if item.item_type_id else None,
              "item_kind": item.item_kind,
              "tracking_method": old_tracking,
              "compatibility_mode": item.compatibility_mode,
              "brand_id": str(item.brand_id) if item.brand_id else None,
              "model_id": str(item.model_id) if item.model_id else None,
              "master_sale_price": str(item.master_sale_price) if item.master_sale_price is not None else None,
              "low_stock_threshold": item.low_stock_threshold}
    item.description = description
    if 'quality_description' in fields_set:
        item.quality_description = (payload.quality_description or "").strip() or None
    item.brand = payload.brand; item.model = payload.model; item.compatible_models = (payload.compatible_models or None)
    item.category_id = payload.category_id; item.item_type_id = payload.item_type_id
    item.item_kind = new_kind
    item.tracking_method = new_tracking
    item.compatibility_mode = compat_mode
    item.brand_id = compat_brand_id
    item.model_id = compat_model_id
    if compat_pairs != old_pairs:
        item.compatibility_rows.clear()
        db.flush()
        for pair_brand_id, pair_model_id, is_primary in compat_pairs:
            item.compatibility_rows.append(ItemCompatibility(brand_id=pair_brand_id, model_id=pair_model_id, is_primary=is_primary))
    elif compat_mode != 'MULTIPLE_MODELS' and item.compatibility_rows:
        item.compatibility_rows.clear()
        db.flush()
    item.master_sale_price = payload.master_sale_price
    item.low_stock_threshold = payload.low_stock_threshold
    item.version += 1
    db.add(AuditLog(branch_id=user.branch_id, actor_user_id=user.id, action_type="ITEM_EDITED",
                    entity_type="ITEM", entity_id=item.id, timestamp=datetime.now(timezone.utc),
                    before_json=before, after_json={"version": item.version, "low_stock_threshold": item.low_stock_threshold,
                                                    "tracking_method": item.tracking_method,
                                                    "compatibility_mode": item.compatibility_mode}))
    if tracking_changed:
        db.add(AuditLog(
            branch_id=user.branch_id, actor_user_id=user.id, action_type="ITEM_TRACKING_METHOD_CHANGED",
            entity_type="ITEM", entity_id=item.id, timestamp=datetime.now(timezone.utc),
            reason=override_reason or None,
            before_json={"tracking_method": old_tracking},
            after_json={"tracking_method": new_tracking, "admin_override": bool(payload.admin_override)},
        ))
    db.commit()
    db.refresh(item)
    bars=list(db.scalars(select(ItemBarcode).where(ItemBarcode.item_id == item.id)).all())
    return _out(item,bars,has_movements=_item_has_movements(db, item.id))

@router.delete('/{item_id}')
def deactivate_item(item_id: str, user: User = Depends(require_permission('ITEM_DELETE')), db: Session = Depends(db_session)):
    """Soft delete: hide from POS/masters but keep history. Admin only."""
    if user.role.code.upper() != 'ADMIN':
        raise HTTPException(403, 'Admin only')
    item = db.scalar(select(Item).where(Item.id == item_id).with_for_update())
    if not item:
        raise HTTPException(404, 'Item not found')
    if not item.is_active:
        return {'item_id': str(item.id), 'is_active': False, 'already_inactive': True}
    stock = db.scalar(select(func.coalesce(func.sum(StockMovement.quantity_delta), 0)).where(StockMovement.item_id == item.id)) or 0
    if stock > 0:
        raise HTTPException(409, f'Cannot deactivate: {stock} unit(s) in stock')
    pending_lines = db.scalar(
        select(func.count(PurchaseLine.id))
        .join(Purchase, Purchase.id == PurchaseLine.purchase_id)
        .where(PurchaseLine.item_id == item.id, Purchase.status == 'PENDING_COST')
    ) or 0
    if pending_lines:
        raise HTTPException(409, f'Cannot deactivate: item is on {pending_lines} purchase line(s) awaiting cost review')
    pending_repairs = db.scalar(
        select(func.count(RepairPart.id))
        .join(Repair, Repair.id == RepairPart.repair_id)
        .where(RepairPart.item_id == item.id, Repair.status.notin_(['DELIVERED', 'RETURNED TO CUSTOMER', 'CANCELLED']))
    ) or 0
    if pending_repairs:
        raise HTTPException(409, f'Cannot deactivate: item is used by {pending_repairs} open repair(s)')
    item.is_active = False
    item.version += 1
    db.add(AuditLog(
        branch_id=user.branch_id, actor_user_id=user.id, action_type='ITEM_DEACTIVATED',
        entity_type='ITEM', entity_id=item.id, timestamp=datetime.now(timezone.utc),
        before_json={'item_code': item.item_code, 'description': item.description, 'is_active': True},
        after_json={'is_active': False, 'stock': str(stock)},
    ))
    db.commit()
    return {'item_id': str(item.id), 'is_active': False}


@router.post('/{item_id}/reactivate')
def reactivate_item(item_id: str, user: User = Depends(require_permission('ITEM_EDIT')), db: Session = Depends(db_session)):
    """Restore a soft-deleted item to the active master. Admin only, audited."""
    if user.role.code.upper() != 'ADMIN':
        raise HTTPException(403, 'Admin only')
    item = db.scalar(select(Item).where(Item.id == item_id).with_for_update())
    if not item:
        raise HTTPException(404, 'Item not found')
    if item.is_active:
        return {'item_id': str(item.id), 'is_active': True, 'already_active': True}
    item.is_active = True
    item.version += 1
    db.add(AuditLog(
        branch_id=user.branch_id, actor_user_id=user.id, action_type='ITEM_REACTIVATED',
        entity_type='ITEM', entity_id=item.id, timestamp=datetime.now(timezone.utc),
        before_json={'item_code': item.item_code, 'description': item.description, 'is_active': False},
        after_json={'is_active': True, 'needs_admin_review': item.needs_admin_review},
    ))
    db.commit()
    return {'item_id': str(item.id), 'is_active': True}


@router.post("/{item_id}/barcodes")
def add_barcode(item_id: str, payload: BarcodeIn, user: User = Depends(require_permission("ITEM_EDIT")), db: Session = Depends(db_session)):
    item=db.scalar(select(Item).where(Item.id==item_id).with_for_update())
    if not item: raise HTTPException(404,"Item not found")
    existing=db.scalar(select(ItemBarcode).where(ItemBarcode.barcode==payload.barcode.strip()))
    if existing and existing.item_id != item.id: raise HTTPException(409,"Barcode already belongs to another item")
    if existing: raise HTTPException(409,"Barcode already exists for this item")
    if payload.is_primary:
        for b in db.scalars(select(ItemBarcode).where(ItemBarcode.item_id==item.id).with_for_update()).all(): b.is_primary=False
    b=ItemBarcode(item_id=item.id, barcode=payload.barcode.strip(), is_primary=payload.is_primary)
    db.add(b); db.add(AuditLog(branch_id=user.branch_id,actor_user_id=user.id,action_type="ITEM_BARCODE_ADDED",entity_type="ITEM_BARCODE",entity_id=b.id,timestamp=datetime.now(timezone.utc),after_json={"barcode":b.barcode}))
    try: db.commit()
    except IntegrityError: db.rollback(); raise HTTPException(409,"Barcode already exists")
    return {"barcode":b.barcode,"is_primary":b.is_primary}


@router.put('/{item_id}/warranty-default')
def set_warranty_default(item_id: str, payload: WarrantyDefaultIn,
                         user: User = Depends(require_permission('ITEM_WARRANTY_MANAGE')),
                         db: Session = Depends(db_session)):
    allowed = {'NONE', 'DAYS', 'MONTHS', 'CHECKING ONLY', 'CUSTOM'}
    wt = payload.warranty_type.strip().upper()
    if wt not in allowed:
        raise HTTPException(400, 'Unsupported warranty type')
    if wt in {'NONE', 'CHECKING ONLY'} and (payload.duration_value is not None or payload.custom_rule):
        raise HTTPException(400, 'This warranty type cannot have a duration/custom rule')
    if wt in {'DAYS', 'MONTHS'} and payload.duration_value is None:
        raise HTTPException(400, 'Duration is required for calendar warranty')
    if wt == 'CUSTOM' and not (payload.custom_rule or '').strip():
        raise HTTPException(400, 'Custom rule is required for CUSTOM warranty')
    item = db.scalar(select(Item).where(Item.id == item_id, Item.is_active.is_(True)).with_for_update())
    if not item:
        raise HTTPException(404, 'Item not found')
    defaults = db.scalars(select(WarrantyDefault).where(WarrantyDefault.item_id == item.id, WarrantyDefault.is_active.is_(True)).with_for_update()).all()
    for row in defaults:
        row.is_active = False
    row = WarrantyDefault(item_id=item.id, warranty_type=wt, duration_value=payload.duration_value, custom_rule=payload.custom_rule, is_active=True)
    db.add(row); db.flush()
    from app.models.security import AuditLog
    from datetime import datetime, timezone
    db.add(AuditLog(branch_id=user.branch_id, actor_user_id=user.id, action_type='ITEM_WARRANTY_DEFAULT_CHANGED',
                    entity_type='ITEM', entity_id=item.id, timestamp=datetime.now(timezone.utc),
                    before_json={'active_count': len(defaults)},
                    after_json={'warranty_type': wt, 'duration_value': payload.duration_value, 'custom_rule': payload.custom_rule}))
    db.commit()
    return {'item_id': str(item.id), 'warranty_default': {'warranty_type': wt, 'duration_value': payload.duration_value, 'custom_rule': payload.custom_rule, 'is_active': True}}

@router.get('/{item_id}/variants')
def variants(item_id:str,user:User=Depends(require_permission('STOCK_VIEW')),db:Session=Depends(db_session)):
    from app.models.master import Variant
    rows=db.scalars(select(Variant).where(Variant.item_id==item_id).order_by(Variant.name,Variant.value)).all()
    return [{'variant_id':str(x.id),'name':x.name,'value':x.value} for x in rows]

@router.post('/{item_id}/variants')
def add_variant(item_id:str,payload:dict,user:User=Depends(require_permission('ITEM_EDIT')),db:Session=Depends(db_session)):
    from app.models.master import Variant
    name=str(payload.get('name','')).strip(); value=str(payload.get('value','')).strip()
    if not name or not value: raise HTTPException(400,'Variant name and value are required')
    item=db.get(Item,item_id)
    if not item: raise HTTPException(404,'Item not found')
    if db.scalar(select(Variant.id).where(Variant.item_id==item.id,Variant.name==name,Variant.value==value)): raise HTTPException(409,'Variant already exists')
    row=Variant(item_id=item.id,name=name,value=value); db.add(row); db.add(AuditLog(branch_id=user.branch_id,actor_user_id=user.id,action_type='ITEM_VARIANT_ADDED',entity_type='ITEM_VARIANT',entity_id=row.id,timestamp=datetime.now(timezone.utc),after_json={'name':name,'value':value},source_transaction_id=item.id)); db.commit(); return {'variant_id':str(row.id),'name':name,'value':value}

@router.post('/categories')
def create_category(payload:dict,user:User=Depends(require_permission('ITEM_CATEGORY_MANAGE')),db:Session=Depends(db_session)):
    name=str(payload.get('name','')).strip(); parent_id=payload.get('parent_id')
    if not name: raise HTTPException(400,'Category name is required')
    if len(name) > 120: raise HTTPException(400,'Category name is too long (max 120 characters)')
    if parent_id and not db.get(Category, parent_id): raise HTTPException(400,'Parent category not found')
    code_prefix = _normalize_prefix(payload.get('code_prefix'), 'code_prefix')
    unit_prefix = _normalize_prefix(payload.get('unit_prefix'), 'unit_prefix')
    _assert_prefix_unique(db, 'code_prefix', code_prefix)
    _assert_prefix_unique(db, 'unit_prefix', unit_prefix)
    category_kind_provided = 'category_kind' in payload and payload.get('category_kind') not in (None, '')
    category_kind = _normalize_category_kind(payload.get('category_kind'), default='POS')
    row=Category(name=name,parent_id=parent_id or None,code_prefix=code_prefix,unit_prefix=unit_prefix,
                 category_kind=category_kind,category_kind_explicit=bool(category_kind_provided)); db.add(row); db.flush()
    db.add(AuditLog(branch_id=user.branch_id,actor_user_id=user.id,action_type='CATEGORY_CREATED',entity_type='CATEGORY',entity_id=row.id,timestamp=datetime.now(timezone.utc),after_json={'name':row.name,'parent_id':str(row.parent_id) if row.parent_id else None,'code_prefix':row.code_prefix,'unit_prefix':row.unit_prefix,'category_kind':row.category_kind,'category_kind_explicit':row.category_kind_explicit}))
    try: db.commit()
    except IntegrityError: db.rollback(); raise HTTPException(409,'Category name already exists under this parent')
    return {'id':str(row.id),'name':row.name,'parent_id':str(row.parent_id) if row.parent_id else None,
            'code_prefix':row.code_prefix,'unit_prefix':row.unit_prefix,
            'category_kind':row.category_kind,'category_kind_explicit':row.category_kind_explicit,'warning':None}


@router.put('/categories/{category_id}')
def update_category(category_id:str,payload:dict,user:User=Depends(require_permission('ITEM_CATEGORY_MANAGE')),db:Session=Depends(db_session)):
    row=db.get(Category,category_id)
    if not row: raise HTTPException(404,'Category not found')
    name=str(payload.get('name','')).strip()
    if not name: raise HTTPException(400,'Category name is required')
    if len(name) > 120: raise HTTPException(400,'Category name is too long (max 120 characters)')
    parent_raw=payload.get('parent_id') or None
    parent_id=None
    if parent_raw:
        if str(parent_raw)==str(row.id): raise HTTPException(400,'A category cannot be its own parent')
        parent=db.get(Category,parent_raw)
        if not parent: raise HTTPException(400,'Parent category not found')
        cursor=parent; seen:set[str]=set()
        while cursor is not None and str(cursor.id) not in seen:
            if cursor.id==row.id: raise HTTPException(400,'Category parent would create a loop')
            seen.add(str(cursor.id))
            cursor=db.get(Category,cursor.parent_id) if cursor.parent_id else None
        parent_id=parent.id
    old_code_prefix, old_unit_prefix = row.code_prefix, row.unit_prefix
    if 'code_prefix' in payload:
        new_code_prefix = _normalize_prefix(payload.get('code_prefix'), 'code_prefix')
    else:
        new_code_prefix = old_code_prefix
    if 'unit_prefix' in payload:
        new_unit_prefix = _normalize_prefix(payload.get('unit_prefix'), 'unit_prefix')
    else:
        new_unit_prefix = old_unit_prefix
    if new_code_prefix != old_code_prefix:
        _assert_prefix_unique(db, 'code_prefix', new_code_prefix, exclude_id=row.id)
    if new_unit_prefix != old_unit_prefix:
        _assert_prefix_unique(db, 'unit_prefix', new_unit_prefix, exclude_id=row.id)
    item_count = db.scalar(select(func.count(Item.id)).where(Item.category_id == row.id)) or 0
    warning = None
    if (new_code_prefix != old_code_prefix or new_unit_prefix != old_unit_prefix) and item_count:
        warning = f"{item_count} item(s) already use this category; prefix changes apply only to new codes/units."
    old_category_kind = row.category_kind or 'POS'
    if 'category_kind' in payload and payload.get('category_kind') not in (None, ''):
        new_category_kind = _normalize_category_kind(payload.get('category_kind'))
        new_category_kind_explicit = True
    else:
        new_category_kind = old_category_kind
        new_category_kind_explicit = bool(getattr(row, 'category_kind_explicit', False))
    before={'name':row.name,'parent_id':str(row.parent_id) if row.parent_id else None,
            'code_prefix':old_code_prefix,'unit_prefix':old_unit_prefix,
            'category_kind':old_category_kind}
    row.name=name; row.parent_id=parent_id
    row.code_prefix=new_code_prefix; row.unit_prefix=new_unit_prefix
    row.category_kind=new_category_kind
    row.category_kind_explicit=new_category_kind_explicit
    row.version += 1
    db.add(AuditLog(branch_id=user.branch_id,actor_user_id=user.id,action_type='CATEGORY_UPDATED',entity_type='CATEGORY',entity_id=row.id,timestamp=datetime.now(timezone.utc),before_json=before,after_json={'name':row.name,'parent_id':str(row.parent_id) if row.parent_id else None,'code_prefix':row.code_prefix,'unit_prefix':row.unit_prefix,'category_kind':row.category_kind,'category_kind_explicit':row.category_kind_explicit}))
    if new_code_prefix != old_code_prefix or new_unit_prefix != old_unit_prefix:
        db.add(AuditLog(branch_id=user.branch_id,actor_user_id=user.id,action_type='CATEGORY_PREFIX_CHANGED',entity_type='CATEGORY',entity_id=row.id,timestamp=datetime.now(timezone.utc),before_json={'code_prefix':old_code_prefix,'unit_prefix':old_unit_prefix},after_json={'code_prefix':new_code_prefix,'unit_prefix':new_unit_prefix}))
    try: db.commit()
    except IntegrityError: db.rollback(); raise HTTPException(409,'Category name already exists under this parent')
    return {'id':str(row.id),'name':row.name,'parent_id':str(row.parent_id) if row.parent_id else None,
            'code_prefix':row.code_prefix,'unit_prefix':row.unit_prefix,
            'category_kind':row.category_kind,'category_kind_explicit':row.category_kind_explicit,'warning':warning}


@router.delete('/categories/{category_id}')
def delete_category(category_id:str,user:User=Depends(require_permission('ITEM_CATEGORY_MANAGE')),db:Session=Depends(db_session)):
    row=db.get(Category,category_id)
    if not row: raise HTTPException(404,'Category not found')
    item_count=db.scalar(select(func.count(Item.id)).where(Item.category_id==row.id)) or 0
    if item_count: raise HTTPException(409,f'{item_count} item(s) use this category')
    type_count=db.scalar(select(func.count(ItemType.id)).where(ItemType.category_id==row.id)) or 0
    if type_count: raise HTTPException(409,f'{type_count} item type(s) use this category')
    child_count=db.scalar(select(func.count(Category.id)).where(Category.parent_id==row.id)) or 0
    if child_count: raise HTTPException(409,f'Category has {child_count} child categor{"y" if child_count==1 else "ies"}')
    db.add(AuditLog(branch_id=user.branch_id,actor_user_id=user.id,action_type='CATEGORY_DELETED',entity_type='CATEGORY',entity_id=row.id,timestamp=datetime.now(timezone.utc),before_json={'name':row.name,'parent_id':str(row.parent_id) if row.parent_id else None}))
    db.delete(row); db.commit()
    return {'id':str(row.id),'deleted':True}


@router.post('/item-types')
def create_item_type(payload:dict,user:User=Depends(require_permission('ITEM_CATEGORY_MANAGE')),db:Session=Depends(db_session)):
    code=str(payload.get('code','')).strip(); name=str(payload.get('name','')).strip(); serialized=bool(payload.get('is_serialized',False))
    category_raw=payload.get('category_id') or None
    if not category_raw: raise HTTPException(400,'Category is required for an item type')
    if not db.get(Category, category_raw): raise HTTPException(400,'Category not found')
    if not code or not name: raise HTTPException(400,'Item type code and name are required')
    if len(code) > 50 or len(name) > 120: raise HTTPException(400,'Item type code or name is too long')
    if db.scalar(select(ItemType.id).where(func.lower(ItemType.code) == code.lower())):
        raise HTTPException(409,'Item type code already exists')
    row=ItemType(code=code,name=name,is_serialized=serialized,category_id=category_raw); db.add(row); db.flush()
    db.add(AuditLog(branch_id=user.branch_id,actor_user_id=user.id,action_type='ITEM_TYPE_CREATED',entity_type='ITEM_TYPE',entity_id=row.id,timestamp=datetime.now(timezone.utc),after_json={'code':row.code,'name':row.name,'is_serialized':row.is_serialized,'category_id':str(row.category_id) if row.category_id else None}))
    try: db.commit()
    except IntegrityError: db.rollback(); raise HTTPException(409,'Item type code already exists')
    return {'id':str(row.id),'code':row.code,'name':row.name,'is_serialized':row.is_serialized,'category_id':str(row.category_id) if row.category_id else None}


@router.put('/item-types/{type_id}')
def update_item_type(type_id:str,payload:dict,user:User=Depends(require_permission('ITEM_CATEGORY_MANAGE')),db:Session=Depends(db_session)):
    row=db.get(ItemType,type_id)
    if not row: raise HTTPException(404,'Item type not found')
    code=str(payload.get('code',row.code)).strip(); name=str(payload.get('name',row.name)).strip()
    serialized=bool(payload.get('is_serialized',row.is_serialized))
    category_raw=payload.get('category_id', row.category_id) or None
    if not category_raw: raise HTTPException(400,'Category is required for an item type')
    if not db.get(Category, category_raw): raise HTTPException(400,'Category not found')
    if not code or not name: raise HTTPException(400,'Item type code and name are required')
    if len(code) > 50 or len(name) > 120: raise HTTPException(400,'Item type code or name is too long')
    duplicate=db.scalar(select(ItemType.id).where(func.lower(ItemType.code)==code.lower(),ItemType.id!=row.id))
    if duplicate: raise HTTPException(409,'Item type code already exists')
    item_count=db.scalar(select(func.count(Item.id)).where(Item.item_type_id==row.id)) or 0
    warning=None
    if serialized != row.is_serialized and item_count:
        warning=f'{item_count} item(s) already use this type; changing the serialized setting can affect IMEI handling.'
    before={'code':row.code,'name':row.name,'is_serialized':row.is_serialized,'category_id':str(row.category_id) if row.category_id else None}
    row.code=code; row.name=name; row.is_serialized=serialized; row.category_id=category_raw
    db.add(AuditLog(branch_id=user.branch_id,actor_user_id=user.id,action_type='ITEM_TYPE_UPDATED',entity_type='ITEM_TYPE',entity_id=row.id,timestamp=datetime.now(timezone.utc),before_json=before,after_json={'code':row.code,'name':row.name,'is_serialized':row.is_serialized,'category_id':str(row.category_id) if row.category_id else None,'item_count':int(item_count)}))
    try: db.commit()
    except IntegrityError: db.rollback(); raise HTTPException(409,'Item type code already exists')
    return {'id':str(row.id),'code':row.code,'name':row.name,'is_serialized':row.is_serialized,'category_id':str(row.category_id) if row.category_id else None,'warning':warning}


@router.delete('/item-types/{type_id}')
def delete_item_type(type_id:str,user:User=Depends(require_permission('ITEM_CATEGORY_MANAGE')),db:Session=Depends(db_session)):
    row=db.get(ItemType,type_id)
    if not row: raise HTTPException(404,'Item type not found')
    item_count=db.scalar(select(func.count(Item.id)).where(Item.item_type_id==row.id)) or 0
    if item_count: raise HTTPException(409,f'{item_count} item(s) use this item type')
    db.add(AuditLog(branch_id=user.branch_id,actor_user_id=user.id,action_type='ITEM_TYPE_DELETED',entity_type='ITEM_TYPE',entity_id=row.id,timestamp=datetime.now(timezone.utc),before_json={'code':row.code,'name':row.name,'is_serialized':row.is_serialized}))
    db.delete(row); db.commit()
    return {'id':str(row.id),'deleted':True}


@router.get('/{item_id}')
def get_item(item_id: str, user: User = Depends(require_any_permission("ITEM_VIEW", "ITEM_EDIT", "STOCK_VIEW")),
             db: Session = Depends(db_session)):
    try:
        item_uuid = uuid.UUID(item_id)
    except (ValueError, TypeError):
        raise HTTPException(404, "Item not found")
    item = db.scalar(select(Item).where(Item.id == item_uuid))
    if not item:
        raise HTTPException(404, "Item not found")
    item._warranty_default = db.scalar(
        select(WarrantyDefault)
        .where(WarrantyDefault.item_id == item.id, WarrantyDefault.is_active.is_(True))
        .order_by(WarrantyDefault.created_at.desc())
    )
    bars = list(db.scalars(select(ItemBarcode).where(ItemBarcode.item_id == item.id)).all())
    return _out(item, bars, has_movements=_item_has_movements(db, item.id))
