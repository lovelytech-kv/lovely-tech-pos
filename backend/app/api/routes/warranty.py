from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from sqlalchemy import select
from datetime import date
from app.api.deps import db_session, require_permission
from app.core.time import today_local
from app.models.master import User
from app.schemas.api import WarrantyClaimIn, WarrantyDecisionIn, WarrantyReplacementIn, ManualWarrantyRegistrationIn, WarrantySupplierOutcomeIn
from app.services.warranty import WarrantyService, WarrantyClaimRequest, WarrantyValidationError
from app.models.warranty import ProductWarranty, ManualWarrantyDocument, WarrantyDocumentEvent
from app.services.warranty_calculator import calculate_expiry, warranty_status, WarrantyCalculationError, CHECKING_ONLY_DAYS
from datetime import timedelta
from app.services.numbering import NumberingService

router = APIRouter(prefix="/warranty", tags=["warranty"])

def run(db, fn):
    try:
        result=fn(); db.commit(); return result
    except WarrantyValidationError as exc:
        db.rollback(); raise HTTPException(400,str(exc))


@router.get('/calculator')
def warranty_calculator(start_date: date, warranty_type: str, duration_value: int | None = None, custom_rule: str | None = None, user: User=Depends(require_permission('WARRANTY_CREATE'))):
    try:
        expiry=calculate_expiry(start_date, warranty_type, duration_value, custom_rule)
        return {'start_date':start_date,'expiry_date':expiry,'status':warranty_status(start_date, expiry, today_local(), warranty_type=warranty_type),'warranty_type':warranty_type}
    except WarrantyCalculationError as exc:
        raise HTTPException(400,str(exc))

@router.get('/lookup')
def warranty_lookup(warranty_no: str, user: User=Depends(require_permission('WARRANTY_CREATE')), db: Session=Depends(db_session)):
    row=db.scalar(select(ProductWarranty).where(ProductWarranty.branch_id==user.branch_id, ProductWarranty.warranty_no==warranty_no).with_for_update())
    if row is None: raise HTTPException(404,'Warranty not found')
    eff_expiry = row.expiry_date
    if eff_expiry is None and (row.warranty_type or '').strip().upper() in {'CHECKING ONLY', 'CHECKING'}:
        eff_expiry = row.start_date + timedelta(days=CHECKING_ONLY_DAYS)
    status=warranty_status(row.start_date, eff_expiry, today_local(), warranty_type=row.warranty_type)
    if row.status != status and status in {'EXPIRED','ACTIVE'}:
        row.status=status
        db.commit()
    return {'warranty_id':str(row.id),'warranty_no':row.warranty_no,'start_date':row.start_date,'expiry_date':eff_expiry,'warranty_type':row.warranty_type,'duration_value':row.duration_value,'custom_rule':row.custom_rule,'status':status}


@router.post('/manual-registration')
def manual_registration(payload: ManualWarrantyRegistrationIn, user: User=Depends(require_permission('WARRANTY_DECIDE')), db: Session=Depends(db_session)):
    try:
        if payload.expiry_date is not None and payload.expiry_date < payload.start_date:
            raise WarrantyValidationError('Expiry date cannot be before start date')
        doc=ManualWarrantyDocument(branch_id=user.branch_id,reference_no=payload.reference_no.strip(),customer_name=payload.customer_name,item_description=payload.item_description,notes=payload.notes)
        db.add(doc); db.flush()
        eff_expiry = payload.expiry_date
        if eff_expiry is None and (payload.warranty_type or '').strip().upper() in {'CHECKING ONLY', 'CHECKING'}:
            eff_expiry = payload.start_date + timedelta(days=CHECKING_ONLY_DAYS)
        warranty=ProductWarranty(branch_id=user.branch_id,warranty_no=NumberingService.next_number(db,'MWR',str(user.branch_id)),start_date=payload.start_date,expiry_date=eff_expiry,warranty_type=payload.warranty_type,source='MANUAL_EXCEPTION',status=warranty_status(payload.start_date,eff_expiry,today_local(),warranty_type=payload.warranty_type))
        db.add(warranty); db.flush()
        db.add(WarrantyDocumentEvent(manual_document_id=doc.id,warranty_id=warranty.id,event_type='ORIGINAL',actor_user_id=user.id))
        db.commit()
        return {'manual_document_id':str(doc.id),'warranty_id':str(warranty.id),'warranty_no':warranty.warranty_no,'status':warranty.status}
    except (WarrantyValidationError, ValueError) as exc:
        db.rollback(); raise HTTPException(400,str(exc))

@router.post('/claims/{claim_id}/supplier-outcome')
def supplier_outcome(claim_id:str,payload:WarrantySupplierOutcomeIn,admin_password:str|None=None,user:User=Depends(require_permission('WARRANTY_DECIDE')),db:Session=Depends(db_session)):
    if 'DAMAGE' in str(payload.outcome).upper():       # shop-held rejected item is written off to Damage/Loss
        from app.security.reauth import require_admin_reauth
        require_admin_reauth(user=user,password=admin_password,db=db,action='damage/loss approval')
    if payload.version is None: raise HTTPException(409,'Warranty claim version is required; reload the claim')
    c=run(db, lambda: WarrantyService(db).record_supplier_outcome(claim_id,user.branch_id,user.id,version=payload.version,outcome=payload.outcome,quantity=payload.quantity,notes=payload.notes,serial_number=payload.serial_number,serial_numbers=payload.serial_numbers,imei=payload.imei))
    return {'claim_id':str(c.id),'status':c.admin_decision,'replacement_outcome':c.replacement_outcome}

@router.post("/claims")
def create_claim(payload: WarrantyClaimIn, user: User=Depends(require_permission("WARRANTY_CREATE")), db: Session=Depends(db_session)):
    c=run(db, lambda: WarrantyService(db).create_claim(WarrantyClaimRequest(branch_id=user.branch_id, created_by=user.id, **payload.model_dump())))
    return {"claim_id":str(c.id),"claim_no":c.claim_no,"status":c.admin_decision}

@router.post("/claims/{claim_id}/supplier")
def supplier_decision(claim_id:str,payload:WarrantyDecisionIn,user:User=Depends(require_permission("WARRANTY_DECIDE")),db:Session=Depends(db_session)):
    if payload.version is None: raise HTTPException(409,'Warranty claim version is required; reload the claim')
    c=run(db, lambda: WarrantyService(db).decide_supplier_claim(claim_id,user.branch_id,user.id,version=payload.version,supplier_process=payload.supplier_process,notes=payload.notes))
    return {"claim_id":str(c.id),"status":c.admin_decision}

@router.post("/claims/{claim_id}/damage")
def damage_decision(claim_id:str,payload:WarrantyDecisionIn,admin_password:str|None=None,user:User=Depends(require_permission("WARRANTY_DECIDE")),db:Session=Depends(db_session)):
    from app.security.reauth import require_admin_reauth
    require_admin_reauth(user=user,password=admin_password,db=db,action='damage/loss approval')
    if payload.version is None: raise HTTPException(409,'Warranty claim version is required; reload the claim')
    c=run(db, lambda: WarrantyService(db).decide_damage(claim_id,user.branch_id,user.id,version=payload.version,reason=payload.notes or "Warranty damage/loss"))
    return {"claim_id":str(c.id),"status":c.admin_decision}

@router.post("/claims/{claim_id}/replacement")
def replacement(claim_id:str,payload:WarrantyReplacementIn,user:User=Depends(require_permission("WARRANTY_DECIDE")),db:Session=Depends(db_session)):
    if payload.version is None: raise HTTPException(409,'Warranty claim version is required; reload the claim')
    c=run(db, lambda: WarrantyService(db).record_supplier_replacement(claim_id,user.branch_id,user.id,version=payload.version,quantity=payload.quantity,serial_number=payload.serial_number,serial_numbers=payload.serial_numbers,imei=payload.imei))
    return {"claim_id":str(c.id),"status":c.replacement_outcome}


@router.get('/claims')
def list_claims(user: User=Depends(require_permission('WARRANTY_CREATE')), db: Session=Depends(db_session)):
    from app.models.warranty import WarrantyClaim
    rows=db.scalars(select(WarrantyClaim).where(WarrantyClaim.branch_id==user.branch_id).order_by(WarrantyClaim.created_at.desc()).limit(100)).all()
    return [{'claim_id':str(c.id),'claim_no':c.claim_no,'version':c.version,'item_id':str(c.item_id),'quantity':c.holding_quantity,'admin_decision':c.admin_decision,'replacement_outcome':c.replacement_outcome,'notes':c.notes} for c in rows]


@router.get('/list')
def list_warranties(q: str = '', status: str | None = None, limit: int = 500, user: User = Depends(require_permission('WARRANTY_CREATE')), db: Session = Depends(db_session)):
    """Warranty cards for the redesigned Warranty tab.

    A product warranty can come from a sale (customer + item through the sale
    line) or from a manual-document exception (customer + description through
    the manual warranty document).  Claims are resolved with a correlated
    scalar subquery so a warranty with more than one claim never duplicates the
    card.  Status is recomputed from today's date so a stale stored status can
    never show an expired warranty as active.
    """
    from sqlalchemy import func
    from app.models.sales import Sale, SaleLine, Customer
    from app.models.master import Item
    from app.models.inventory import SerializedUnit
    from app.models.warranty import WarrantyClaim, ManualWarrantyDocument, WarrantyDocumentEvent

    manual_customer = (
        select(ManualWarrantyDocument.customer_name)
        .join(WarrantyDocumentEvent, WarrantyDocumentEvent.manual_document_id == ManualWarrantyDocument.id)
        .where(WarrantyDocumentEvent.warranty_id == ProductWarranty.id)
        .order_by(WarrantyDocumentEvent.created_at.desc())
        .limit(1)
        .correlate(ProductWarranty)
        .scalar_subquery()
    )
    manual_description = (
        select(ManualWarrantyDocument.item_description)
        .join(WarrantyDocumentEvent, WarrantyDocumentEvent.manual_document_id == ManualWarrantyDocument.id)
        .where(WarrantyDocumentEvent.warranty_id == ProductWarranty.id)
        .order_by(WarrantyDocumentEvent.created_at.desc())
        .limit(1)
        .correlate(ProductWarranty)
        .scalar_subquery()
    )
    claim_id = (
        select(WarrantyClaim.id)
        .where(WarrantyClaim.product_warranty_id == ProductWarranty.id)
        .order_by(WarrantyClaim.created_at.desc())
        .limit(1)
        .correlate(ProductWarranty)
        .scalar_subquery()
    )
    claim_no = (
        select(WarrantyClaim.claim_no)
        .where(WarrantyClaim.product_warranty_id == ProductWarranty.id)
        .order_by(WarrantyClaim.created_at.desc())
        .limit(1)
        .correlate(ProductWarranty)
        .scalar_subquery()
    )

    rows = db.execute(
        select(
            ProductWarranty,
            SerializedUnit,
            SaleLine,
            Sale,
            Customer,
            Item,
            claim_id.label('claim_id'),
            claim_no.label('claim_no'),
            manual_customer.label('manual_customer'),
            manual_description.label('manual_description'),
        )
        .outerjoin(SerializedUnit, SerializedUnit.id == ProductWarranty.serialized_unit_id)
        .outerjoin(SaleLine, SaleLine.id == ProductWarranty.sale_line_id)
        .outerjoin(Sale, Sale.id == SaleLine.sale_id)
        .outerjoin(Customer, Customer.id == Sale.customer_id)
        .outerjoin(Item, Item.id == func.coalesce(SerializedUnit.item_id, SaleLine.item_id))
        .where(ProductWarranty.branch_id == user.branch_id)
        .order_by(ProductWarranty.created_at.desc())
        .limit(max(1, min(limit, 1000)))
    ).all()

    today = today_local()
    term = (q or '').strip().lower()
    wanted = (status or '').strip().upper()
    result = []
    for warranty, unit, line, sale, customer, item, linked_claim_id, linked_claim_no, manual_customer_name, manual_item_description in rows:
        wtype = (warranty.warranty_type or '').strip().upper()
        if wtype in {'NONE', 'NO WARRANTY'}:
            continue
        eff_expiry = warranty.expiry_date
        if eff_expiry is None and wtype in {'CHECKING ONLY', 'CHECKING'}:
            eff_expiry = warranty.start_date + timedelta(days=CHECKING_ONLY_DAYS)
        if linked_claim_id is not None:
            computed = 'CLAIMED'
        else:
            computed = warranty_status(
                warranty.start_date, eff_expiry, today, warranty_type=warranty.warranty_type
            )
        if computed == 'NONE':
            continue
        customer_name = customer.name if customer else manual_customer_name
        item_code = item.item_code if item else None
        description = item.description if item else manual_item_description
        brand = item.brand if item else None
        model = item.model if item else None
        serial_number = unit.serial_number if unit else None
        contact_no = customer.contact_no if customer else None
        haystack = ' '.join(str(value) for value in (
            warranty.warranty_no, customer_name, contact_no, serial_number,
            item_code, description, brand, model, manual_customer_name,
            manual_item_description,
        ) if value).lower()
        if term and term not in haystack:
            continue
        if wanted and wanted != 'ALL':
            if wanted == 'CHECKING_ONLY':
                if wtype not in {'CHECKING ONLY', 'CHECKING'} or computed != 'ACTIVE':
                    continue
            elif wanted != computed:
                continue
        result.append({
            'warranty_id': str(warranty.id),
            'warranty_no': warranty.warranty_no,
            'item_id': str(item.id) if item else None,
            'item_code': item_code,
            'description': description,
            'brand': brand,
            'model': model,
            'serial_number': serial_number,
            'customer_name': customer_name,
            'contact_no': contact_no,
            'warranty_type': warranty.warranty_type,
            'duration_value': warranty.duration_value,
            'custom_rule': warranty.custom_rule,
            'start_date': warranty.start_date,
            'expiry_date': eff_expiry,
            'status': computed,
            'source': warranty.source,
            'claim_id': str(linked_claim_id) if linked_claim_id else None,
            'claim_no': linked_claim_no,
        })
    return result


@router.get('/serial-lookup')
def warranty_serial_lookup(serial_number: str, user: User = Depends(require_permission('WARRANTY_CREATE')), db: Session = Depends(db_session)):
    from app.models.inventory import SerializedUnit
    from app.models.master import Item
    row = db.execute(select(ProductWarranty, SerializedUnit, Item).join(SerializedUnit, SerializedUnit.id == ProductWarranty.serialized_unit_id).join(Item, Item.id == SerializedUnit.item_id).where(ProductWarranty.branch_id == user.branch_id, SerializedUnit.serial_number == serial_number.strip()).order_by(ProductWarranty.created_at.desc())).first()
    if row is None:
        raise HTTPException(404, 'Warranty for serial/IMEI not found')
    warranty, unit, item = row
    eff_expiry = warranty.expiry_date
    if eff_expiry is None and (warranty.warranty_type or '').strip().upper() in {'CHECKING ONLY', 'CHECKING'}:
        eff_expiry = warranty.start_date + timedelta(days=CHECKING_ONLY_DAYS)
    status = warranty_status(warranty.start_date, eff_expiry, today_local(), warranty_type=warranty.warranty_type)
    if warranty.status != status and status in {'EXPIRED','ACTIVE'}:
        warranty.status = status; db.commit()
    return {'warranty_id': str(warranty.id), 'warranty_no': warranty.warranty_no, 'serial_number': unit.serial_number, 'item_code': item.item_code, 'description': item.description, 'start_date': warranty.start_date, 'expiry_date': eff_expiry, 'warranty_type': warranty.warranty_type, 'status': status}
