from datetime import date, datetime
from decimal import Decimal
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session, selectinload
from app.api.deps import db_session, require_permission
from uuid import UUID
from app.models.master import User, Item, ItemBarcode, Brand, PhoneModel, ItemCompatibility, Category
from app.models.inventory import StockMovement, WarrantyHolding, SerializedUnit, PurchaseLot
from app.services.stock_movements import list_movements
from app.services.unit_tracking import fifo_next_lot_id, is_unit_tracked

router=APIRouter(prefix="/inventory",tags=["inventory"])


def _item_search_clause(term: str):
    """Match a single search token across code, name, legacy fields, barcodes, and structured brand/model/compat."""
    like = f"%{term}%"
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
    barcode_match = (
        select(ItemBarcode.id)
        .where(ItemBarcode.item_id == Item.id, or_(ItemBarcode.barcode == term, ItemBarcode.barcode.ilike(like)))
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
        barcode_match,
    )


def _compat_summary(item: Item) -> list[dict]:
    rows = sorted(
        list(getattr(item, "compatibility_rows", None) or []),
        key=lambda r: (not bool(getattr(r, "is_primary", False)), r.created_at),
    )
    return [
        {
            "brand_id": str(row.brand_id),
            "brand_name": row.brand_ref.name if getattr(row, "brand_ref", None) else None,
            "model_id": str(row.model_id),
            "model_name": row.model_ref.name if getattr(row, "model_ref", None) else None,
            "is_primary": bool(getattr(row, "is_primary", False)),
        }
        for row in rows
    ]


@router.get("/items/search")
def search_items(q:str=Query(default="",max_length=120),limit:int=20,
                 kind:str|None=Query(default=None),category_id:str|None=None,item_type_id:str|None=None,
                 user:User=Depends(require_permission("STOCK_VIEW")),db:Session=Depends(db_session)):
    q=q.strip()
    stmt=select(Item).options(
        selectinload(Item.warranty_defaults),
        selectinload(Item.brand_ref),
        selectinload(Item.model_ref),
        selectinload(Item.compatibility_rows),
    ).where(Item.is_active.is_(True))
    # Chunk 42 — POS only sees POS items; repair parts are requested with
    # kind=REPAIR. Purchases deliberately omit kind so any item can add stock.
    if kind:
        kind_code=kind.strip().upper()
        if kind_code not in ('POS','REPAIR','CONSUMABLE'):
            raise HTTPException(400,'kind must be POS, REPAIR or CONSUMABLE')
        stmt=stmt.where(Item.item_kind==kind_code)
    if category_id:
        if kind:
            cat = db.get(Category, category_id)
            if cat is None:
                return []
            cat_kind = cat.category_kind or "POS"
            cat_explicit = bool(getattr(cat, "category_kind_explicit", False))
            if cat_kind != kind.strip().upper() and not (not cat_explicit and cat_kind == "POS" and kind.strip().upper() != "POS"):
                return []
        stmt=stmt.where(Item.category_id==category_id)
    if item_type_id:
        stmt=stmt.where(Item.item_type_id==item_type_id)
    if q:
        tokens = [t for t in q.split() if t]
        if len(tokens) > 1:
            stmt = stmt.where(or_(
                _item_search_clause(q),
                and_(*[_item_search_clause(tok) for tok in tokens]),
            ))
        else:
            stmt = stmt.where(_item_search_clause(q))
    stock_expr = func.coalesce(select(func.sum(StockMovement.quantity_delta)).where(StockMovement.branch_id==user.branch_id, StockMovement.item_id==Item.id).scalar_subquery(), 0)
    rows=db.scalars(stmt.order_by((stock_expr <= 0), Item.description).limit(min(limit,50))).all()
    item_ids=[item.id for item in rows]
    stock_map: dict = {}
    held_map: dict = {}
    if item_ids:
        stock_rows=db.execute(
            select(StockMovement.item_id, func.coalesce(func.sum(StockMovement.quantity_delta), 0))
            .where(StockMovement.branch_id==user.branch_id, StockMovement.item_id.in_(item_ids))
            .group_by(StockMovement.item_id)
        ).all()
        stock_map={item_id: Decimal(total or 0) for item_id, total in stock_rows}
        # W-03: warranty holdings are customer items kept separate from shop
        # sellable stock. Report them alongside (never inside) stock so
        # availability stays correct.
        held_rows=db.execute(
            select(WarrantyHolding.item_id, func.coalesce(func.sum(WarrantyHolding.quantity), 0))
            .where(WarrantyHolding.branch_id==user.branch_id, WarrantyHolding.item_id.in_(item_ids), WarrantyHolding.quantity > 0)
            .group_by(WarrantyHolding.item_id)
        ).all()
        held_map={item_id: Decimal(total or 0) for item_id, total in held_rows}
    result=[]
    for item in rows:
        stock=stock_map.get(item.id, Decimal(0))
        held=held_map.get(item.id, Decimal(0))
        warranty=next(
            (w for w in sorted(item.warranty_defaults, key=lambda w: w.created_at, reverse=True) if w.is_active),
            None,
        )
        tracking_method = item.tracking_method or "QUANTITY_FIFO"
        brand_ref = getattr(item, "brand_ref", None)
        model_ref = getattr(item, "model_ref", None)
        result.append({
            "item_id": str(item.id),
            "item_code": item.item_code,
            "description": item.description,
            "quality_description": item.quality_description,
            "brand": item.brand,
            "model": item.model,
            "compatible_models": item.compatible_models,
            "compatibility_mode": item.compatibility_mode,
            "brand_id": str(item.brand_id) if item.brand_id else None,
            "brand_name": brand_ref.name if brand_ref else None,
            "model_id": str(item.model_id) if item.model_id else None,
            "model_name": model_ref.name if model_ref else None,
            "item_compatibility": _compat_summary(item),
            "sale_price": item.master_sale_price,
            "stock": stock,
            "held_stock": held,
            "warranty_held": held,
            "available_stock": stock,
            "is_serialized": tracking_method in ("IMEI", "INDIVIDUAL_UNIT"),
            "tracking_method": tracking_method,
            "item_kind": item.item_kind or "POS",
            "warranty_default": (
                {"warranty_type": warranty.warranty_type, "duration_value": warranty.duration_value, "custom_rule": warranty.custom_rule}
                if warranty else None
            ),
        })
    return result

@router.get("/items/{item_id}/available-units")
def available_units(item_id: UUID, limit: int = 50,
                    user: User = Depends(require_permission("STOCK_VIEW")),
                    db: Session = Depends(db_session)):
    """Chunk 6b — FIFO-ordered IN_STOCK units for a unit-tracked item."""
    item = db.get(Item, item_id)
    if item is None:
        raise HTTPException(404, "Item not found")
    if not is_unit_tracked(item):
        raise HTTPException(400, "Item does not track units")
    capped = max(1, min(int(limit), 200))
    oldest_lot_id = fifo_next_lot_id(db, branch_id=user.branch_id, item_id=item.id)
    rows = db.execute(
        select(SerializedUnit, PurchaseLot)
        .outerjoin(PurchaseLot, PurchaseLot.id == SerializedUnit.purchase_lot_id)
        .where(
            SerializedUnit.branch_id == user.branch_id,
            SerializedUnit.item_id == item.id,
            SerializedUnit.status == "IN_STOCK",
        )
        .order_by(
            PurchaseLot.lot_date.asc().nulls_last(),
            SerializedUnit.created_at.asc(),
            SerializedUnit.id.asc(),
        )
        .limit(capped)
    ).all()
    is_admin = getattr(getattr(user, "role", None), "code", "").upper() == "ADMIN"
    out = []
    for unit, lot in rows:
        out.append({
            "unit_id": str(unit.id),
            "serial_number": unit.serial_number,
            "purchase_lot_id": str(unit.purchase_lot_id) if unit.purchase_lot_id else None,
            "lot_date": lot.lot_date if lot is not None else None,
            "is_fifo_next": bool(oldest_lot_id is not None and unit.purchase_lot_id == oldest_lot_id),
            "unit_cost": lot.unit_cost if (is_admin and lot is not None) else None,
            "purchase_line_id": str(unit.purchase_line_id) if unit.purchase_line_id else None,
        })
    return out


@router.get("/summary")
def stock_summary(user:User=Depends(require_permission("STOCK_VIEW")),db:Session=Depends(db_session)):
    rows=db.execute(select(Item.id,Item.item_code,Item.description,Item.low_stock_threshold,func.coalesce(func.sum(StockMovement.quantity_delta),0).label("stock")).outerjoin(StockMovement,(StockMovement.item_id==Item.id)&(StockMovement.branch_id==user.branch_id)).where(Item.is_active.is_(True)).group_by(Item.id).order_by(Item.description)).all()
    held_rows=db.execute(
        select(WarrantyHolding.item_id, func.coalesce(func.sum(WarrantyHolding.quantity), 0))
        .where(WarrantyHolding.branch_id==user.branch_id, WarrantyHolding.quantity > 0)
        .group_by(WarrantyHolding.item_id)
    ).all()
    held_map={item_id: Decimal(total or 0) for item_id, total in held_rows}
    out=[]
    for r in rows:
        stock=Decimal(r.stock or 0)
        held=held_map.get(r.id, Decimal(0))
        out.append({"item_id":str(r.id),"item_code":r.item_code,"description":r.description,"low_stock_threshold":r.low_stock_threshold,"stock":stock,"held_stock":held,"warranty_held":held,"available_stock":stock})
    return out


@router.get('/movements')
def stock_movements(
    from_date: date | None = Query(default=None, alias='from'),
    to_date: date | None = Query(default=None, alias='to'),
    movement_type: str | None = None,
    q: str = '',
    limit: int = 500,
    offset: int = 0,
    user: User = Depends(require_permission('STOCK_VIEW')),
    db: Session = Depends(db_session),
):
    """Owner-readable audit trail of every stock change (Chunk 28)."""
    if from_date and to_date and to_date < from_date:
        raise HTTPException(400, 'End date cannot be before start date')
    return list_movements(
        db,
        branch_id=user.branch_id,
        date_from=from_date,
        date_to=to_date,
        movement_type=movement_type,
        q=q,
        limit=limit,
        offset=offset,
    )


@router.get('/movements/export/{file_format}')
def export_stock_movements(
    file_format: str,
    from_date: date | None = Query(default=None, alias='from'),
    to_date: date | None = Query(default=None, alias='to'),
    movement_type: str | None = None,
    q: str = '',
    user: User = Depends(require_permission('STOCK_VIEW')),
    db: Session = Depends(db_session),
):
    fmt = file_format.lower()
    if fmt not in {'xlsx', 'pdf'}:
        raise HTTPException(400, 'Format must be xlsx or pdf')
    if from_date and to_date and to_date < from_date:
        raise HTTPException(400, 'End date cannot be before start date')
    payload = list_movements(
        db,
        branch_id=user.branch_id,
        date_from=from_date,
        date_to=to_date,
        movement_type=movement_type,
        q=q,
        limit=2000,
        offset=0,
    )
    rows: list[list[object]] = [[
        'Date / Time', 'Item Code', 'Description', 'Movement',
        'Qty Change', 'Reference', 'User', 'Reason',
    ]]
    for row in payload['rows']:
        occurred = row['occurred_at']
        if isinstance(occurred, datetime):
            occurred = occurred.strftime('%Y-%m-%d %H:%M')
        delta = row['quantity_delta']
        if isinstance(delta, Decimal):
            delta = float(delta)
        rows.append([
            occurred,
            row['item_code'],
            row['description'],
            row['movement_label'],
            delta,
            row['reference'],
            row['user'] or '',
            row['reason'] or '',
        ])

    from io import BytesIO
    from fastapi.responses import StreamingResponse

    buf = BytesIO()
    if fmt == 'xlsx':
        from openpyxl import Workbook
        wb = Workbook()
        ws = wb.active
        ws.title = 'Stock Movements'
        for line in rows:
            ws.append(line)
        wb.save(buf)
        media = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    else:
        from reportlab.lib import colors
        from reportlab.lib.pagesizes import A4, landscape
        from reportlab.lib.styles import getSampleStyleSheet
        from reportlab.platypus import Paragraph, SimpleDocTemplate, Table, TableStyle
        doc = SimpleDocTemplate(buf, pagesize=landscape(A4))
        styles = getSampleStyleSheet()
        data = [[str(value) for value in line] for line in rows]
        table = Table(data, repeatRows=1)
        table.setStyle(TableStyle([
            ('GRID', (0, 0), (-1, -1), 0.5, colors.black),
            ('BACKGROUND', (0, 0), (-1, 0), colors.lightgrey),
            ('FONTSIZE', (0, 0), (-1, -1), 7),
        ]))
        doc.build([
            Paragraph('Lovely Tech POS - Stock Movements & Audit', styles['Title']),
            table,
        ])
        media = 'application/pdf'
    buf.seek(0)
    filename = f"lovely-tech-stock-movements-{from_date or 'all'}-to-{to_date or 'all'}.{fmt}"
    return StreamingResponse(
        buf,
        media_type=media,
        headers={'Content-Disposition': f'attachment; filename="{filename}"'},
    )


@router.get("/serialized/search")
def search_serialized(q: str = "", item_id: UUID | None = None, status: str | None = None, user: User = Depends(require_permission("STOCK_VIEW")), db: Session = Depends(db_session)):
    from app.models.inventory import SerializedUnit
    stmt = select(SerializedUnit, Item).join(Item, Item.id == SerializedUnit.item_id).where(SerializedUnit.branch_id == user.branch_id, SerializedUnit.serial_number.ilike(f"%{q.strip()}%"))
    if item_id is not None:
        stmt = stmt.where(SerializedUnit.item_id == item_id)
    if status:
        stmt = stmt.where(SerializedUnit.status == status.upper())
    rows = db.execute(stmt.order_by(SerializedUnit.serial_number).limit(50)).all()
    return [{"serialized_unit_id": str(u.id), "serial_number": u.serial_number, "status": u.status, "item_id": str(u.item_id), "item_code": i.item_code, "description": i.description, "tracking_method": (i.tracking_method or "QUANTITY_FIFO")} for u, i in rows]

