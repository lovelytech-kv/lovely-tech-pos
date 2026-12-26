import uuid
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.api.deps import current_user, db_session, require_permission
from app.core.time import local_date, local_day_bounds, today_local
from app.models.inventory import SerializedUnit
from app.models.master import Item, User
from app.models.sales import Customer, Payment, Return, ReturnLine, Sale, SaleLine
from app.models.security import ApprovalRequest, AuditLog
from app.models.warranty import ProductWarranty
from app.schemas.api import SaleIn, SaleLineOut, SaleListOut, SaleOut
from app.services.sales import (
    PaymentInput,
    SaleIdempotencyConflictError,
    SaleLineInput,
    SaleRequest,
    SaleService,
    SaleValidationError,
    build_items_summary,
    calculate_payment_breakdown,
    calculate_return_status,
    calculate_tendered_amount,
    order_payment_methods,
)
from app.services.approvals import ApprovalService
from fastapi.encoders import jsonable_encoder

router = APIRouter(prefix="/sales", tags=["sales"])

_PAYMENT_LABELS = {"CASH": "Cash", "CARD": "Card", "ONLINE": "Online"}


def _payment_method_summary(methods) -> str:
    """Human-readable payment mix for receipts ("Cash + Card", "Credit")."""
    unique = set(methods)
    if not unique:
        return "Credit"
    ordered = [m for m in ("CASH", "CARD", "ONLINE") if m in unique]
    others = sorted(m for m in unique if m not in ordered)
    return " + ".join(_PAYMENT_LABELS.get(m, m.title()) for m in ordered + others)


def _warranty_map(db: Session, sale_line_ids: list[uuid.UUID]) -> dict[uuid.UUID, ProductWarranty]:
    """Latest product warranty per sale line (normally exactly one)."""
    if not sale_line_ids:
        return {}
    rows = db.scalars(
        select(ProductWarranty)
        .where(ProductWarranty.sale_line_id.in_(sale_line_ids))
        .order_by(ProductWarranty.created_at.desc())
    ).all()
    result: dict[uuid.UUID, ProductWarranty] = {}
    for row in rows:
        if row.sale_line_id is not None and row.sale_line_id not in result:
            result[row.sale_line_id] = row
    return result


def _warranty_fields(warranty: ProductWarranty | None) -> dict:
    """Warranty columns embedded in each SaleLineOut for receipt reprints."""
    if warranty is None:
        return {
            "warranty_no": None,
            "warranty_type": None,
            "warranty_duration_value": None,
            "warranty_days": None,
            "warranty_expiry_date": None,
            "warranty_custom_rule": None,
            "warranty_status": None,
        }
    from app.services.warranty_calculator import warranty_status as calc_warranty_status, CHECKING_ONLY_DAYS
    from app.core.time import today_local
    eff_expiry = warranty.expiry_date
    wt_upper = (warranty.warranty_type or "").strip().upper()
    if eff_expiry is None and wt_upper in {"CHECKING ONLY", "CHECKING"} and warranty.start_date:
        eff_expiry = warranty.start_date + timedelta(days=CHECKING_ONLY_DAYS)
    duration_days: int | None = None
    if warranty.warranty_type == "DAYS" and warranty.duration_value is not None:
        duration_days = warranty.duration_value
    elif wt_upper in {"CHECKING ONLY", "CHECKING"}:
        duration_days = CHECKING_ONLY_DAYS
    elif warranty.start_date and eff_expiry:
        duration_days = (eff_expiry - warranty.start_date).days
    stored = (warranty.status or "").upper()
    if stored in {"VOID", "VOIDED", "CANCELLED", "CANCELED", "INACTIVE", "CLAIMED"}:
        display_status = stored
    else:
        display_status = calc_warranty_status(
            warranty.start_date, eff_expiry, today_local(), warranty_type=warranty.warranty_type
        )
    return {
        "warranty_no": warranty.warranty_no,
        "warranty_type": warranty.warranty_type,
        "warranty_duration_value": warranty.duration_value,
        "warranty_days": duration_days,
        "warranty_expiry_date": eff_expiry,
        "warranty_custom_rule": warranty.custom_rule,
        "warranty_status": display_status,
    }


@router.get("", response_model=SaleListOut)
def list_sales(
    date_from: date | None = None,
    date_to: date | None = None,
    q: str | None = None,
    cashier_id: uuid.UUID | None = None,
    customer_id: uuid.UUID | None = None,
    payment_method: str | None = None,
    status: str | None = None,
    limit: int = 50,
    offset: int = 0,
    user: User = Depends(require_permission("SALE_CREATE")),
    db: Session = Depends(db_session),
):
    """
    List sales (paginated, filterable).

    Admin sees all sales in the branch. Cashier sees only their own sales.
    Default date range is today if neither date_from nor date_to is provided.
    """
    # Clamp pagination
    limit = max(1, min(int(limit), 200))
    offset = max(0, int(offset))

    # Default date range to the shop's local today if neither is set.
    if date_from is None and date_to is None:
        business_today = today_local()
        date_from = business_today
        date_to = business_today

    stmt = select(Sale).where(Sale.branch_id == user.branch_id)

    if date_from is not None:
        stmt = stmt.where(
            Sale.sale_datetime >= local_day_bounds(date_from)[0]
        )
    if date_to is not None:
        stmt = stmt.where(
            Sale.sale_datetime < local_day_bounds(date_to)[1]
        )

    if status:
        stmt = stmt.where(Sale.status == status.strip().upper())

    is_admin = user.role.code.upper() == "ADMIN"
    if not is_admin:
        # Cashier restricted to own sales
        stmt = stmt.where(Sale.cashier_id == user.id)
    elif cashier_id is not None:
        stmt = stmt.where(Sale.cashier_id == cashier_id)

    if customer_id is not None:
        stmt = stmt.where(Sale.customer_id == customer_id)

    if payment_method:
        stmt = stmt.where(
            Sale.id.in_(
                select(Payment.sale_id).where(
                    Payment.payment_method == payment_method.strip().upper()
                )
            )
        )

    if q and q.strip():
        like = f"%{q.strip()}%"
        stmt = stmt.where(
            or_(
                Sale.invoice_no.ilike(like),
                Sale.id.in_(
                    select(SaleLine.sale_id)
                    .join(Item, Item.id == SaleLine.item_id)
                    .where(
                        or_(
                            Item.item_code.ilike(like),
                            Item.description.ilike(like),
                        )
                    )
                ),
                Sale.customer_id.in_(
                    select(Customer.id).where(
                        or_(
                            Customer.name.ilike(like),
                            Customer.contact_no.ilike(like),
                        )
                    )
                ),
            )
        )

    # Total count for pagination
    total = db.scalar(select(func.count()).select_from(stmt.subquery())) or 0

    rows = (
        db.execute(stmt.order_by(Sale.sale_datetime.desc()).limit(limit).offset(offset))
        .scalars()
        .all()
    )

    if not rows:
        return {"items": [], "total": int(total), "has_more": False}

    sale_ids = [r.id for r in rows]

    # Cashier display names
    cashier_ids = {r.cashier_id for r in rows}
    cashiers = db.scalars(select(User).where(User.id.in_(cashier_ids))).all()
    cashier_map = {u.id: u for u in cashiers}

    # Customer info
    customer_ids = {r.customer_id for r in rows if r.customer_id}
    if customer_ids:
        customers = db.scalars(select(Customer).where(Customer.id.in_(customer_ids))).all()
        customer_map = {c.id: c for c in customers}
    else:
        customer_map = {}

    # Items per sale in one batch: sale line descriptions (for the summary) plus
    # line quantities (for the return-status calculation). item_count is the
    # number of DISTINCT sale_lines, not the summed quantity.
    line_rows = db.execute(
        select(SaleLine.sale_id, SaleLine.id, SaleLine.quantity, Item.description)
        .join(Item, Item.id == SaleLine.item_id)
        .where(SaleLine.sale_id.in_(sale_ids))
        .order_by(SaleLine.sale_id, SaleLine.created_at, SaleLine.id)
    ).all()
    sale_lines_map: dict[uuid.UUID, list[tuple[uuid.UUID, str, Decimal]]] = {}
    for sid, line_id, quantity, description in line_rows:
        sale_lines_map.setdefault(sid, []).append((line_id, description, quantity))

    # Returned quantity per original sale line (completed returns only), one batch.
    returned_rows = db.execute(
        select(ReturnLine.original_sale_line_id, func.sum(ReturnLine.quantity))
        .join(Return, Return.id == ReturnLine.return_id)
        .where(
            Return.original_sale_id.in_(sale_ids),
            Return.status == "COMPLETED",
        )
        .group_by(ReturnLine.original_sale_line_id)
    ).all()
    returned_quantity_map = {line_id: qty or Decimal("0") for line_id, qty in returned_rows}

    # Payment methods per sale (unique, canonical order CASH -> CARD -> ONLINE -> others).
    pay_rows = db.execute(
        select(Payment.sale_id, Payment.payment_method)
        .where(Payment.sale_id.in_(sale_ids))
        .distinct()
    ).all()
    payment_methods_map: dict = {}
    for sid, method in pay_rows:
        payment_methods_map.setdefault(sid, set()).add(method)

    items = []
    for s in rows:
        methods = payment_methods_map.get(s.id, set())
        payment_summary = _payment_method_summary(methods)
        payment_methods = order_payment_methods(methods)

        sale_lines = sale_lines_map.get(s.id, [])
        line_quantities = {
            line_id: quantity for line_id, _description, quantity in sale_lines
        }
        items_summary = build_items_summary(
            description for _line_id, description, _quantity in sale_lines
        )
        item_count = len(sale_lines)
        return_status = "NONE" if s.status == "VOIDED" else calculate_return_status(
            line_quantities, returned_quantity_map
        )

        customer = customer_map.get(s.customer_id) if s.customer_id else None
        cashier = cashier_map.get(s.cashier_id)

        items.append(
            {
                "sale_id": str(s.id),
                "invoice_no": s.invoice_no,
                "sale_datetime": s.sale_datetime,
                "customer_name": customer.name if customer else None,
                "customer_contact": customer.contact_no if customer else None,
                "item_count": item_count,
                "items_summary": items_summary,
                "grand_total": str(s.grand_total),
                "payment_summary": payment_summary,
                "payment_methods": payment_methods,
                "cashier_name": cashier.display_name if cashier else "—",
                "cashier_id": str(s.cashier_id),
                "status": s.status,
                "is_voided": s.status == "VOIDED",
                "return_status": return_status,
                "void_reason": s.void_reason if s.status == "VOIDED" else None,
            }
        )

    return {
        "items": items,
        "total": int(total),
        "has_more": (offset + len(items)) < total,
    }


def _approval_amount(value) -> Decimal:
    try:
        return Decimal(str(value)).quantize(Decimal("0.01"))
    except Exception:
        return Decimal("0")


def _approval_matches_sale(approval: ApprovalRequest, payload: SaleIn, user: User) -> bool:
    """H8 — approval must belong to this cashier and match the approved sale snapshot."""
    data = approval.payload_json or {}
    if str(approval.requester_user_id) != str(user.id):
        return False
    if str(data.get("cashier_id") or "") != str(user.id):
        return False

    snapshot = data.get("sale") or {}
    snapshot_customer = snapshot.get("customer_id")
    payload_customer = payload.customer_id
    if (str(snapshot_customer) if snapshot_customer else None) != (
        str(payload_customer) if payload_customer else None
    ):
        return False

    def line_key(line: dict) -> tuple:
        return (
            str(line.get("item_id") or ""),
            _approval_amount(line.get("quantity")),
            _approval_amount(line.get("unit_price")),
            _approval_amount(line.get("discount")),
        )

    approved_lines = [line_key(x) for x in (snapshot.get("lines") or [])]
    sale_lines = [line_key(x.model_dump()) for x in payload.lines]
    if sorted(approved_lines) != sorted(sale_lines):
        return False

    approved_discount = sum(
        (_approval_amount(x.get("discount")) for x in (snapshot.get("lines") or [])),
        Decimal("0"),
    )
    sale_discount = sum((_approval_amount(x.discount) for x in payload.lines), Decimal("0"))
    return _approval_amount(approved_discount) == _approval_amount(sale_discount)


@router.post("", response_model=SaleOut)
def create_sale(payload: SaleIn, user: User = Depends(require_permission("SALE_CREATE")), db: Session = Depends(db_session)):
    if payload.credit_sale and user.role.code.upper() != "ADMIN":
        raise HTTPException(403, "Credit sale is Admin-only")
    customer = None
    if payload.customer_id is not None:
        customer = db.scalar(select(Customer).where(Customer.id == payload.customer_id, Customer.is_active.is_(True)))
        if customer is None:
            raise HTTPException(404, "Customer not found")
    sale_datetime = payload.sale_datetime
    if sale_datetime is not None:
        now = datetime.now(timezone.utc)
        if sale_datetime > now:
            raise HTTPException(400, "Sale date/time cannot be in the future")
        if local_date(sale_datetime) != today_local() and user.role.code.upper() != "ADMIN":
            raise HTTPException(403, "Backdated or missed sale entry is Admin-only")
    approval: ApprovalRequest | None = None
    approval_ok = False
    if payload.admin_discount_approval_id:
        approval = db.scalar(
            select(ApprovalRequest)
            .where(
                ApprovalRequest.id == payload.admin_discount_approval_id,
                ApprovalRequest.branch_id == user.branch_id,
                ApprovalRequest.action_type == "DISCOUNT_OVERRIDE",
            )
            .with_for_update()
        )
        if (
            approval is None
            or approval.status != "APPROVED"
            or not _approval_matches_sale(approval, payload, user)
        ):
            raise HTTPException(422, "Approval is not valid for this sale")
        approval_ok = True
    req = SaleRequest(branch_id=user.branch_id, cashier_id=user.id, lines=tuple(SaleLineInput(**x.model_dump()) for x in payload.lines), payments=tuple(PaymentInput(**x.model_dump()) for x in payload.payments), document_type=payload.document_type, manual_invoice_ref=payload.manual_invoice_ref, customer_id=payload.customer_id, sale_datetime=sale_datetime, idempotency_key=payload.idempotency_key, credit_sale=payload.credit_sale, cash_received=payload.cash_received, discount_limit_percent=user.discount_limit_percent if user.role.code.upper() != "ADMIN" else None, admin_discount_approved=approval_ok or user.role.code.upper() == "ADMIN")
    try:
        result = SaleService(db).complete(req, version=payload.version)
        if approval is not None and not ApprovalService(db).consume_for_sale(
            approval.id, branch_id=user.branch_id, sale_id=result.sale_id
        ):
            raise HTTPException(422, "Approval is not valid for this sale")
        db.commit()
    except SaleIdempotencyConflictError as exc:
        db.rollback(); raise HTTPException(409, str(exc))
    except SaleValidationError as exc:
        db.rollback(); raise HTTPException(400, str(exc))
    except Exception:
        db.rollback(); raise
    cash_due = sum((p.amount for p in req.payments if p.method.upper() == "CASH"), Decimal("0"))
    change = Decimal("0")
    if req.cash_received is not None and req.cash_received >= cash_due:
        change = (req.cash_received - cash_due).quantize(Decimal("0.01"))
    line_rows = db.execute(
        select(SaleLine, Item)
        .join(Item, Item.id == SaleLine.item_id)
        .where(SaleLine.sale_id == result.sale_id)
        .order_by(SaleLine.created_at, SaleLine.id)
    ).all()
    warranties = _warranty_map(db, [line.id for line, _item in line_rows])
    lines = [
        SaleLineOut(
            sale_line_id=line.id,
            item_id=line.item_id,
            item_code=item.item_code,
            description=item.description,
            quantity=line.quantity,
            unit_price=line.unit_price,
            discount=line.discount,
            final_total=line.final_total,
            serialized_unit_id=line.serialized_unit_id,
            **_warranty_fields(warranties.get(line.id)),
        )
        for line, item in line_rows
    ]
    payment_rows = db.execute(
        select(Payment.payment_method, Payment.amount).where(Payment.sale_id == result.sale_id)
    ).all()
    payment_methods = [method for method, _amount in payment_rows]
    amount_paid = sum((amount for _method, amount in payment_rows), Decimal("0"))
    cash_portion = sum(
        (amount for method, amount in payment_rows if method.upper() == "CASH"), Decimal("0")
    )
    tendered_amount = calculate_tendered_amount(amount_paid, cash_portion, change, payment_methods)
    cash_amount, card_amount, online_amount, balance_amount = calculate_payment_breakdown(
        payment_rows, result.grand_total, cash_amount=req.cash_received
    )
    return SaleOut(
        sale_id=result.sale_id,
        invoice_no=result.invoice_no,
        grand_total=result.grand_total,
        amount_paid=amount_paid,
        tendered_amount=tendered_amount,
        change_amount=change,
        cash_amount=cash_amount,
        card_amount=card_amount,
        online_amount=online_amount,
        balance_amount=balance_amount,
        total_cost=result.total_cost if user.role.code.upper() == "ADMIN" else None,
        negative_stock=result.negative_stock,
        warranty_ids=list(result.warranty_ids),
        replayed=result.replayed,
        version=result.version,
        customer_name=customer.name if customer else None,
        customer_contact=customer.contact_no if customer else None,
        customer_notes=customer.notes if customer else None,
        cashier_name=user.display_name,
        payment_method_summary=_payment_method_summary(payment_methods),
        lines=lines,
    )


@router.post("/discount-approval")
def request_discount_approval(payload: SaleIn, user: User = Depends(require_permission("APPROVAL_REQUEST")), db: Session = Depends(db_session)):
    if user.role.code.upper() == "ADMIN":
        raise HTTPException(400, "Admin does not need a discount approval")
    subtotal = sum((Decimal(x.unit_price or 0) * x.quantity for x in payload.lines), Decimal("0"))
    discount = sum((x.discount for x in payload.lines), Decimal("0"))
    pct = (discount / subtotal * Decimal("100")) if subtotal else Decimal("0")
    if pct <= Decimal(user.discount_limit_percent):
        raise HTTPException(400, "Sale is within the configured discount limit; normal sale endpoint should be used")
    encoded = jsonable_encoder(payload.model_dump())
    req = ApprovalService(db).request(branch_id=user.branch_id, requester_user_id=user.id, action_type="DISCOUNT_OVERRIDE", payload={"sale": encoded, "cashier_id": str(user.id), "discount_percent": str(pct)})
    db.commit()
    return {"approval_id": str(req.id), "status": req.status, "approval_action_id": req.approval_action_id, "discount_percent": pct}


@router.get("/exchange-search")
def exchange_search(
    q: str = "",
    limit: int = 20,
    user: User = Depends(require_permission("RETURN_CREATE")),
    db: Session = Depends(db_session),
):
    """Completed-sale lookup for the exchange workflow.

    Cashiers only see their own sales (matching ``GET /sales/{sale_id}``);
    Admin can search branch-wide.  It matches invoice number, sale id,
    customer name/phone and item text.
    """
    term = q.strip()
    if not term:
        return []
    limit = max(1, min(int(limit), 50))
    like = f"%{term}%"
    matches = [
        Sale.invoice_no.ilike(like),
        Sale.customer_id.in_(
            select(Customer.id).where(
                or_(Customer.name.ilike(like), Customer.contact_no.ilike(like))
            )
        ),
        Sale.id.in_(
            select(SaleLine.sale_id)
            .join(Item, Item.id == SaleLine.item_id)
            .where(or_(Item.item_code.ilike(like), Item.description.ilike(like)))
        ),
    ]
    try:
        matches.append(Sale.id == uuid.UUID(term))
    except ValueError:
        pass
    stmt = select(Sale).where(
        Sale.branch_id == user.branch_id,
        Sale.status == "COMPLETED",
        or_(*matches),
    )
    if user.role.code.upper() != "ADMIN":
        stmt = stmt.where(Sale.cashier_id == user.id)
    rows = db.scalars(stmt.order_by(Sale.sale_datetime.desc()).limit(limit)).all()
    customer_ids = {row.customer_id for row in rows if row.customer_id}
    customer_map = {}
    if customer_ids:
        customer_map = {c.id: c for c in db.scalars(select(Customer).where(Customer.id.in_(customer_ids))).all()}
    return [
        {
            "sale_id": str(row.id),
            "invoice_no": row.invoice_no,
            "sale_datetime": row.sale_datetime,
            "grand_total": row.grand_total,
            "customer_name": customer_map[row.customer_id].name if row.customer_id in customer_map else None,
            "customer_contact": customer_map[row.customer_id].contact_no if row.customer_id in customer_map else None,
        }
        for row in rows
    ]


@router.get("/{sale_id}")
def get_sale_detail(sale_id: str, user: User = Depends(current_user), db: Session = Depends(db_session)):
    key = sale_id.strip()
    sale = None
    if key:
        try:
            sale = db.scalar(select(Sale).where(Sale.id == uuid.UUID(key), Sale.branch_id == user.branch_id))
        except ValueError:
            sale = None
    if sale is None and key:
        sale = db.scalar(select(Sale).where(Sale.invoice_no == key.upper(), Sale.branch_id == user.branch_id))
    if sale is None and key.isdigit():
        # E11 — allow the numeric part of the invoice (e.g. 15 or 000015) when it is unambiguous.
        padded = key.zfill(6)
        candidates = db.scalars(select(Sale).where(
            Sale.branch_id == user.branch_id,
            Sale.invoice_no.ilike(f"%-{padded}"),
        ).order_by(Sale.sale_datetime.desc())).all()
        if len(candidates) > 1:
            matches = ", ".join(c.invoice_no for c in candidates[:5])
            raise HTTPException(409, f"Multiple sales match '{key}' ({matches}). Enter the full invoice number.")
        sale = candidates[0] if candidates else None
    if sale is None:
        raise HTTPException(404, f"No sale matches '{key}' in this branch. Use the full invoice number (e.g. INV-000123) or the sale ID.")
    if user.role.code.upper() != "ADMIN" and sale.cashier_id != user.id:
        raise HTTPException(403, "You can only view sales you created")
    if sale.status != "COMPLETED":
        raise HTTPException(409, f"Sale {sale.invoice_no} is {sale.status}; only completed sales can be returned.")
    lines = db.execute(select(SaleLine, Item).join(Item, Item.id == SaleLine.item_id).where(SaleLine.sale_id == sale.id).order_by(SaleLine.created_at, SaleLine.id)).all()
    customer = db.get(Customer, sale.customer_id) if sale.customer_id else None
    cashier = db.get(User, sale.cashier_id)
    payment_rows = db.execute(
        select(Payment.payment_method, Payment.amount).where(Payment.sale_id == sale.id)
    ).all()
    payment_methods = [method for method, _amount in payment_rows]
    amount_paid = sum((amount for _method, amount in payment_rows), Decimal("0"))
    cash_portion = sum(
        (amount for method, amount in payment_rows if method.upper() == "CASH"), Decimal("0")
    )
    # cash_received is not persisted on sale/payment rows; new sales record it
    # in the SALE_COMPLETED audit so reprints can show the true tender.
    completed_audit = db.scalar(
        select(AuditLog)
        .where(
            AuditLog.entity_type == "SALE",
            AuditLog.entity_id == sale.id,
            AuditLog.action_type == "SALE_COMPLETED",
        )
        .order_by(AuditLog.timestamp.desc())
        .limit(1)
    )
    cash_received: Decimal | None = None
    has_tender_key = bool(
        completed_audit
        and completed_audit.after_json
        and "cash_received" in completed_audit.after_json
    )
    if has_tender_key:
        raw_tender = completed_audit.after_json.get("cash_received")
        if raw_tender is not None:
            try:
                cash_received = Decimal(str(raw_tender))
            except (TypeError, ValueError):
                cash_received = None
    change = Decimal("0")
    if cash_received is not None and cash_received >= cash_portion:
        change = (cash_received - cash_portion).quantize(Decimal("0.01"))
    tendered_amount = calculate_tendered_amount(amount_paid, cash_portion, change, payment_methods)
    if has_tender_key:
        cash_amount, card_amount, online_amount, balance_amount = calculate_payment_breakdown(
            payment_rows, sale.grand_total, cash_amount=cash_received
        )
    else:
        # Sales created before tender tracking only have the applied total.
        cash_amount, card_amount, online_amount, balance_amount = calculate_payment_breakdown(
            payment_rows, sale.grand_total, legacy_total=amount_paid
        )
    unit_ids = [line.serialized_unit_id for line, _item in lines if line.serialized_unit_id is not None]
    unit_map: dict[uuid.UUID, str] = {}
    if unit_ids:
        unit_rows = db.execute(
            select(SerializedUnit.id, SerializedUnit.serial_number).where(SerializedUnit.id.in_(unit_ids))
        ).all()
        unit_map = {uid: serial for uid, serial in unit_rows}
    warranties = _warranty_map(db, [line.id for line, _item in lines])
    return {
        "sale_id": str(sale.id), "invoice_no": sale.invoice_no, "sale_datetime": sale.sale_datetime,
        "subtotal": sale.subtotal, "discount_total": sale.discount_total,
        "grand_total": sale.grand_total, "amount_paid": amount_paid,
        "tendered_amount": tendered_amount, "version": sale.version,
        "cash_amount": cash_amount, "card_amount": card_amount,
        "online_amount": online_amount, "balance_amount": balance_amount,
        "customer_name": customer.name if customer else None,
        "customer_contact": customer.contact_no if customer else None,
        "customer_notes": customer.notes if customer else None,
        "cashier_name": cashier.display_name if cashier else None,
        "payment_method_summary": _payment_method_summary(payment_methods),
        "lines": [{"sale_line_id": str(line.id), "item_id": str(line.item_id), "item_code": item.item_code,
                   "description": item.description, "item_description": item.description, "quantity": line.quantity, "unit_price": line.unit_price,
                   "discount": line.discount, "final_total": line.final_total,
                   "serialized_unit_id": str(line.serialized_unit_id) if line.serialized_unit_id else None,
                   "serial_number": unit_map.get(line.serialized_unit_id) if line.serialized_unit_id else None,
                   **_warranty_fields(warranties.get(line.id))}
                  for line, item in lines]
    }


@router.post("/{sale_id}/void")
def void_sale(sale_id: uuid.UUID, reason: str, version: int | None = None, admin_password: str | None = None,
              user: User = Depends(require_permission("ADMIN_PANEL")), db: Session = Depends(db_session)):
    from app.security.reauth import require_admin_reauth
    from app.services.sale_void import SaleVoidError, SaleVoidService
    require_admin_reauth(user=user, password=admin_password, db=db, action="sale void")
    sale = db.scalar(select(Sale).where(Sale.id == sale_id, Sale.branch_id == user.branch_id).with_for_update())
    if sale is None:
        raise HTTPException(404, "Sale not found")
    try:
        SaleVoidService(db).void(sale=sale, reason=reason, actor_user_id=user.id, version=version)
        db.commit()
    except SaleVoidError as exc:
        db.rollback()
        raise HTTPException(409 if "version" in str(exc) else 400, str(exc))
    return {"sale_id": str(sale.id), "invoice_no": sale.invoice_no, "status": sale.status, "version": sale.version}