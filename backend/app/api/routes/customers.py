from datetime import datetime, timezone
from decimal import Decimal
import re
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select, or_, func
from sqlalchemy.orm import Session
from app.api.deps import db_session, require_permission
from app.core.phone import normalize_phone
from app.core.time import today_local
from app.models.master import Item, User
from app.models.inventory import SerializedUnit
from app.models.sales import Customer, Sale, CreditSettlement, Repair, SaleLine, Return
from app.models.sales import Payment, RepairPayment, RepairWarranty
from app.schemas.api import CustomerIn, CustomerUpdateIn
from app.models.security import AuditLog
from app.models.warranty import WarrantyClaim, ProductWarranty
from app.services.warranty_calculator import warranty_status

router = APIRouter(prefix="/customers", tags=["customers"])

_CENT = Decimal("0.01")


def _money(val) -> Decimal:
    return Decimal(val or 0).quantize(_CENT)


def _customer_dict(x: Customer) -> dict:
    return {
        "customer_id": str(x.id),
        "name": x.name,
        "contact_no": x.contact_no,
        "contact_no_normalized": x.contact_no_normalized or normalize_phone(x.contact_no),
        "notes": x.notes,
        "version": x.version,
        "created_at": x.created_at,
    }


@router.get("")
def list_customers(q: str = "", limit: int = 50, user: User = Depends(require_permission("SALE_CREATE")), db: Session = Depends(db_session)):
    term = q.strip()
    limit = max(1, min(int(limit), 100))
    stmt = select(Customer).where(Customer.is_active.is_(True))
    if term:
        like = f"%{term}%"
        conds = [Customer.name.ilike(like), Customer.contact_no.ilike(like)]
        norm = normalize_phone(term)
        if norm:
            conds.append(Customer.contact_no_normalized.ilike(f"%{norm}%"))
        digits = re.sub(r"\D+", "", term)
        if len(digits) >= 3:
            tail = digits[-9:] if digits.startswith("94") and len(digits) >= 11 else (digits[1:] if digits.startswith("0") and len(digits) >= 4 else digits)
            if tail:
                conds.append(Customer.contact_no_normalized.ilike(f"%{tail}%"))
        stmt = stmt.where(or_(*conds))
        order = (Customer.name.nullslast(), Customer.created_at.desc())
    else:
        # Empty search is used by the POS picker to show recent customers.
        order = (Customer.created_at.desc(),)
    rows = db.scalars(stmt.order_by(*order).limit(limit)).all()
    return [_customer_dict(x) for x in rows]


@router.get("/lookup")
def lookup_customer_by_phone(phone: str = "", user: User = Depends(require_permission("SALE_CREATE")), db: Session = Depends(db_session)):
    norm = normalize_phone(phone)
    if not norm:
        return []
    rows = db.scalars(
        select(Customer)
        .where(Customer.is_active.is_(True), Customer.contact_no_normalized == norm)
        .order_by(Customer.created_at.desc())
        .limit(20)
    ).all()
    return [_customer_dict(x) for x in rows]


@router.post("")
def create_customer(payload: CustomerIn, user: User = Depends(require_permission("SALE_CREATE")), db: Session = Depends(db_session)):
    name = (payload.name or "").strip() or None
    contact_no = (payload.contact_no or "").strip() or None
    contact_no_normalized = normalize_phone(contact_no)
    notes = (payload.notes or "").strip() or None
    row = Customer(name=name, contact_no=contact_no, contact_no_normalized=contact_no_normalized, notes=notes)
    db.add(row); db.flush()
    db.add(AuditLog(branch_id=user.branch_id, actor_user_id=user.id, action_type="CUSTOMER_CREATED", entity_type="CUSTOMER", entity_id=row.id, timestamp=datetime.now(timezone.utc), after_json={"name":row.name,"contact_no":row.contact_no,"contact_no_normalized":row.contact_no_normalized}, source_transaction_id=row.id))
    db.commit()
    return {"customer_id":str(row.id),"name":row.name,"contact_no":row.contact_no,"contact_no_normalized":row.contact_no_normalized,"notes":row.notes,"version":row.version}


@router.put("/{customer_id}")
def update_customer(customer_id: str, payload: CustomerUpdateIn, user: User = Depends(require_permission("SALE_CREATE")), db: Session = Depends(db_session)):
    row = db.scalar(select(Customer).where(Customer.id==customer_id, Customer.is_active.is_(True)).with_for_update())
    if not row: raise HTTPException(404,"Customer not found")
    if row.version != payload.version: raise HTTPException(409,"Customer changed; reload before editing")
    before={"name":row.name,"contact_no":row.contact_no,"contact_no_normalized":row.contact_no_normalized,"notes":row.notes}
    row.name=(payload.name or "").strip() or None
    row.contact_no=(payload.contact_no or "").strip() or None
    row.contact_no_normalized=normalize_phone(row.contact_no)
    row.notes=(payload.notes or "").strip() or None
    row.version += 1
    db.add(AuditLog(branch_id=user.branch_id, actor_user_id=user.id, action_type="CUSTOMER_EDITED", entity_type="CUSTOMER", entity_id=row.id, timestamp=datetime.now(timezone.utc), before_json=before, after_json={"name":row.name,"contact_no":row.contact_no,"contact_no_normalized":row.contact_no_normalized,"notes":row.notes}, source_transaction_id=row.id))
    db.commit(); return {"customer_id":str(row.id),"name":row.name,"contact_no":row.contact_no,"contact_no_normalized":row.contact_no_normalized,"notes":row.notes,"version":row.version}


@router.get("/{customer_id}/history")
def customer_history(customer_id:str, user:User=Depends(require_permission("REPORT_VIEW")), db:Session=Depends(db_session)):
    customer=db.get(Customer,customer_id)
    if not customer: raise HTTPException(404,"Customer not found")
    sales=db.scalars(select(Sale).where(Sale.branch_id==user.branch_id,Sale.customer_id==customer.id,Sale.status=="COMPLETED").order_by(Sale.sale_datetime.desc()).limit(100)).all()
    settlements=db.scalars(select(CreditSettlement).where(CreditSettlement.branch_id==user.branch_id,CreditSettlement.customer_id==customer.id).order_by(CreditSettlement.settlement_datetime.desc()).limit(100)).all()
    repairs=db.scalars(select(Repair).where(Repair.branch_id==user.branch_id,Repair.customer_id==customer.id).order_by(Repair.date_in.desc()).limit(100)).all()
    returns=db.execute(
        select(Return, Sale)
        .join(Sale, Sale.id==Return.original_sale_id)
        .where(Return.branch_id==user.branch_id, Sale.customer_id==customer.id)
        .order_by(Return.return_datetime.desc()).limit(100)
    ).all()
    claims=db.execute(
        select(WarrantyClaim, ProductWarranty, Sale, SaleLine)
        .join(ProductWarranty, ProductWarranty.id==WarrantyClaim.product_warranty_id)
        .join(SaleLine, SaleLine.id==ProductWarranty.sale_line_id)
        .join(Sale, Sale.id==SaleLine.sale_id)
        .where(WarrantyClaim.branch_id==user.branch_id, Sale.customer_id==customer.id)
        .order_by(WarrantyClaim.created_at.desc()).limit(100)
    ).all()
    return {"customer":{"customer_id":str(customer.id),"name":customer.name,"contact_no":customer.contact_no},
            "sales":[{"sale_id":str(x.id),"invoice_no":x.invoice_no,"date":x.sale_datetime,"total":x.grand_total} for x in sales],
            "settlements":[{"settlement_id":str(x.id),"date":x.settlement_datetime,"amount":x.amount,"method":x.payment_method,"remaining":x.remaining_outstanding} for x in settlements],
            "returns":[{"return_id":str(ret.id),"return_no":ret.return_no,"date":ret.return_datetime,"refund_total":ret.refund_total,"return_charge":ret.return_charge,"status":ret.status,"invoice_no":sale.invoice_no} for ret,sale in returns],
            "repairs":[{"repair_id":str(x.id),"repair_no":x.repair_no,"date":x.date_in,"status":x.status,"total":x.total_amount} for x in repairs],
            "warranty_claims":[{"claim_id":str(c.id),"claim_no":c.claim_no,"date":c.created_at,"decision":c.admin_decision,
                               "outcome":c.replacement_outcome,"item_id":str(c.item_id),"warranty_no":w.warranty_no,
                               "invoice_no":sale.invoice_no} for c,w,sale,line in claims]}


@router.get("/{customer_id}/profile")
def customer_profile(
    customer_id: str,
    item_q: str = "",
    sales_limit: int = 50,
    sales_offset: int = 0,
    items_limit: int = 100,
    items_offset: int = 0,
    user: User = Depends(require_permission("REPORT_VIEW")),
    db: Session = Depends(db_session),
):
    """Full unified customer profile (purchases, items, repairs/devices, warranties, totals)."""
    customer = db.get(Customer, customer_id)
    if not customer:
        raise HTTPException(404, "Customer not found")

    cust_norm = customer.contact_no_normalized or normalize_phone(customer.contact_no)
    safe_sales_limit = max(1, min(int(sales_limit), 500))
    safe_sales_offset = max(0, int(sales_offset))
    safe_items_limit = max(1, min(int(items_limit), 500))
    safe_items_offset = max(0, int(items_offset))
    today = today_local()

    # --- All completed sales for totals + paginated list ---
    all_sales_stmt = (
        select(Sale)
        .where(Sale.branch_id == user.branch_id, Sale.customer_id == customer.id, Sale.status == "COMPLETED")
        .order_by(Sale.sale_datetime.desc())
    )
    sales_count = int(db.scalar(select(func.count()).select_from(all_sales_stmt.subquery())) or 0)
    total_spent = _money(
        db.scalar(
            select(func.coalesce(func.sum(Sale.grand_total), 0))
            .where(Sale.branch_id == user.branch_id, Sale.customer_id == customer.id, Sale.status == "COMPLETED")
        )
    )
    total_sale_paid = _money(
        db.scalar(
            select(func.coalesce(func.sum(Payment.amount), 0))
            .join(Sale, Sale.id == Payment.sale_id)
            .where(Sale.branch_id == user.branch_id, Sale.customer_id == customer.id, Sale.status == "COMPLETED")
        )
    )
    total_settled = _money(
        db.scalar(
            select(func.coalesce(func.sum(CreditSettlement.amount), 0))
            .where(CreditSettlement.branch_id == user.branch_id, CreditSettlement.customer_id == customer.id)
        )
    )
    outstanding_credit = max(Decimal("0.00"), _money(total_spent - total_sale_paid - total_settled))

    sales_rows = db.scalars(all_sales_stmt.offset(safe_sales_offset).limit(safe_sales_limit)).all()
    sale_ids = [s.id for s in sales_rows]
    pay_map: dict = {}
    pay_methods_map: dict = {}
    settle_sale_map: dict = {}
    if sale_ids:
        for sid, method, amt in db.execute(
            select(Payment.sale_id, Payment.payment_method, func.coalesce(func.sum(Payment.amount), 0))
            .where(Payment.sale_id.in_(sale_ids))
            .group_by(Payment.sale_id, Payment.payment_method)
        ).all():
            pay_map[sid] = pay_map.get(sid, Decimal("0")) + Decimal(amt or 0)
            pay_methods_map.setdefault(sid, []).append(f"{method} {_money(amt)}")
        for sid, amt in db.execute(
            select(CreditSettlement.sale_id, func.coalesce(func.sum(CreditSettlement.amount), 0))
            .where(CreditSettlement.branch_id == user.branch_id, CreditSettlement.sale_id.in_(sale_ids))
            .group_by(CreditSettlement.sale_id)
        ).all():
            settle_sale_map[sid] = Decimal(amt or 0)

    sales_out = []
    for s in sales_rows:
        paid = _money(pay_map.get(s.id, Decimal("0")) + settle_sale_map.get(s.id, Decimal("0")))
        balance = max(Decimal("0.00"), _money(Decimal(s.grand_total or 0) - paid))
        summary = ", ".join(pay_methods_map.get(s.id, [])) or ("CREDIT" if balance > 0 else "—")
        sales_out.append({
            "sale_id": str(s.id),
            "invoice_no": s.invoice_no,
            "manual_invoice_ref": s.manual_invoice_ref,
            "date": s.sale_datetime,
            "total": s.grand_total,
            "paid": paid,
            "balance": balance,
            "payment_summary": summary,
            "status": s.status,
        })

    # --- Purchased items across customer sales ---
    items_stmt = (
        select(SaleLine, Sale, Item, SerializedUnit)
        .join(Sale, Sale.id == SaleLine.sale_id)
        .join(Item, Item.id == SaleLine.item_id)
        .outerjoin(SerializedUnit, SerializedUnit.id == SaleLine.serialized_unit_id)
        .where(Sale.branch_id == user.branch_id, Sale.customer_id == customer.id, Sale.status == "COMPLETED")
    )
    if item_q.strip():
        like = f"%{item_q.strip()}%"
        items_stmt = items_stmt.where(
            or_(
                Item.description.ilike(like),
                Item.item_code.ilike(like),
                Sale.invoice_no.ilike(like),
                SerializedUnit.serial_number.ilike(like),
            )
        )
    items_total = int(db.scalar(select(func.count()).select_from(items_stmt.subquery())) or 0)
    purchased_rows = db.execute(
        items_stmt.order_by(Sale.sale_datetime.desc()).offset(safe_items_offset).limit(safe_items_limit)
    ).all()
    purchased_items = [
        {
            "sale_line_id": str(line.id),
            "sale_id": str(sale.id),
            "invoice_no": sale.invoice_no,
            "date": sale.sale_datetime,
            "item_id": str(item.id),
            "item_code": item.item_code,
            "description": item.description,
            "quantity": line.quantity,
            "unit_price": line.unit_price,
            "final_total": line.final_total,
            "serial_number": unit.serial_number if unit else None,
        }
        for line, sale, item, unit in purchased_rows
    ]

    # --- Repairs (linked by customer_id OR unlinked with matching normalized phone) ---
    linked_repairs = db.scalars(
        select(Repair)
        .where(Repair.branch_id == user.branch_id, Repair.customer_id == customer.id)
        .order_by(Repair.date_in.desc())
        .limit(200)
    ).all()
    linked_ids = {r.id for r in linked_repairs}

    suggested_repairs: list[Repair] = []
    if cust_norm:
        candidates = db.scalars(
            select(Repair)
            .where(
                Repair.branch_id == user.branch_id,
                Repair.customer_id.is_(None),
                Repair.contact_no.is_not(None),
            )
            .order_by(Repair.date_in.desc())
            .limit(500)
        ).all()
        for rep in candidates:
            if rep.id not in linked_ids and normalize_phone(rep.contact_no) == cust_norm:
                suggested_repairs.append(rep)

    all_repairs = [(r, "LINKED") for r in linked_repairs] + [(r, "SUGGESTED") for r in suggested_repairs]
    all_repairs.sort(key=lambda pair: pair[0].date_in or datetime.min.replace(tzinfo=timezone.utc), reverse=True)
    rep_ids = [r.id for r, _ in all_repairs]
    rep_paid_map: dict = {}
    rep_rev_map: dict = {}
    if rep_ids:
        for rid, amt in db.execute(
            select(RepairPayment.repair_id, func.coalesce(func.sum(RepairPayment.amount), 0))
            .where(RepairPayment.repair_id.in_(rep_ids), RepairPayment.payment_type == "RECEIPT")
            .group_by(RepairPayment.repair_id)
        ).all():
            rep_paid_map[rid] = Decimal(amt or 0)
        for rid, amt in db.execute(
            select(RepairPayment.repair_id, func.coalesce(func.sum(RepairPayment.amount), 0))
            .where(RepairPayment.repair_id.in_(rep_ids), RepairPayment.payment_type == "REVERSAL")
            .group_by(RepairPayment.repair_id)
        ).all():
            rep_rev_map[rid] = Decimal(amt or 0)

    repairs_out = []
    open_repairs_count = 0
    for r, match_type in all_repairs:
        if r.status not in {"DELIVERED", "RETURNED TO CUSTOMER", "CANCELLED"}:
            open_repairs_count += 1
        outstanding = _money(Decimal(r.total_amount or 0) - rep_paid_map.get(r.id, Decimal("0")) - rep_rev_map.get(r.id, Decimal("0")))
        repairs_out.append({
            "repair_id": str(r.id),
            "repair_no": r.repair_no,
            "repair_invoice_ref": r.repair_invoice_ref,
            "match_type": match_type,
            "date": r.date_in,
            "date_in": r.date_in,
            "hand_over_date": r.hand_over_date,
            "status": r.status,
            "device_brand": r.device_brand,
            "model": r.model,
            "device_imei": r.device_imei,
            "reported_fault": r.reported_fault,
            "contact_no": r.contact_no,
            "contact_no_normalized": normalize_phone(r.contact_no),
            "total": r.total_amount,
            "final_amount": r.final_amount,
            "outstanding": outstanding,
        })

    # --- Product warranties ---
    pw_rows = db.execute(
        select(ProductWarranty, SaleLine, Sale, Item, SerializedUnit)
        .join(SaleLine, SaleLine.id == ProductWarranty.sale_line_id)
        .join(Sale, Sale.id == SaleLine.sale_id)
        .outerjoin(Item, Item.id == SaleLine.item_id)
        .outerjoin(SerializedUnit, SerializedUnit.id == ProductWarranty.serialized_unit_id)
        .where(ProductWarranty.branch_id == user.branch_id, Sale.customer_id == customer.id)
        .order_by(ProductWarranty.created_at.desc())
        .limit(200)
    ).all()
    product_warranties = [
        {
            "warranty_id": str(pw.id),
            "warranty_no": pw.warranty_no,
            "invoice_no": sale.invoice_no,
            "item_code": item.item_code if item else None,
            "description": item.description if item else None,
            "serial_number": unit.serial_number if unit else None,
            "warranty_type": pw.warranty_type,
            "duration_value": pw.duration_value,
            "start_date": pw.start_date,
            "expiry_date": pw.expiry_date,
            "status": warranty_status(pw.start_date, pw.expiry_date, today, warranty_type=pw.warranty_type),
        }
        for pw, _line, sale, item, unit in pw_rows
    ]

    # --- Repair warranties ---
    repair_warranties = []
    match_map = {r.id: m for r, m in all_repairs}
    if rep_ids:
        rw_rows = db.execute(
            select(RepairWarranty, Repair)
            .join(Repair, Repair.id == RepairWarranty.repair_id)
            .where(Repair.branch_id == user.branch_id, RepairWarranty.repair_id.in_(rep_ids))
            .order_by(RepairWarranty.created_at.desc())
            .limit(200)
        ).all()
        for rw, rep in rw_rows:
            st = warranty_status(rw.start_date, rw.expiry_date, today, warranty_type=rw.warranty_period)
            if st in {"CHECKING_ONLY", "NOT_STARTED"}:
                st = "ACTIVE" if rw.expiry_date is None or today <= rw.expiry_date else "EXPIRED"
            repair_warranties.append({
                "repair_warranty_id": str(rw.id),
                "repair_id": str(rep.id),
                "repair_no": rep.repair_no,
                "repair_invoice_ref": rep.repair_invoice_ref,
                "device_brand": rep.device_brand,
                "model": rep.model,
                "device_imei": rep.device_imei,
                "warranty_period": rw.warranty_period,
                "start_date": rw.start_date,
                "expiry_date": rw.expiry_date,
                "status": st,
                "match_type": match_map.get(rep.id, "LINKED"),
            })

    # --- Returns, settlements, warranty claims ---
    settlements = db.scalars(
        select(CreditSettlement)
        .where(CreditSettlement.branch_id == user.branch_id, CreditSettlement.customer_id == customer.id)
        .order_by(CreditSettlement.settlement_datetime.desc())
        .limit(100)
    ).all()
    returns = db.execute(
        select(Return, Sale)
        .join(Sale, Sale.id == Return.original_sale_id)
        .where(Return.branch_id == user.branch_id, Sale.customer_id == customer.id)
        .order_by(Return.return_datetime.desc())
        .limit(100)
    ).all()
    claims = db.execute(
        select(WarrantyClaim, ProductWarranty, Sale, SaleLine)
        .join(ProductWarranty, ProductWarranty.id == WarrantyClaim.product_warranty_id)
        .join(SaleLine, SaleLine.id == ProductWarranty.sale_line_id)
        .join(Sale, Sale.id == SaleLine.sale_id)
        .where(WarrantyClaim.branch_id == user.branch_id, Sale.customer_id == customer.id)
        .order_by(WarrantyClaim.created_at.desc())
        .limit(100)
    ).all()

    last_visit_candidates = []
    if sales_out:
        last_visit_candidates.append(sales_out[0]["date"])
    if repairs_out:
        last_visit_candidates.append(repairs_out[0]["date"])
    last_visit = max((d for d in last_visit_candidates if d is not None), default=None)

    return {
        "customer": _customer_dict(customer),
        "totals": {
            "total_spent": total_spent,
            "total_paid": _money(total_sale_paid + total_settled),
            "outstanding_credit": outstanding_credit,
            "open_repairs_count": open_repairs_count,
            "repairs_count": len(repairs_out),
            "sales_count": sales_count,
            "last_visit": last_visit,
        },
        "sales": sales_out,
        "sales_total": sales_count,
        "sales_has_more": safe_sales_offset + len(sales_out) < sales_count,
        "purchased_items": purchased_items,
        "purchased_items_total": items_total,
        "purchased_items_has_more": safe_items_offset + len(purchased_items) < items_total,
        "repairs": repairs_out,
        "product_warranties": product_warranties,
        "repair_warranties": repair_warranties,
        "settlements": [
            {"settlement_id": str(x.id), "date": x.settlement_datetime, "amount": x.amount, "method": x.payment_method, "remaining": x.remaining_outstanding}
            for x in settlements
        ],
        "returns": [
            {"return_id": str(ret.id), "return_no": ret.return_no, "date": ret.return_datetime, "refund_total": ret.refund_total, "return_charge": ret.return_charge, "status": ret.status, "invoice_no": sale.invoice_no}
            for ret, sale in returns
        ],
        "warranty_claims": [
            {"claim_id": str(c.id), "claim_no": c.claim_no, "date": c.created_at, "decision": c.admin_decision,
             "outcome": c.replacement_outcome, "item_id": str(c.item_id), "warranty_no": w.warranty_no,
             "invoice_no": sale.invoice_no}
            for c, w, sale, _line in claims
        ],
    }
