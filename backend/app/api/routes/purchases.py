from decimal import Decimal
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import case, func, select
from sqlalchemy.orm import Session
from app.api.deps import db_session, effective_permission_codes, require_permission
from app.models.master import User, Supplier, Item
from app.models.inventory import Purchase, PurchaseLine, SerializedUnit
from app.models.security import AuditLog
from app.schemas.api import PurchaseCostIn, PendingPurchaseLineOut, PurchaseCostCorrectionIn, PurchaseDateCorrectionIn, PurchaseQuantityCorrectionIn, PurchaseReferenceCorrectionIn
from app.schemas.purchases import PurchaseCreateIn, PurchaseDetailLineOut, PurchaseDetailOut, PurchaseHistoryLineOut, PurchaseSummaryOut, PurchaseUpdateIn
from app.services.purchases import PurchaseService
from app.security.reauth import require_admin_reauth

router=APIRouter(prefix="/purchases",tags=["purchases"])


@router.post("")
def create_purchase(payload: PurchaseCreateIn, user: User = Depends(require_permission("PURCHASE_ENTRY")), db: Session = Depends(db_session)):
    is_admin = _is_admin(user)
    can_view_supplier = _can_view_supplier(user, db)
    try:
        purchase = PurchaseService(db).create_purchase(
            branch_id=user.branch_id, actor_user_id=user.id, purchase_date=payload.purchase_date,
            lines=[x.model_dump() for x in payload.lines], reference_no=payload.reference_no, notes=payload.notes,
            supplier_id=payload.supplier_id if can_view_supplier else None,
            admin_side=is_admin, can_assign_supplier=can_view_supplier, idempotency_key=payload.idempotency_key,
        )
        db.commit()
    except ValueError as exc:
        db.rollback(); raise HTTPException(400, str(exc))
    return {"purchase_id": str(purchase.id), "status": purchase.status, "reference_no": purchase.reference_no,
            "purchase_date": purchase.purchase_date, "line_count": len(payload.lines)}

@router.post("/complete-cost")
def complete_cost(payload:PurchaseCostIn,user:User=Depends(require_permission("PURCHASE_COST")),db:Session=Depends(db_session)):
    purchase=db.scalar(select(Purchase).where(Purchase.id==payload.purchase_id,Purchase.branch_id==user.branch_id).with_for_update())
    line=db.scalar(select(PurchaseLine).where(PurchaseLine.id==payload.purchase_line_id,PurchaseLine.purchase_id==payload.purchase_id).with_for_update())
    if not purchase or not line:
        raise HTTPException(404,"Purchase or purchase line not found")
    # H10 — lock the Item row (same order as sales: Item first) before FIFO
    # lot creation so a concurrent sale cannot create NEGATIVE_STOCK that this
    # completion would miss during reconciliation.
    db.scalar(select(Item).where(Item.id==line.item_id).with_for_update())
    if payload.version is None or payload.purchase_version is None: raise HTTPException(409,'Purchase versions are required; reload the record')
    if payload.version is not None and line.version != payload.version: raise HTTPException(409,'Purchase line changed; reload before editing')
    if payload.purchase_version is not None and purchase.version != payload.purchase_version: raise HTTPException(409,'Purchase changed; reload before editing')
    try:
        PurchaseService(db).complete_line_cost(purchase=purchase,line=line,unit_cost=payload.unit_cost,actor_user_id=user.id)
        line.version += 1; purchase.version += 1
        db.commit()
    except ValueError as exc:
        db.rollback(); raise HTTPException(400,str(exc))
    return {"purchase_id":str(purchase.id),"purchase_line_id":str(line.id),"unit_cost":line.unit_cost,"status":purchase.status}


@router.get('/pending-costs', response_model=list[PendingPurchaseLineOut], dependencies=[Depends(require_permission('PURCHASE_COST'))])
def pending_costs(user: User=Depends(require_permission('PURCHASE_COST')), db: Session=Depends(db_session)):
    rows=db.execute(select(Purchase, PurchaseLine).join(PurchaseLine, PurchaseLine.purchase_id==Purchase.id).where(Purchase.branch_id==user.branch_id, PurchaseLine.unit_cost.is_(None)).order_by(Purchase.purchase_date, PurchaseLine.created_at)).all()
    return [PendingPurchaseLineOut(version=l.version,purchase_version=p.version,purchase_id=p.id,purchase_line_id=l.id,purchase_date=p.purchase_date,reference_no=p.reference_no,item_id=l.item_id,quantity=l.quantity,unit_cost=l.unit_cost) for p,l in rows]



@router.get('/history', response_model=list[PurchaseHistoryLineOut], dependencies=[Depends(require_permission('PURCHASE_COST'))])
def purchase_history(user: User = Depends(require_permission('PURCHASE_COST')), db: Session = Depends(db_session)):
    can_view_supplier = _can_view_supplier(user, db)
    rows = db.execute(
        select(Purchase, PurchaseLine, Supplier, Item)
        .join(PurchaseLine, PurchaseLine.purchase_id == Purchase.id)
        .outerjoin(Supplier, Supplier.id == Purchase.supplier_id)
        .join(Item, Item.id == PurchaseLine.item_id)
        .where(Purchase.branch_id == user.branch_id)
        .order_by(Purchase.purchase_date.desc(), Purchase.created_at.desc(), PurchaseLine.created_at)
        .limit(5000)
    ).all()
    line_ids = [l.id for _, l, _, _ in rows]
    serials_by_line = _serials_by_line(db, line_ids)
    return [
        PurchaseHistoryLineOut(
            version=l.version, purchase_version=p.version, purchase_id=p.id, purchase_line_id=l.id, purchase_date=p.purchase_date,
            line_date=l.line_date, reference_no=p.reference_no,
            supplier_id=p.supplier_id if can_view_supplier else None,
            supplier_name=(s.name if s else None) if can_view_supplier else None,
            item_id=l.item_id, item_code=i.item_code, item_description=i.description,
            quantity=l.quantity, unit_cost=l.unit_cost, status=p.status,
            tracking_method=i.tracking_method or 'QUANTITY_FIFO',
            serial_numbers=serials_by_line.get(l.id, []),
        ) for p,l,s,i in rows
    ]


@router.put('/{purchase_id}/supplier')
def set_purchase_supplier(purchase_id: str, supplier_id: str | None = None, version: int | None = None, admin_password: str|None=None,
                          user: User=Depends(require_permission('PURCHASE_COST')), db: Session=Depends(db_session)):
    require_admin_reauth(user=user,password=admin_password,db=db,action='purchase supplier assignment')
    purchase=db.scalar(select(Purchase).where(Purchase.id==purchase_id,Purchase.branch_id==user.branch_id).with_for_update())
    if not purchase:
        raise HTTPException(404,'Purchase not found')
    if version is None: raise HTTPException(409,'Purchase version is required; reload the record')
    if version is not None and purchase.version != version: raise HTTPException(409,'Purchase changed; reload before editing')
    supplier = None
    if supplier_id:
        supplier=db.scalar(select(Supplier).where(Supplier.id==supplier_id,Supplier.is_active.is_(True)))
        if not supplier:
            raise HTTPException(404,'Supplier not found')
    old=str(purchase.supplier_id) if purchase.supplier_id else None
    purchase.supplier_id=supplier.id if supplier else None
    purchase.version += 1
    from app.models.security import AuditLog
    from datetime import datetime, timezone
    db.add(AuditLog(branch_id=user.branch_id,actor_user_id=user.id,action_type='PURCHASE_SUPPLIER_CORRECTED',
                    entity_type='PURCHASE',entity_id=purchase.id,timestamp=datetime.now(timezone.utc),
                    before_json={'supplier_id':old},after_json={'supplier_id':str(purchase.supplier_id) if purchase.supplier_id else None},
                    source_transaction_id=purchase.id,reason='Admin supplier assignment'))
    db.commit()
    return {'purchase_id':str(purchase.id),'supplier_id':str(purchase.supplier_id) if purchase.supplier_id else None,
            'supplier_name':supplier.name if supplier else None,'status':'CORRECTED'}

@router.post('/correct-cost')
def correct_cost(payload: PurchaseCostCorrectionIn, admin_password: str|None=None, user: User=Depends(require_permission('PURCHASE_COST')), db: Session=Depends(db_session)):
    require_admin_reauth(user=user,password=admin_password,db=db,action='purchase cost correction')
    line=db.scalar(select(PurchaseLine).join(Purchase).where(PurchaseLine.id==payload.purchase_line_id, Purchase.branch_id==user.branch_id).with_for_update())
    if not line: raise HTTPException(404,'Purchase line not found')
    if payload.version is None: raise HTTPException(409,'Purchase line version is required; reload the record')
    if line.version != payload.version: raise HTTPException(409,'Purchase line changed; reload before editing')
    try:
        from app.services.purchase_correction import PurchaseCorrectionService, PurchaseCorrectionError
        old, lot, recalculation=PurchaseCorrectionService(db).change_cost(purchase_line=line,new_cost=payload.unit_cost,reason=payload.reason,actor_user_id=user.id)
        line.version += 1
        db.commit()
    except (ValueError, PurchaseCorrectionError) as exc:
        db.rollback(); raise HTTPException(400,str(exc))
    return {'purchase_line_id':str(line.id),'old_cost':old,'new_cost':lot.unit_cost,'status':'RECALCULATED' if recalculation['allocation_count'] else 'CORRECTED','recalculation':{k:str(v) for k,v in recalculation.items()}}


@router.post('/correct-date')
def correct_date(payload: PurchaseDateCorrectionIn, admin_password: str|None=None, user: User=Depends(require_permission('PURCHASE_COST')), db: Session=Depends(db_session)):
    require_admin_reauth(user=user,password=admin_password,db=db,action='purchase date correction')
    line=db.scalar(select(PurchaseLine).join(Purchase).where(PurchaseLine.id==payload.purchase_line_id, Purchase.branch_id==user.branch_id).with_for_update())
    if not line: raise HTTPException(404,'Purchase line not found')
    if payload.version is None: raise HTTPException(409,'Purchase line version is required; reload the record')
    if line.version != payload.version: raise HTTPException(409,'Purchase line changed; reload before editing')
    try:
        from app.services.purchase_correction import PurchaseCorrectionService, PurchaseCorrectionError
        old, lot=PurchaseCorrectionService(db).change_date(purchase_line=line,new_date=payload.line_date,reason=payload.reason,actor_user_id=user.id)
        line.version += 1
        db.commit()
    except (ValueError, PurchaseCorrectionError) as exc:
        db.rollback(); raise HTTPException(400,str(exc))
    return {'purchase_line_id':str(line.id),'old_date':old,'new_date':lot.lot_date,'status':'CORRECTED'}


@router.put('/{purchase_id}')
def update_purchase(purchase_id: str, payload: PurchaseUpdateIn, admin_password: str|None=None,
                    user: User=Depends(require_permission('PURCHASE_COST')), db: Session=Depends(db_session)):
    """Correct the purchase document date (history/UI shows this header date).

    The frontend may send either ``date`` or ``purchase_date``; ``PurchaseUpdateIn``
    normalises both. FIFO lots and dependent sale/repair costs are recalculated by
    the service and the change is audited as ``PURCHASE_DATE_CORRECTED``.
    """
    require_admin_reauth(user=user, password=admin_password, db=db, action='purchase date correction')
    purchase = db.scalar(select(Purchase).where(Purchase.id == purchase_id, Purchase.branch_id == user.branch_id).with_for_update())
    if not purchase:
        raise HTTPException(404, 'Purchase not found')
    if payload.version is None:
        raise HTTPException(409, 'Purchase version is required; reload the record')
    if purchase.version != payload.version:
        raise HTTPException(409, 'Purchase changed; reload before editing')
    try:
        old_date = PurchaseService(db).update_purchase_date(
            purchase=purchase, new_date=payload.purchase_date, reason=payload.reason, actor_user_id=user.id,
        )
        db.commit()
    except ValueError as exc:
        db.rollback(); raise HTTPException(400, str(exc))
    return {'purchase_id': str(purchase.id), 'old_date': old_date, 'purchase_date': purchase.purchase_date, 'status': 'CORRECTED'}


@router.post('/correct-quantity')
def correct_quantity(payload: PurchaseQuantityCorrectionIn, admin_password: str|None=None, user: User=Depends(require_permission('PURCHASE_COST')), db: Session=Depends(db_session)):
    require_admin_reauth(user=user,password=admin_password,db=db,action='purchase quantity correction')
    line=db.scalar(select(PurchaseLine).join(Purchase).where(PurchaseLine.id==payload.purchase_line_id, Purchase.branch_id==user.branch_id).with_for_update())
    if not line: raise HTTPException(404,'Purchase line not found')
    if payload.version is None: raise HTTPException(409,'Purchase line version is required; reload the record')
    if line.version != payload.version: raise HTTPException(409,'Purchase line changed; reload before editing')
    try:
        from app.services.purchase_correction import PurchaseCorrectionService, PurchaseCorrectionError
        old,new,lot=PurchaseCorrectionService(db).change_quantity(purchase_line=line,new_quantity=payload.quantity,reason=payload.reason,actor_user_id=user.id)
        line.version += 1
        db.commit()
    except (ValueError, PurchaseCorrectionError) as exc:
        db.rollback(); raise HTTPException(400,str(exc))
    return {'purchase_line_id':str(line.id),'old_quantity':old,'new_quantity':new,'remaining_quantity':lot.remaining_quantity,'status':'CORRECTED'}


@router.post('/correct-reference')
def correct_reference(payload: PurchaseReferenceCorrectionIn, admin_password: str|None=None, user: User=Depends(require_permission('PURCHASE_COST')), db: Session=Depends(db_session)):
    require_admin_reauth(user=user,password=admin_password,db=db,action='purchase reference correction')
    purchase=db.scalar(select(Purchase).where(Purchase.id==payload.purchase_id,Purchase.branch_id==user.branch_id).with_for_update())
    if not purchase: raise HTTPException(404,'Purchase not found')
    if payload.version is None: raise HTTPException(409,'Purchase version is required; reload the record')
    if purchase.version != payload.version: raise HTTPException(409,'Purchase changed; reload before editing')
    old=purchase.reference_no; purchase.reference_no=payload.reference_no; purchase.version += 1
    from app.models.security import AuditLog
    from datetime import datetime, timezone
    db.add(AuditLog(branch_id=user.branch_id,actor_user_id=user.id,action_type='PURCHASE_REFERENCE_CORRECTED',entity_type='PURCHASE',entity_id=purchase.id,timestamp=datetime.now(timezone.utc),reason=payload.reason,before_json={'reference_no':old},after_json={'reference_no':purchase.reference_no},source_transaction_id=purchase.id))
    db.commit(); return {'purchase_id':str(purchase.id),'old_reference_no':old,'reference_no':purchase.reference_no,'status':'CORRECTED'}


def _is_admin(user: User) -> bool:
    return user.role.code.upper() == 'ADMIN'


def _can_view_supplier(user: User, db: Session) -> bool:
    if _is_admin(user):
        return True
    return 'PURCHASE_SUPPLIER_VIEW' in effective_permission_codes(user, db)


def _serials_by_line(db: Session, line_ids: list) -> dict:
    if not line_ids:
        return {}
    rows = db.execute(
        select(SerializedUnit.purchase_line_id, SerializedUnit.serial_number)
        .where(SerializedUnit.purchase_line_id.in_(line_ids))
        .order_by(SerializedUnit.created_at.asc(), SerializedUnit.serial_number.asc())
    ).all()
    out: dict = {}
    for line_id, serial in rows:
        if line_id is not None and serial:
            out.setdefault(line_id, []).append(serial)
    return out


def _serials_by_purchase(db: Session, purchase_ids: list) -> dict:
    if not purchase_ids:
        return {}
    rows = db.execute(
        select(PurchaseLine.purchase_id, SerializedUnit.serial_number)
        .join(PurchaseLine, PurchaseLine.id == SerializedUnit.purchase_line_id)
        .where(PurchaseLine.purchase_id.in_(purchase_ids))
        .order_by(PurchaseLine.created_at.asc(), SerializedUnit.created_at.asc(), SerializedUnit.serial_number.asc())
    ).all()
    out: dict = {}
    for pid, serial in rows:
        if serial:
            out.setdefault(pid, []).append(serial)
    return out


def _created_by_map(db: Session, purchase_ids: list) -> dict:
    if not purchase_ids:
        return {}
    rows = db.execute(
        select(AuditLog.entity_id, User.display_name)
        .join(User, User.id == AuditLog.actor_user_id)
        .where(AuditLog.action_type == 'PURCHASE_CREATED', AuditLog.entity_id.in_(purchase_ids))
    ).all()
    return {entity_id: name for entity_id, name in rows}


@router.get('', response_model=list[PurchaseSummaryOut], dependencies=[Depends(require_permission('PURCHASE_ENTRY'))])
def list_purchases(q: str = '', user: User = Depends(require_permission('PURCHASE_ENTRY')), db: Session = Depends(db_session)):
    """Purchase headers, newest first. Unit costs are returned to Admin only.

    `q` matches the invoice reference, supplier name, or any line's item code/description.
    """
    is_admin = _is_admin(user)
    can_view_supplier = _can_view_supplier(user, db)
    term = q.strip()
    stmt = (
        select(Purchase, Supplier)
        .outerjoin(Supplier, Supplier.id == Purchase.supplier_id)
        .where(Purchase.branch_id == user.branch_id)
    )
    if term:
        like = f'%{term}%'
        item_match = (
            select(PurchaseLine.id)
            .join(Item, Item.id == PurchaseLine.item_id)
            .where(PurchaseLine.purchase_id == Purchase.id, Item.item_code.ilike(like) | Item.description.ilike(like))
            .exists()
        )
        serial_match = (
            select(SerializedUnit.id)
            .join(PurchaseLine, PurchaseLine.id == SerializedUnit.purchase_line_id)
            .where(PurchaseLine.purchase_id == Purchase.id, SerializedUnit.serial_number.ilike(like))
            .exists()
        )
        if can_view_supplier:
            stmt = stmt.where(Purchase.reference_no.ilike(like) | Supplier.name.ilike(like) | item_match | serial_match)
        else:
            stmt = stmt.where(Purchase.reference_no.ilike(like) | item_match | serial_match)
    rows = db.execute(
        stmt.order_by(Purchase.purchase_date.desc(), Purchase.created_at.desc()).limit(500)
    ).all()
    purchase_ids = [p.id for p, _ in rows]
    aggregates = {}
    if purchase_ids:
        agg_rows = db.execute(
            select(
                PurchaseLine.purchase_id,
                func.count(PurchaseLine.id),
                func.coalesce(func.sum(PurchaseLine.quantity), 0),
                func.coalesce(func.sum(case((PurchaseLine.unit_cost.is_(None), 0), else_=PurchaseLine.quantity * PurchaseLine.unit_cost)), 0),
                func.count(PurchaseLine.id).filter(PurchaseLine.unit_cost.is_(None)),
            )
            .where(PurchaseLine.purchase_id.in_(purchase_ids))
            .group_by(PurchaseLine.purchase_id)
        ).all()
        for pid, line_count, total_quantity, total_cost, pending in agg_rows:
            aggregates[pid] = (int(line_count), total_quantity, total_cost, int(pending))
    item_text: dict = {}
    first_item_map: dict = {}
    if purchase_ids:
        item_rows = db.execute(
            select(PurchaseLine.purchase_id, Item.item_code, Item.description)
            .join(Item, Item.id == PurchaseLine.item_id)
            .where(PurchaseLine.purchase_id.in_(purchase_ids))
            .order_by(PurchaseLine.created_at.asc(), PurchaseLine.id.asc())
        ).all()
        for pid, code, description in item_rows:
            item_text.setdefault(pid, []).append(f'{code} {description}')
            if pid not in first_item_map:
                first_item_map[pid] = (code, description)
    serials_map = _serials_by_purchase(db, purchase_ids)
    creators = _created_by_map(db, purchase_ids)
    out = []
    for purchase, supplier in rows:
        line_count, total_quantity, total_cost, pending = aggregates.get(purchase.id, (0, Decimal('0'), Decimal('0'), 0))
        purchase_serials = serials_map.get(purchase.id, [])
        search_parts = list(item_text.get(purchase.id, []))
        if purchase_serials:
            search_parts.extend(purchase_serials)
        first_code, first_desc = first_item_map.get(purchase.id, (None, None))
        if first_desc or first_code:
            base_label = (first_desc or first_code or '').strip()
            if len(base_label) > 48:
                base_label = base_label[:45].rstrip() + '...'
            extra = max(0, line_count - 1)
            items_summary = f'{base_label} +{extra} more' if extra > 0 else base_label
        else:
            items_summary = ''
        out.append(PurchaseSummaryOut(
            purchase_id=purchase.id, purchase_date=purchase.purchase_date, reference_no=purchase.reference_no,
            supplier_id=purchase.supplier_id if can_view_supplier else None,
            supplier_name=(supplier.name if supplier else None) if can_view_supplier else None,
            status=purchase.status, line_count=line_count, total_quantity=total_quantity,
            total_cost=Decimal(total_cost) if is_admin else None, pending_cost_lines=pending,
            created_by=creators.get(purchase.id), item_search=' '.join(search_parts),
            items_summary=items_summary, first_item_code=first_code,
            serial_numbers=purchase_serials,
        ))
    return out


@router.get('/{purchase_id}', response_model=PurchaseDetailOut, dependencies=[Depends(require_permission('PURCHASE_ENTRY'))])
def purchase_detail(purchase_id: str, user: User = Depends(require_permission('PURCHASE_ENTRY')), db: Session = Depends(db_session)):
    """One purchase document with its lines. Unit costs are returned to Admin only."""
    purchase = db.scalar(select(Purchase).where(Purchase.id == purchase_id, Purchase.branch_id == user.branch_id))
    if not purchase:
        raise HTTPException(404, 'Purchase not found')
    is_admin = _is_admin(user)
    can_view_supplier = _can_view_supplier(user, db)
    supplier = db.get(Supplier, purchase.supplier_id) if (purchase.supplier_id and can_view_supplier) else None
    line_rows = db.execute(
        select(PurchaseLine, Item)
        .join(Item, Item.id == PurchaseLine.item_id)
        .where(PurchaseLine.purchase_id == purchase.id)
        .order_by(PurchaseLine.created_at)
    ).all()
    serials_by_line = _serials_by_line(db, [line.id for line, _ in line_rows])
    total_quantity = Decimal('0')
    total_cost = Decimal('0')
    pending = 0
    lines_out = []
    for line, item in line_rows:
        total_quantity += line.quantity
        line_total = None
        if is_admin and line.unit_cost is not None:
            line_total = line.quantity * line.unit_cost
            total_cost += line_total
        if line.unit_cost is None:
            pending += 1
        lines_out.append(PurchaseDetailLineOut(
            purchase_line_id=line.id, item_id=line.item_id, item_code=item.item_code,
            item_description=item.description, quantity=line.quantity,
            unit_cost=line.unit_cost if is_admin else None, line_date=line.line_date,
            line_total=line_total, version=line.version,
            tracking_method=item.tracking_method or 'QUANTITY_FIFO',
            serial_numbers=serials_by_line.get(line.id, []),
        ))
    creators = _created_by_map(db, [purchase.id])
    return PurchaseDetailOut(
        purchase_id=purchase.id, purchase_date=purchase.purchase_date, reference_no=purchase.reference_no,
        supplier_id=purchase.supplier_id if can_view_supplier else None,
        supplier_name=(supplier.name if supplier else None) if can_view_supplier else None,
        notes=purchase.notes, status=purchase.status, version=purchase.version,
        line_count=len(lines_out), total_quantity=total_quantity,
        total_cost=total_cost if is_admin else None, pending_cost_lines=pending,
        created_by=creators.get(purchase.id), lines=lines_out,
    )
