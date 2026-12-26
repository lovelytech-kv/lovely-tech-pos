from datetime import date
from decimal import Decimal
from sqlalchemy import select
from fastapi import APIRouter, Depends, HTTPException
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse
from app.backup.auto import ensure_close_backup
from sqlalchemy.orm import Session
from app.api.deps import db_session, require_permission
from app.core.phone import normalize_phone
from app.core.time import today_local
from app.models.master import User
from app.schemas.api import *
from app.services.repairs import RepairService, RepairCreateRequest, RepairPaymentInput, RepairPartInput, RepairConsumableInput, RepairValidationError
from app.services.repair_warranty_claims import RepairWarrantyClaimService, RepairWarrantyClaimError
from app.services.day_finance import DayFinanceService, DayFinanceError, DaySessionConflictError
from app.services.approvals import ApprovalService, ApprovalError
from app.services.settlements import SettlementService, SettlementError
from app.models.sales import RepairWarranty, Repair, RepairServiceItem, RepairWarrantyClaim
from app.models.security import ApprovalRequest
from app.services.sales import SaleService, SaleRequest, SaleLineInput, PaymentInput
from app.services.warranty_calculator import warranty_status, CHECKING_ONLY_DAYS
from app.security.reauth import require_admin_reauth
from app.models.backup import BackupPoint
from datetime import datetime, timezone, time, timedelta
import uuid as _uuid

router=APIRouter(tags=["operations"])

def _close_backup_gate(db: Session, user: User, what: str):
    """Requirements 15: Shift End / Day End complete only after a backup is VERIFIED.

    Returns None when a fresh verified backup exists (the close may proceed). Otherwise an automatic
    backup (with automatic retries) is running in the background and a 202 is returned; the client
    asks again and the close completes as soon as the backup is verified. A job that exhausted its
    retries raises 503 and nothing is closed.
    """
    from app.core.config import settings
    if not settings.require_verified_backup_for_close:
        return None
    st = ensure_close_backup(db, branch_id=user.branch_id, user_id=user.id)
    if st.ready:
        return None
    if st.state == "FAILED":
        raise HTTPException(503, f"BACKUP_FAILED: The automatic backup could not be verified after {st.max_attempts} attempts, "
                                 f"so {what} was NOT completed and nothing was changed. Press the button again to retry, or contact the Admin.")
    return JSONResponse(status_code=202, content=jsonable_encoder(st.as_payload()))

def commit_or_400(db, fn):
    try:
        result=fn(); db.commit(); return result
    except DaySessionConflictError as e:
        db.rollback(); raise HTTPException(409,str(e))
    except (RepairValidationError,RepairWarrantyClaimError,DayFinanceError,ApprovalError,SettlementError,ValueError) as e:
        db.rollback(); raise HTTPException(400,str(e))

@router.post('/repairs', dependencies=[Depends(require_permission('REPAIR_CREATE'))])
def create_repair(payload: RepairCreateIn, user: User=Depends(require_permission('REPAIR_CREATE')), db: Session=Depends(db_session)):
    r=commit_or_400(db, lambda: RepairService(db).create(RepairCreateRequest(branch_id=user.branch_id,actor_user_id=user.id,**payload.model_dump())))
    return {'repair_id':str(r.repair_id),'repair_no':r.repair_no,'status':r.status,'replayed':r.replayed}

@router.post('/repairs/{repair_id}/status', dependencies=[Depends(require_permission('REPAIR_UPDATE'))])
def repair_status(repair_id:str,payload:RepairStatusIn,user:User=Depends(require_permission('REPAIR_UPDATE')),db:Session=Depends(db_session)):
    if payload.version is None: raise HTTPException(409,'Repair version is required; reload the record')
    auth = user.id if getattr(user.role, 'code', '').upper() == 'ADMIN' else None
    r=commit_or_400(db,lambda:RepairService(db).set_status(repair_id,user.branch_id,user.id,payload.status,version=payload.version,authorized_by=auth)); return {'repair_id':str(r.id),'status':r.status}

@router.get('/repairs/services', dependencies=[Depends(require_permission('REPAIR_CREATE'))])
def list_repair_services(q: str = '', user: User = Depends(require_permission('REPAIR_CREATE')), db: Session = Depends(db_session)):
    """Chunk 16o Fix 8 — searchable catalog of quick repair services."""
    stmt = select(RepairServiceItem).where(
        RepairServiceItem.branch_id == user.branch_id,
        RepairServiceItem.is_active.is_(True),
    )
    term = (q or '').strip()
    if term:
        stmt = stmt.where(RepairServiceItem.name.ilike(f'%{term}%'))
    rows = db.scalars(stmt.order_by(RepairServiceItem.name.asc()).limit(100)).all()
    return [
        {
            'service_id': str(s.id),
            'name': s.name,
            'service_type': s.service_type,
            'default_amount': s.default_amount,
        }
        for s in rows
    ]


@router.post('/repairs/services', dependencies=[Depends(require_permission('REPAIR_CREATE'))])
def create_repair_service(payload: QuickRepairServiceIn, user: User = Depends(require_permission('REPAIR_CREATE')), db: Session = Depends(db_session)):
    """Chunk 16o Fix 8 — add a new quick repair service to the catalog."""
    from sqlalchemy import func
    name = payload.name.strip()
    existing = db.scalar(
        select(RepairServiceItem).where(
            RepairServiceItem.branch_id == user.branch_id,
            func.lower(RepairServiceItem.name) == name.lower(),
        )
    )
    if existing is not None:
        return {
            'service_id': str(existing.id),
            'name': existing.name,
            'service_type': existing.service_type,
            'default_amount': existing.default_amount,
            'existed': True,
        }
    row = RepairServiceItem(
        branch_id=user.branch_id,
        name=name,
        service_type=payload.service_type,
        default_amount=payload.default_amount,
        is_active=True,
    )
    db.add(row)
    db.commit()
    db.refresh(row)
    return {
        'service_id': str(row.id),
        'name': row.name,
        'service_type': row.service_type,
        'default_amount': row.default_amount,
        'existed': False,
    }


@router.post('/repairs/quick', dependencies=[Depends(require_permission('REPAIR_CREATE'))])
def create_quick_repair(payload: QuickRepairIn, user: User = Depends(require_permission('REPAIR_CREATE')), db: Session = Depends(db_session)):
    """Chunk 16o Fix 8 — create and complete a Quick Repair with payment."""
    r = commit_or_400(db, lambda: RepairService(db).create_quick_repair(
        branch_id=user.branch_id,
        actor_user_id=user.id,
        service_date=payload.service_date,
        device=payload.device,
        service_id=payload.service_id,
        service_name=payload.service_name,
        service_type=payload.service_type,
        amount=payload.amount,
        payment_method=payload.payment_method,
        notes=payload.notes,
        idempotency_key=payload.idempotency_key,
    ))
    return {
        'repair_id': str(r.id),
        'repair_no': r.repair_no,
        'status': r.status,
        'is_quick_repair': True,
        'quick_service_name': r.quick_service_name,
        'quick_service_type': r.quick_service_type,
        'final_amount': r.final_amount,
    }


@router.get('/repairs/warranties/claims', dependencies=[Depends(require_permission('WARRANTY_CREATE'))])
def list_repair_warranty_claims(
    q: str = '',
    status: str | None = None,
    repair_id: str | None = None,
    repair_warranty_id: str | None = None,
    limit: int = 200,
    user: User = Depends(require_permission('WARRANTY_CREATE')),
    db: Session = Depends(db_session),
):
    """Chunk 16o Fix 4 — list/search repair warranty claims."""
    rid = _uuid.UUID(repair_id) if repair_id else None
    rwid = _uuid.UUID(repair_warranty_id) if repair_warranty_id else None
    return RepairWarrantyClaimService(db).list_claims(
        branch_id=user.branch_id,
        q=q,
        status=status,
        repair_id=rid,
        repair_warranty_id=rwid,
        limit=limit,
    )


@router.post('/repairs/warranties/{repair_warranty_id}/claims', dependencies=[Depends(require_permission('WARRANTY_CREATE'))])
def create_repair_warranty_claim(
    repair_warranty_id: str,
    payload: RepairWarrantyClaimCreateIn,
    user: User = Depends(require_permission('WARRANTY_CREATE')),
    db: Session = Depends(db_session),
):
    """Chunk 16o Fix 4 — create a claim against an ACTIVE repair warranty."""
    c = commit_or_400(db, lambda: RepairWarrantyClaimService(db).create_claim(
        repair_warranty_id=_uuid.UUID(repair_warranty_id),
        branch_id=user.branch_id,
        actor_user_id=user.id,
        reported_issue=payload.reported_issue,
        repair_part_id=payload.repair_part_id,
        defective_item_id=payload.defective_item_id,
    ))
    return {'claim_id': str(c.id), 'claim_no': c.claim_no, 'status': c.status, 'version': c.version}


@router.post('/repairs/warranties/claims/{claim_id}/resolve', dependencies=[Depends(require_permission('WARRANTY_DECIDE'))])
def resolve_repair_warranty_claim(
    claim_id: str,
    payload: RepairWarrantyClaimResolveIn,
    admin_password: str | None = None,
    user: User = Depends(require_permission('WARRANTY_DECIDE')),
    db: Session = Depends(db_session),
):
    """Chunk 16o Fix 4 — Admin resolves a PENDING repair warranty claim."""
    require_admin_reauth(user=user, password=admin_password, db=db, action='repair warranty claim resolution')
    c = commit_or_400(db, lambda: RepairWarrantyClaimService(db).resolve(
        claim_id=_uuid.UUID(claim_id),
        branch_id=user.branch_id,
        admin_user_id=user.id,
        version=payload.version,
        resolution_type=payload.resolution_type,
        notes=payload.notes,
        replacement_item_id=payload.replacement_item_id,
        replacement_quantity=payload.replacement_quantity,
        replacement_serialized_unit_id=payload.replacement_serialized_unit_id,
        replacement_charge=payload.replacement_charge,
        payment_method=payload.payment_method,
        defective_item_id=payload.defective_item_id,
        quantity=payload.quantity,
        supplier_name=payload.supplier_name,
        supplier_ref=payload.supplier_ref,
    ))
    return {'claim_id': str(c.id), 'status': c.status, 'resolution_type': c.resolution_type, 'version': c.version}


@router.post('/repairs/warranties/claims/{claim_id}/reject', dependencies=[Depends(require_permission('WARRANTY_DECIDE'))])
def reject_repair_warranty_claim(
    claim_id: str,
    payload: RepairWarrantyClaimRejectIn,
    admin_password: str | None = None,
    user: User = Depends(require_permission('WARRANTY_DECIDE')),
    db: Session = Depends(db_session),
):
    """Chunk 16o Fix 4 — Admin rejects a PENDING repair warranty claim."""
    require_admin_reauth(user=user, password=admin_password, db=db, action='repair warranty claim rejection')
    c = commit_or_400(db, lambda: RepairWarrantyClaimService(db).reject(
        claim_id=_uuid.UUID(claim_id),
        branch_id=user.branch_id,
        admin_user_id=user.id,
        reason=payload.reason,
        version=payload.version,
    ))
    return {'claim_id': str(c.id), 'status': c.status, 'version': c.version}


@router.post('/repairs/warranties/claims/{claim_id}/supplier-returned', dependencies=[Depends(require_permission('WARRANTY_DECIDE'))])
def supplier_returned_repair_warranty_claim(
    claim_id: str,
    payload: RepairWarrantyClaimSupplierReturnIn,
    admin_password: str | None = None,
    user: User = Depends(require_permission('WARRANTY_DECIDE')),
    db: Session = Depends(db_session),
):
    """Chunk 16o Fix 4 — Mark supplier-returned replacement; replenishes stock and resolves claim."""
    require_admin_reauth(user=user, password=admin_password, db=db, action='supplier warranty return')
    c = commit_or_400(db, lambda: RepairWarrantyClaimService(db).mark_supplier_returned(
        claim_id=_uuid.UUID(claim_id),
        branch_id=user.branch_id,
        admin_user_id=user.id,
        version=payload.version,
        item_id=payload.item_id,
        quantity=payload.quantity,
        serial_number=payload.serial_number,
        notes=payload.notes,
    ))
    return {'claim_id': str(c.id), 'status': c.status, 'version': c.version}


@router.get('/repairs/warranties', dependencies=[Depends(require_permission('WARRANTY_CREATE'))])
def list_repair_warranties(q: str = '', status: str | None = None, limit: int = 500, user: User = Depends(require_permission('WARRANTY_CREATE')), db: Session = Depends(db_session)):
    """Repair warranties joined to Repair for the Warranty tab, with claim status metadata."""
    rows = db.execute(
        select(RepairWarranty, Repair)
        .join(Repair, Repair.id == RepairWarranty.repair_id)
        .where(Repair.branch_id == user.branch_id)
        .order_by(RepairWarranty.created_at.desc())
        .limit(max(1, min(int(limit), 1000)))
    ).all()
    today = today_local()
    term = (q or '').strip().lower()
    term_norm = normalize_phone(q)
    wanted = (status or '').strip().upper()
    rw_ids = [rw.id for rw, _ in rows]
    claims_by_rw: dict = {}
    if rw_ids:
        for cl in db.scalars(
            select(RepairWarrantyClaim)
            .where(RepairWarrantyClaim.repair_warranty_id.in_(rw_ids))
            .order_by(RepairWarrantyClaim.created_at.desc())
        ).all():
            claims_by_rw.setdefault(cl.repair_warranty_id, []).append(cl)
    result = []
    for rw, rep in rows:
        period_upper = (rw.warranty_period or '').strip().upper()
        if period_upper in {'NONE', 'NO WARRANTY'}:
            continue
        eff_expiry = rw.expiry_date
        if eff_expiry is None and period_upper in {'CHECKING ONLY', 'CHECKING'}:
            eff_expiry = rw.start_date + timedelta(days=CHECKING_ONLY_DAYS)
        computed = warranty_status(rw.start_date, eff_expiry, today, warranty_type=rw.warranty_period)
        if computed == 'NOT_STARTED':
            computed = 'ACTIVE' if eff_expiry is None or today <= eff_expiry else 'EXPIRED'
        if wanted and wanted != 'ALL' and computed != wanted:
            continue
        norm_phone = normalize_phone(rep.contact_no)
        haystack = ' '.join(str(v) for v in (
            rep.repair_no, rep.repair_invoice_ref, rep.customer_name, rep.contact_no,
            norm_phone, rep.device_brand, rep.model, rep.device_imei,
            rw.warranty_period, computed,
        ) if v).lower()
        if term:
            matches = term in haystack or (term_norm and norm_phone and term_norm.lower() in norm_phone.lower())
            if not matches:
                continue
        rw_claims = claims_by_rw.get(rw.id, [])
        latest_claim = rw_claims[0] if rw_claims else None
        result.append({
            'repair_warranty_id': str(rw.id),
            'repair_id': str(rep.id),
            'repair_no': rep.repair_no,
            'repair_invoice_ref': rep.repair_invoice_ref,
            'customer_name': rep.customer_name,
            'contact_no': rep.contact_no,
            'contact_no_normalized': norm_phone,
            'device_brand': rep.device_brand,
            'model': rep.model,
            'device_imei': rep.device_imei,
            'warranty_period': rw.warranty_period,
            'start_date': rw.start_date,
            'expiry_date': eff_expiry,
            'status': computed,
            'claim_count': len(rw_claims),
            'latest_claim_id': str(latest_claim.id) if latest_claim else None,
            'latest_claim_no': latest_claim.claim_no if latest_claim else None,
            'latest_claim_status': latest_claim.status if latest_claim else None,
        })
    return result

@router.get('/repairs/{repair_id}')
def repair_detail(repair_id:str,user:User=Depends(require_permission('REPAIR_CREATE')),db:Session=Depends(db_session)):
    return RepairService(db).detail(repair_id,user.branch_id,include_costs=user.role.code.upper() == 'ADMIN')

@router.post('/repairs/{repair_id}/payment', dependencies=[Depends(require_permission('REPAIR_PAYMENT'))])
def repair_payment(repair_id:str,payload:RepairPaymentIn,user:User=Depends(require_permission('REPAIR_PAYMENT')),db:Session=Depends(db_session)):
    p=commit_or_400(db,lambda:RepairService(db).add_payment(repair_id,user.branch_id,user.id,RepairPaymentInput(method=payload.method,amount=payload.amount,reference=payload.reference or payload.proof_reference,payment_type=payload.payment_type),idempotency_key=payload.idempotency_key)); return {'payment_id':str(p.id),'amount':p.amount,'method':p.payment_method,'proof_no':p.proof_no}

@router.post('/repairs/{repair_id}/payments/{payment_id}/reverse')
def repair_payment_reverse(repair_id:str,payment_id:str,reason:str,admin_password:str|None=None,user:User=Depends(require_permission('ADMIN_PANEL')),db:Session=Depends(db_session)):
    """Admin-only, re-authenticated refund/reversal of a repair payment (e.g. advance of a cancelled repair)."""
    require_admin_reauth(user=user,password=admin_password,db=db,action='payment correction')
    r=commit_or_400(db,lambda:RepairService(db).reverse_payment(repair_id,payment_id,user.branch_id,user.id,reason=reason))
    return {'reversal_id':str(r.id),'amount':r.amount,'payment_type':r.payment_type,'reversal_of_id':str(r.reversal_of_id)}

@router.post('/repairs/{repair_id}/finalize', dependencies=[Depends(require_permission('REPAIR_UPDATE'))])
def repair_finalize(repair_id:str,payload:RepairFinalizeIn,user:User=Depends(require_permission('REPAIR_UPDATE')),db:Session=Depends(db_session)):
    if payload.version is None: raise HTTPException(409,'Repair version is required; reload the record')
    r=commit_or_400(db,lambda:RepairService(db).finalize_amounts(repair_id,user.branch_id,user.id,**payload.model_dump())); return {'repair_id':str(r.id),'total_amount':r.total_amount,'labour_amount':r.labour_amount,'discount_amount':getattr(r,'discount_amount',Decimal('0')) or Decimal('0')}

@router.post('/repairs/{repair_id}/deliver', dependencies=[Depends(require_permission('REPAIR_UPDATE'))])
def repair_deliver(repair_id:str, version:int, payload:RepairDeliverIn|None=None, user:User=Depends(require_permission('REPAIR_UPDATE')), db:Session=Depends(db_session)):
    try:
        admin_override = user.role.code.upper() == "ADMIN"
        r = RepairService(db).deliver(
            repair_id, user.branch_id, user.id,
            version=version,
            admin_override=admin_override,
            hand_over_date=payload.hand_over_date if payload else None,
            warranty_period=payload.warranty_period if payload else None,
        )
        db.commit()
        return {'repair_id':str(r.id),'repair_no':r.repair_no,'status':r.status,'hand_over_date':r.hand_over_date,'warranty_period':r.warranty_period,'admin_override':admin_override}
    except RepairValidationError as e:
        db.rollback(); raise HTTPException(400,str(e))

@router.post('/repairs/{repair_id}/handover-return', dependencies=[Depends(require_permission('REPAIR_UPDATE'))])
def repair_handover_return(repair_id:str, payload:RepairReturnHandoverIn, user:User=Depends(require_permission('REPAIR_UPDATE')), db:Session=Depends(db_session)):
    if payload.version is None: raise HTTPException(409,'Repair version is required; reload the record')
    r=commit_or_400(db,lambda:RepairService(db).handover_returned(
        repair_id,
        user.branch_id,
        user.id,
        version=payload.version,
        hand_over_date=payload.hand_over_date,
        refund_amount=payload.refund_amount,
        refund_method=payload.refund_method,
        refund_reference=payload.refund_reference,
    ))
    return {'repair_id':str(r.id),'repair_no':r.repair_no,'status':r.status,'hand_over_date':r.hand_over_date,'warranty_period':r.warranty_period,'version':r.version,'advance_paid':RepairService(db).advance_paid_net(r.id,user.branch_id)}

@router.post('/repairs/{repair_id}/void')
def repair_void_quick(repair_id: str, reason: str, admin_password: str | None = None, version: int | None = None, user: User = Depends(require_permission('ADMIN_PANEL')), db: Session = Depends(db_session)):
    """Chunk 16o Fix 8 — Admin-only void of a Quick Repair with payment reversal."""
    if getattr(user.role, 'code', '').upper() != 'ADMIN':
        raise HTTPException(403, 'Admin only')
    require_admin_reauth(user=user, password=admin_password, db=db, action='void quick repair')
    r = commit_or_400(db, lambda: RepairService(db).void_quick_repair(
        repair_id=_uuid.UUID(repair_id),
        branch_id=user.branch_id,
        admin_user_id=user.id,
        reason=reason,
        version=version,
    ))
    return {'repair_id': str(r.id), 'repair_no': r.repair_no, 'status': r.status, 'version': r.version}

@router.post('/repairs/{repair_id}/cancel', dependencies=[Depends(require_permission('REPAIR_UPDATE'))])
def repair_cancel(repair_id:str,payload:RepairCancelIn,user:User=Depends(require_permission('REPAIR_UPDATE')),db:Session=Depends(db_session)):
    if payload.version is None: raise HTTPException(409,'Repair version is required; reload the record')
    r=commit_or_400(db,lambda:RepairService(db).cancel(repair_id,user.branch_id,user.id,version=payload.version,reason=payload.reason)); return {'repair_id':str(r.id),'status':r.status}

@router.post('/repairs/{repair_id}/notify', dependencies=[Depends(require_permission('REPAIR_UPDATE'))])
def repair_notify(repair_id:str,version:int|None=None,user:User=Depends(require_permission('REPAIR_UPDATE')),db:Session=Depends(db_session)):
    if version is None: raise HTTPException(409,'Repair version is required; reload the record')
    r=commit_or_400(db,lambda:RepairService(db).mark_notified(repair_id,user.branch_id,user.id,version=version))
    return {'repair_id':str(r.id),'customer_notified_at':r.customer_notified_at,'version':r.version}

@router.post('/repairs/{repair_id}/unrepairable', dependencies=[Depends(require_permission('REPAIR_UPDATE'))])
def repair_unrepairable(repair_id:str,payload:RepairCancelIn,user:User=Depends(require_permission('REPAIR_UPDATE')),db:Session=Depends(db_session)):
    if payload.version is None: raise HTTPException(409,'Repair version is required; reload the record')
    r=commit_or_400(db,lambda:RepairService(db).mark_unrepairable(repair_id,user.branch_id,user.id,version=payload.version,reason=payload.reason))
    return {'repair_id':str(r.id),'status':r.status,'return_reason':r.return_reason,'hand_over_date':r.hand_over_date,'version':r.version}

@router.get('/repairs/{repair_id}/timeline', dependencies=[Depends(require_permission('REPAIR_CREATE'))])
def repair_timeline(repair_id:str,user:User=Depends(require_permission('REPAIR_CREATE')),db:Session=Depends(db_session)):
    return RepairService(db).timeline(repair_id,user.branch_id)

@router.post('/day/start', dependencies=[Depends(require_permission('DAY_MANAGE'))])
def day_start(payload:DayStartIn,user:User=Depends(require_permission('DAY_MANAGE')),db:Session=Depends(db_session)):
    r=commit_or_400(db,lambda:DayFinanceService(db).start_day(branch_id=user.branch_id,user_id=user.id,**payload.model_dump())); return {'day_session_id':str(r.day_session_id),'business_date':r.business_date,'opening_cash':r.opening_cash}

@router.post('/day/opening-correction', dependencies=[Depends(require_permission('DAY_MANAGE'))])
def day_opening_correction(payload:DayOpeningCorrectionIn, admin_password:str|None=None, user:User=Depends(require_permission('DAY_MANAGE')), db:Session=Depends(db_session)):
    if payload.version is None: raise HTTPException(409,'Day version is required; reload the record')
    require_admin_reauth(user=user,password=admin_password,db=db,action='opening cash correction')
    row=commit_or_400(db,lambda:DayFinanceService(db).correct_opening(day_session_id=payload.day_session_id,user_id=user.id,opening_cash=payload.opening_cash,denominations=payload.denominations,reason=payload.reason,version=payload.version))
    return {'day_session_id':str(row.id),'opening_cash':row.opening_cash}

@router.post('/day/continue', dependencies=[Depends(require_permission('DAY_MANAGE'))])
def day_continue(payload:DateRangeIn,user:User=Depends(require_permission('DAY_MANAGE')),db:Session=Depends(db_session)):
    if user.role.code.upper() != 'ADMIN': raise HTTPException(403,'Admin only')
    row=commit_or_400(db,lambda:DayFinanceService(db).continue_day(branch_id=user.branch_id,business_date=payload.start)); return {'day_session_id':str(row.id),'status':row.status}


@router.post('/day/reload', dependencies=[Depends(require_permission('DAY_MANAGE'))])
def day_reload(payload:ReloadIn,user:User=Depends(require_permission('DAY_MANAGE')),db:Session=Depends(db_session)):
    from app.models.finance import DaySession
    day=db.get(DaySession,payload.day_session_id)
    if not day or day.branch_id != user.branch_id:
        raise HTTPException(404,'Day session not found')
    r=commit_or_400(db,lambda:DayFinanceService(db).add_reload(day_session_id=payload.day_session_id,user_id=user.id,provider=payload.provider,amount=payload.amount,note=payload.note,branch_id=user.branch_id)); return {'reload_id':str(r.id),'amount':r.amount,'provider':r.provider}

@router.post('/day/cash-in', dependencies=[Depends(require_permission('DAY_MANAGE'))])
def day_cash_in(payload:CashInIn,user:User=Depends(require_permission('DAY_MANAGE')),db:Session=Depends(db_session)):
    status=DayFinanceService(db)
    row=status._open(user.branch_id,today_local())
    if not row: raise HTTPException(400,'No open business day')
    r=commit_or_400(db,lambda:status.add_other_cash_in(branch_id=user.branch_id,day_session_id=row.id,user_id=user.id,amount=payload.amount,note=payload.note)); return {'cash_in_id':str(r.id),'amount':r.amount}

@router.post('/day/shift-end', dependencies=[Depends(require_permission('DAY_MANAGE'))])
def shift_end(payload: ShiftEndIn, user: User=Depends(require_permission('DAY_MANAGE')), db: Session=Depends(db_session)):
    is_admin = (getattr(user.role, 'code', '') or '').upper() == 'ADMIN'
    if not is_admin and payload.actual_cash is None:
        raise HTTPException(400, 'Drawer cash count is required for cashier Shift End')
    gate = _close_backup_gate(db, user, "Shift End")
    if gate is not None: return gate
    r=commit_or_400(db, lambda: DayFinanceService(db).shift_end(
        branch_id=user.branch_id,
        business_date=payload.start,
        user_id=user.id,
        actual_cash=payload.actual_cash,
        denominations=payload.denominations,
        is_admin=is_admin,
    ))
    return {'day_session_id':str(r.id),'status':r.status,'shift_end_at':r.shift_end_at}

@router.post('/day/reopen', dependencies=[Depends(require_permission('DAY_MANAGE'))])
def day_reopen(payload:DateRangeIn, admin_password:str|None=None, user:User=Depends(require_permission('DAY_MANAGE')), db:Session=Depends(db_session)):
    require_admin_reauth(user=user,password=admin_password,db=db,action='Day End reopen')
    row=commit_or_400(db,lambda:DayFinanceService(db).reopen_closed_day(branch_id=user.branch_id,business_date=payload.start,user_id=user.id))
    return {'day_session_id':str(row.id),'status':row.status}

@router.post('/day/{day_session_id}/end', dependencies=[Depends(require_permission('DAY_MANAGE'))])
def day_end(day_session_id:str,payload:DayEndIn,user:User=Depends(require_permission('DAY_MANAGE')),db:Session=Depends(db_session)):
    day = db.get(__import__('app.models.finance', fromlist=['DaySession']).DaySession, day_session_id)
    if not day or day.branch_id != user.branch_id:
        raise HTTPException(404, 'Day session not found')
    is_admin = (getattr(user.role, 'code', '') or '').upper() == 'ADMIN'
    if not is_admin and payload.actual_cash is None:
        raise HTTPException(400, 'Drawer cash count is required for cashier Day End')
    gate = _close_backup_gate(db, user, "Day End")
    if gate is not None: return gate
    if payload.version is None: raise HTTPException(409,'Day version is required; reload the record')
    r=commit_or_400(db,lambda:DayFinanceService(db).end_day(
        day_session_id=day_session_id,
        user_id=user.id,
        is_admin=is_admin,
        **payload.model_dump(),
    ))
    return {'day_session_id':str(r.day_session_id),'expected_cash':r.expected_cash,'actual_cash':r.actual_cash,'difference':r.difference}

@router.post('/approvals', dependencies=[Depends(require_permission('APPROVAL_REQUEST'))])
def approval_create(payload:ApprovalCreateIn,user:User=Depends(require_permission('APPROVAL_REQUEST')),db:Session=Depends(db_session)):
    r=commit_or_400(db,lambda:ApprovalService(db).request(branch_id=user.branch_id,requester_user_id=user.id,**payload.model_dump())); return {'approval_id':str(r.id),'status':r.status,'approval_action_id':r.approval_action_id}

@router.post('/approvals/{approval_id}/review', dependencies=[Depends(require_permission('APPROVAL_REVIEW'))])
def approval_review(approval_id:str,payload:ApprovalReviewIn,user:User=Depends(require_permission('APPROVAL_REVIEW')),db:Session=Depends(db_session)):
    try:
        row = db.scalar(select(ApprovalRequest).where(ApprovalRequest.id == approval_id, ApprovalRequest.branch_id == user.branch_id).with_for_update())
        if not row or row.status != 'PENDING':
            raise HTTPException(400, 'Approval request not found or already reviewed')
        if payload.version is None: raise HTTPException(409, 'Approval version is required; reload the record')
        if row.version != payload.version: raise HTTPException(409, 'Approval request changed; reload before reviewing')
        reviewed = ApprovalService(db).review(approval_id, branch_id=user.branch_id, reviewer_user_id=user.id, **{k:v for k,v in payload.model_dump().items() if k != 'version'})
        result = None
        if reviewed.status == 'APPROVED' and reviewed.action_type == 'DISCOUNT_OVERRIDE':
            sale_payload = (reviewed.payload_json or {}).get('sale')
            if not sale_payload:
                raise ValueError('Discount approval payload is missing sale data')
            from uuid import UUID
            from datetime import datetime
            lines = tuple(SaleLineInput(item_id=UUID(x['item_id']), quantity=Decimal(str(x['quantity'])), unit_price=Decimal(str(x['unit_price'])) if x.get('unit_price') is not None else None, discount=Decimal(str(x.get('discount','0'))), serialized_unit_id=UUID(x['serialized_unit_id']) if x.get('serialized_unit_id') else None) for x in sale_payload['lines'])
            payments = tuple(PaymentInput(method=x['method'], amount=Decimal(str(x['amount'])), reference=x.get('reference')) for x in sale_payload.get('payments', []))
            sale_dt = datetime.fromisoformat(sale_payload['sale_datetime']) if sale_payload.get('sale_datetime') else None
            cashier_id = UUID((reviewed.payload_json or {}).get('cashier_id'))
            req = SaleRequest(branch_id=user.branch_id, cashier_id=cashier_id, lines=lines, payments=payments, document_type=sale_payload.get('document_type','SYSTEM_PRINTED'), manual_invoice_ref=sale_payload.get('manual_invoice_ref'), customer_id=UUID(sale_payload['customer_id']) if sale_payload.get('customer_id') else None, sale_datetime=sale_dt, idempotency_key=sale_payload.get('idempotency_key'), credit_sale=bool(sale_payload.get('credit_sale')), cash_received=Decimal(str(sale_payload['cash_received'])) if sale_payload.get('cash_received') is not None else None, admin_discount_approved=True)
            result = SaleService(db).complete(req)
            reviewed.source_transaction_id = result.sale_id
        db.commit()
        return {'approval_id':str(reviewed.id),'status':reviewed.status,'executed_sale_id':str(result.sale_id) if result else None}
    except HTTPException:
        db.rollback(); raise
    except (ApprovalError, ValueError) as e:
        db.rollback(); raise HTTPException(400,str(e))

@router.post('/settlements', dependencies=[Depends(require_permission('CREDIT_SETTLE'))])
def settlement(payload:SettlementIn,user:User=Depends(require_permission('CREDIT_SETTLE')),db:Session=Depends(db_session)):
    r=commit_or_400(db,lambda:SettlementService(db).settle(branch_id=user.branch_id,user_id=user.id,**payload.model_dump())); return {'settlement_id':str(r.id),'proof_no':r.proof_no,'remaining_outstanding':r.remaining_outstanding}

@router.post('/repairs/{repair_id}/part', dependencies=[Depends(require_permission('REPAIR_UPDATE'))])
def repair_part(repair_id:str,payload:RepairPartIn,admin_password:str|None=None,user:User=Depends(require_permission('REPAIR_UPDATE')),db:Session=Depends(db_session)):
    if payload.admin_override:
        if not str(payload.override_reason or '').strip():
            raise HTTPException(400,'Override reason is required to attach a non-FIFO unit')
        require_admin_reauth(user=user,password=admin_password,db=db,action='repair part unit override')
    part=commit_or_400(db,lambda:RepairService(db).add_part(repair_id,user.branch_id,user.id,RepairPartInput(**payload.model_dump())))
    return {'part_id':str(part.id),'quantity':part.quantity,'charge_amount':part.charge_amount,'fifo_cost':part.fifo_cost if user.role.code.upper() == 'ADMIN' else None,'serialized_unit_id':str(part.serialized_unit_id) if part.serialized_unit_id else None}



@router.post('/repairs/{repair_id}/consumable', dependencies=[Depends(require_permission('REPAIR_UPDATE'))])
def repair_consumable(repair_id:str,payload:RepairConsumableIn,user:User=Depends(require_permission('REPAIR_UPDATE')),db:Session=Depends(db_session)):
    commit_or_400(db,lambda:RepairService(db).add_consumable(repair_id,user.branch_id,user.id,RepairConsumableInput(item_id=payload.item_id,quantity=payload.quantity,notes=payload.notes)))
    return RepairService(db).detail(repair_id,user.branch_id,include_costs=user.role.code.upper() == 'ADMIN')


@router.post('/repairs/{repair_id}/consumable/{consumable_id}/remove', dependencies=[Depends(require_permission('REPAIR_UPDATE'))])
def repair_consumable_remove(repair_id:str, consumable_id:str, payload:RepairConsumableRemoveIn | None = None, user:User=Depends(require_permission('REPAIR_UPDATE')), db:Session=Depends(db_session)):
    reason = (payload.reason if payload is not None else '') or ''
    commit_or_400(db,lambda:RepairService(db).remove_consumable(repair_id,consumable_id,user.branch_id,user.id,reason=reason))
    return RepairService(db).detail(repair_id,user.branch_id,include_costs=user.role.code.upper() == 'ADMIN')


@router.post('/repairs/{repair_id}/part/{part_id}/remove', dependencies=[Depends(require_permission('REPAIR_UPDATE'))])
def repair_part_remove(repair_id:str, part_id:str, payload:RepairPartRemoveIn, user:User=Depends(require_permission('REPAIR_UPDATE')), db:Session=Depends(db_session)):
    part=commit_or_400(db,lambda:RepairService(db).remove_part(repair_id,part_id,user.branch_id,user.id,condition=payload.condition,reason=payload.reason))
    return {'part_id':str(part.id),'status':part.status,'serialized_unit_id':str(part.serialized_unit_id) if part.serialized_unit_id else None}

@router.post('/repairs/{repair_id}/part/{part_id}/damage-review', dependencies=[Depends(require_permission('WARRANTY_DECIDE'))])
def repair_part_damage_review(repair_id:str, part_id:str, payload:ApprovalReviewIn, admin_password:str|None=None, user:User=Depends(require_permission('WARRANTY_DECIDE')), db:Session=Depends(db_session)):
    if payload.approve: require_admin_reauth(user=user,password=admin_password,db=db,action='damage/loss approval')
    result=commit_or_400(db,lambda:RepairService(db).review_damaged_part(part_id,user.branch_id,user.id,approve_loss=payload.approve,reason=payload.reject_reason or ('Approved damage/loss' if payload.approve else 'Damage review rejected'),version=payload.version))
    return result

@router.get('/repairs/{repair_id}/warranty')
def repair_warranty(repair_id:str,user:User=Depends(require_permission('REPAIR_CREATE')),db:Session=Depends(db_session)):
    row=db.scalar(select(RepairWarranty).join(Repair, Repair.id==RepairWarranty.repair_id).where(RepairWarranty.repair_id==repair_id, Repair.branch_id==user.branch_id))
    if not row: raise HTTPException(404,'Repair warranty not found')
    eff_expiry = row.expiry_date
    if eff_expiry is None and (row.warranty_period or '').strip().upper() in {'CHECKING ONLY', 'CHECKING'}:
        eff_expiry = row.start_date + timedelta(days=CHECKING_ONLY_DAYS)
    status=warranty_status(row.start_date, eff_expiry, today_local(), warranty_type=row.warranty_period)
    if row.status != status and status in {'ACTIVE','EXPIRED'}:
        row.status=status; db.commit()
    return {'repair_warranty_id':str(row.id),'repair_id':str(row.repair_id),'start_date':row.start_date,'expiry_date':eff_expiry,'warranty_period':row.warranty_period,'status':status}

@router.get('/repairs', dependencies=[Depends(require_permission('REPAIR_CREATE'))])
def repair_list(
    q: str = '',
    status: str | None = None,
    scope: str | None = None,
    quick_only: bool = False,
    limit: int = 100,
    offset: int = 0,
    paginated: bool = False,
    user:User=Depends(require_permission('REPAIR_CREATE')),
    db:Session=Depends(db_session),
):
    from app.models.sales import Repair, RepairPayment
    from decimal import Decimal
    from sqlalchemy import func, or_
    import re as _re

    stmt = select(Repair).where(Repair.branch_id == user.branch_id)
    if quick_only:
        stmt = stmt.where(Repair.is_quick_repair.is_(True))
    scope_clean = (scope or '').strip().lower()
    if scope_clean == 'active':
        stmt = stmt.where(Repair.status.in_(RepairService.ACTIVE_STATUSES))
    elif scope_clean == 'history':
        stmt = stmt.where(Repair.status.in_({'DELIVERED', 'RETURNED TO CUSTOMER', 'CANCELLED'}))

    if status and status.strip().upper() != 'ALL':
        stmt = stmt.where(Repair.status == status.strip().upper())

    term = (q or '').strip()
    if term:
        like = f'%{term}%'
        conds = [
            Repair.repair_no.ilike(like),
            Repair.repair_invoice_ref.ilike(like),
            Repair.customer_name.ilike(like),
            Repair.contact_no.ilike(like),
            Repair.device_brand.ilike(like),
            Repair.model.ilike(like),
            Repair.device_imei.ilike(like),
            Repair.quick_service_name.ilike(like),
            Repair.quick_service_type.ilike(like),
        ]
        digits = _re.sub(r'\D+', '', term)
        if len(digits) >= 4:
            tail = digits[-9:] if digits.startswith('94') and len(digits) >= 11 else (digits[1:] if digits.startswith('0') and len(digits) >= 9 else digits)
            stripped_col = func.regexp_replace(func.coalesce(Repair.contact_no, ''), r'[^0-9]', '', 'g')
            conds.append(stripped_col.ilike(f'%{tail}%'))
        stmt = stmt.where(or_(*conds))

    safe_limit = max(1, min(int(limit), 500))
    safe_offset = max(0, int(offset))
    total = int(db.scalar(select(func.count()).select_from(stmt.subquery())) or 0) if paginated else 0
    rows = db.scalars(stmt.order_by(Repair.date_in.desc()).offset(safe_offset).limit(safe_limit)).all()

    repair_ids = [r.id for r in rows]
    paid_map: dict = {}
    rev_map: dict = {}
    if repair_ids:
        receipt_rows = db.execute(
            select(RepairPayment.repair_id, func.coalesce(func.sum(RepairPayment.amount), 0))
            .where(RepairPayment.repair_id.in_(repair_ids), RepairPayment.payment_type == 'RECEIPT')
            .group_by(RepairPayment.repair_id)
        ).all()
        paid_map = {rid: Decimal(amt or 0) for rid, amt in receipt_rows}
        reversal_rows = db.execute(
            select(RepairPayment.repair_id, func.coalesce(func.sum(RepairPayment.amount), 0))
            .where(RepairPayment.repair_id.in_(repair_ids), RepairPayment.payment_type == 'REVERSAL')
            .group_by(RepairPayment.repair_id)
        ).all()
        rev_map = {rid: Decimal(amt or 0) for rid, amt in reversal_rows}

    out = []
    for r in rows:
        # Align with RepairService.outstanding(): total_amount - RECEIPT - REVERSAL (reversals are negative).
        paid = paid_map.get(r.id, Decimal('0'))
        reversed_amount = rev_map.get(r.id, Decimal('0'))
        outstanding = RepairService.money(Decimal(r.total_amount or 0) - paid - reversed_amount)
        out.append({
            'repair_id': str(r.id), 'repair_no': r.repair_no, 'repair_invoice_ref': r.repair_invoice_ref,
            'status': r.status,
            'device_brand': r.device_brand, 'model': r.model, 'device_imei': r.device_imei,
            'customer_id': str(r.customer_id) if r.customer_id else None,
            'customer_name': r.customer_name, 'contact_no': r.contact_no,
            'contact_no_normalized': normalize_phone(r.contact_no),
            'reported_fault': r.reported_fault, 'date_in': r.date_in, 'hand_over_date': r.hand_over_date,
            'customer_notified_at': r.customer_notified_at, 'return_reason': r.return_reason,
            'description_amount': r.description_amount, 'warranty_period': r.warranty_period,
            'labour_amount': r.labour_amount,
            'discount_amount': getattr(r, 'discount_amount', Decimal('0')) or Decimal('0'),
            'total_amount': r.total_amount, 'final_amount': r.final_amount, 'outstanding': outstanding,
            'is_quick_repair': bool(getattr(r, 'is_quick_repair', False)),
            'quick_service_name': getattr(r, 'quick_service_name', None),
            'quick_service_type': getattr(r, 'quick_service_type', None),
            'version': r.version,
        })
    if paginated:
        return {
            'items': out,
            'total': total,
            'limit': safe_limit,
            'offset': safe_offset,
            'has_more': safe_offset + len(out) < total,
        }
    return out

@router.get('/day/status', response_model=DayStatusOut, dependencies=[Depends(require_permission('DAY_MANAGE'))])
def day_status(user:User=Depends(require_permission('DAY_MANAGE')),db:Session=Depends(db_session)):
    business_date = today_local()
    row=DayFinanceService(db)._open(user.branch_id,business_date)
    if not row:
        return DayStatusOut(day_session_id=None,business_date=business_date,status='NOT_STARTED',opening_cash=0)
    expected=DayFinanceService(db).expected_cash(row)
    return DayStatusOut(day_session_id=row.id,business_date=row.business_date,status=row.status,opening_cash=row.opening_cash,expected_cash=expected,version=row.version)
