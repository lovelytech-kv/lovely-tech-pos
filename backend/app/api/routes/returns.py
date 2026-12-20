from datetime import date
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session
from app.api.deps import db_session, require_permission
from app.core.time import local_day_bounds
from app.models.master import Item, User
from app.models.sales import Customer, Exchange, Return, ReturnLine, ReturnPayment, Sale
from app.schemas.api import ReturnIn, ExchangeIn, ReturnPaymentIn
from app.security.reauth import require_admin_reauth
from app.services.returns import ReturnService, ReturnRequest, ReturnLineInput, ExchangeService, ExchangeRequest, ReturnValidationError
from app.services.sales import build_items_summary, order_payment_methods

router = APIRouter(prefix="/returns", tags=["returns"])


def _refund_status(refund_total: Decimal, paid_total: Decimal) -> str:
    if refund_total <= Decimal("0"):
        return "PAID"
    if paid_total >= refund_total:
        return "PAID"
    if paid_total > Decimal("0"):
        return "PARTIAL"
    return "UNPAID"


@router.get("")
def list_returns(
    q: str | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
    status: str | None = None,
    entry_type: str | None = None,
    refund_status: str | None = None,
    limit: int = 25,
    offset: int = 0,
    user: User = Depends(require_permission("RETURN_CREATE")),
    db: Session = Depends(db_session),
):
    """List returns for the current branch (paginated, searchable, filterable).

    Read-only view sharing the existing ``RETURN_CREATE`` permission. No
    mutation or business-rule behavior is changed.
    """
    limit = max(1, min(int(limit), 100))
    offset = max(0, int(offset))

    stmt = (
        select(Return)
        .join(Sale, Sale.id == Return.original_sale_id)
        .outerjoin(Customer, Customer.id == Sale.customer_id)
        .where(Return.branch_id == user.branch_id)
    )

    if date_from is not None:
        stmt = stmt.where(Return.return_datetime >= local_day_bounds(date_from)[0])
    if date_to is not None:
        stmt = stmt.where(Return.return_datetime < local_day_bounds(date_to)[1])
    if status and status.strip():
        stmt = stmt.where(Return.status == status.strip().upper())

    normalized_type = (entry_type or "").strip().upper()
    if normalized_type == "EXCHANGE":
        stmt = stmt.where(Return.id.in_(select(Exchange.return_id).where(Exchange.branch_id == user.branch_id)))
    elif normalized_type == "RETURN":
        stmt = stmt.where(~Return.id.in_(select(Exchange.return_id).where(Exchange.branch_id == user.branch_id)))

    if q and q.strip():
        like = f"%{q.strip()}%"
        stmt = stmt.where(
            or_(
                Return.return_no.ilike(like),
                Return.reason.ilike(like),
                Sale.invoice_no.ilike(like),
                Customer.name.ilike(like),
                Customer.contact_no.ilike(like),
                Return.id.in_(
                    select(ReturnLine.return_id)
                    .join(Item, Item.id == ReturnLine.item_id)
                    .where(or_(Item.item_code.ilike(like), Item.description.ilike(like)))
                ),
            )
        )

    paid_sub = (
        select(
            ReturnPayment.return_id.label("return_id"),
            func.coalesce(func.sum(ReturnPayment.amount), 0).label("paid_total"),
        )
        .group_by(ReturnPayment.return_id)
        .subquery()
    )
    normalized_refund = (refund_status or "").strip().upper()
    if normalized_refund in ("PAID", "PARTIAL", "UNPAID"):
        stmt = stmt.outerjoin(paid_sub, paid_sub.c.return_id == Return.id)
        paid_expr = func.coalesce(paid_sub.c.paid_total, 0)
        if normalized_refund == "PAID":
            stmt = stmt.where(or_(Return.refund_total <= 0, paid_expr >= Return.refund_total))
        elif normalized_refund == "PARTIAL":
            stmt = stmt.where(paid_expr > 0, paid_expr < Return.refund_total)
        else:
            stmt = stmt.where(Return.refund_total > 0, paid_expr <= 0)

    filtered_ids_sub = stmt.with_only_columns(Return.id.label("id")).subquery()
    total = int(db.scalar(select(func.count()).select_from(filtered_ids_sub)) or 0)

    # Summary metrics across the matching filtered set.
    total_refunded = db.scalar(
        select(func.coalesce(func.sum(Return.refund_total), 0)).where(
            Return.id.in_(select(filtered_ids_sub.c.id))
        )
    ) or Decimal("0")
    total_paid = db.scalar(
        select(func.coalesce(func.sum(ReturnPayment.amount), 0)).where(
            ReturnPayment.return_id.in_(select(filtered_ids_sub.c.id))
        )
    ) or Decimal("0")
    exchange_count = int(
        db.scalar(
            select(func.count(func.distinct(Exchange.return_id))).where(
                Exchange.branch_id == user.branch_id,
                Exchange.return_id.in_(select(filtered_ids_sub.c.id)),
            )
        )
        or 0
    )

    rows = db.scalars(
        stmt.order_by(Return.return_datetime.desc(), Return.created_at.desc())
        .limit(limit)
        .offset(offset)
    ).all()

    if not rows:
        return {
            "items": [],
            "total": total,
            "has_more": False,
            "summary": {
                "total_count": total,
                "return_count": max(0, total - exchange_count),
                "exchange_count": exchange_count,
                "total_refunded": str(Decimal(total_refunded).quantize(Decimal("0.01"))),
                "pending_refund": str(
                    max(Decimal("0"), Decimal(total_refunded) - Decimal(total_paid)).quantize(Decimal("0.01"))
                ),
            },
        }

    return_ids = [r.id for r in rows]
    sale_ids = {r.original_sale_id for r in rows}
    cashier_ids = {r.cashier_id for r in rows}

    sales = db.scalars(select(Sale).where(Sale.id.in_(sale_ids))).all()
    sale_map = {s.id: s for s in sales}

    customer_ids = {s.customer_id for s in sales if s.customer_id}
    customer_map = (
        {c.id: c for c in db.scalars(select(Customer).where(Customer.id.in_(customer_ids))).all()}
        if customer_ids
        else {}
    )

    cashier_map = {
        u.id: u for u in db.scalars(select(User).where(User.id.in_(cashier_ids))).all()
    }

    exchange_rows = db.execute(
        select(Exchange.return_id, Exchange.exchange_no).where(
            Exchange.branch_id == user.branch_id,
            Exchange.return_id.in_(return_ids),
        )
    ).all()
    exchange_map = {rid: eno for rid, eno in exchange_rows}

    line_rows = db.execute(
        select(ReturnLine.return_id, Item.description)
        .join(Item, Item.id == ReturnLine.item_id)
        .where(ReturnLine.return_id.in_(return_ids))
        .order_by(ReturnLine.return_id, ReturnLine.created_at, ReturnLine.id)
    ).all()
    lines_map: dict = {}
    for rid, desc in line_rows:
        lines_map.setdefault(rid, []).append(desc)

    pay_rows = db.execute(
        select(ReturnPayment.return_id, ReturnPayment.payment_method, ReturnPayment.amount).where(
            ReturnPayment.return_id.in_(return_ids)
        )
    ).all()
    paid_map: dict = {}
    methods_map: dict = {}
    for rid, method, amount in pay_rows:
        paid_map[rid] = paid_map.get(rid, Decimal("0")) + Decimal(amount or 0)
        methods_map.setdefault(rid, set()).add(method)

    items = []
    for r in rows:
        sale = sale_map.get(r.original_sale_id)
        customer = customer_map.get(sale.customer_id) if (sale and sale.customer_id) else None
        cashier = cashier_map.get(r.cashier_id)
        exchange_no = exchange_map.get(r.id)
        paid = Decimal(paid_map.get(r.id, Decimal("0")))
        refund_total = Decimal(r.refund_total or 0)
        remaining = max(Decimal("0"), refund_total - paid)
        descs = lines_map.get(r.id, [])
        items.append(
            {
                "return_id": str(r.id),
                "return_no": r.return_no,
                "entry_type": "EXCHANGE" if exchange_no else "RETURN",
                "exchange_no": exchange_no,
                "return_datetime": r.return_datetime,
                "original_sale_id": str(r.original_sale_id),
                "invoice_no": sale.invoice_no if sale else None,
                "customer_name": customer.name if customer else None,
                "customer_contact": customer.contact_no if customer else None,
                "cashier_name": cashier.display_name if cashier else None,
                "item_count": len(descs),
                "items_summary": build_items_summary(descs),
                "refund_total": str(refund_total.quantize(Decimal("0.01"))),
                "return_charge": str(Decimal(r.return_charge or 0).quantize(Decimal("0.01"))),
                "paid_total": str(paid.quantize(Decimal("0.01"))),
                "remaining_refund": str(remaining.quantize(Decimal("0.01"))),
                "refund_status": _refund_status(refund_total, paid),
                "refund_methods": order_payment_methods(methods_map.get(r.id, set())),
                "status": r.status,
                "reason": r.reason,
            }
        )

    return {
        "items": items,
        "total": total,
        "has_more": (offset + len(items)) < total,
        "summary": {
            "total_count": total,
            "return_count": max(0, total - exchange_count),
            "exchange_count": exchange_count,
            "total_refunded": str(Decimal(total_refunded).quantize(Decimal("0.01"))),
            "pending_refund": str(
                max(Decimal("0"), Decimal(total_refunded) - Decimal(total_paid)).quantize(Decimal("0.01"))
            ),
        },
    }

@router.post("")
def create_return(payload: ReturnIn, admin_password: str | None = None, user: User = Depends(require_permission("RETURN_CREATE")), db: Session = Depends(db_session)):
    is_admin = user.role.code.upper() == "ADMIN"
    admin_override = bool(payload.admin_override and is_admin)
    password = payload.admin_password or admin_password
    # A custom refund amount is an Admin override: non-admin attempts are
    # rejected, and an Admin must re-authenticate and give a reason.
    if payload.admin_override and any(line.refund_amount is not None for line in payload.lines):
        if not is_admin:
            raise HTTPException(403, "Admin only")
        if not (payload.reason or "").strip():
            raise HTTPException(400, "Admin override reason is required")
        require_admin_reauth(user=user, password=password, db=db, action="return refund override")
    try:
        result = ReturnService(db).complete(
            ReturnRequest(
                branch_id=user.branch_id, cashier_id=user.id, original_sale_id=payload.original_sale_id,
                lines=tuple(ReturnLineInput(**x.model_dump()) for x in payload.lines), return_charge=payload.return_charge,
                reason=payload.reason, return_datetime=payload.return_datetime,
                admin_override=admin_override,
                idempotency_key=payload.idempotency_key,
            ),
            version=payload.version,
        )
        ret = result
        db.commit()
        return {"return_id": str(ret.return_id), "return_no": ret.return_no, "refund_total": ret.refund_total, "return_charge": ret.return_charge, 'version': ret.version,}
    except ReturnValidationError as exc:
        db.rollback(); raise HTTPException(400, str(exc))

@router.post("/exchange")
def create_exchange(payload: ExchangeIn, admin_password: str | None = None, user: User = Depends(require_permission("RETURN_CREATE")), db: Session = Depends(db_session)):
    admin_override = bool(payload.admin_override and user.role.code.upper() == "ADMIN")
    try:
        result = ExchangeService(db).complete(ExchangeRequest(branch_id=user.branch_id, cashier_id=user.id, return_id=payload.return_id, replacement_sale_id=payload.replacement_sale_id, exchange_datetime=payload.exchange_datetime, version=payload.version, admin_override=admin_override, reason=payload.reason))
        db.commit()
        return {"exchange_id": str(result.exchange_id), "exchange_no": result.exchange_no, "difference_amount": result.difference_amount}
    except ReturnValidationError as exc:
        db.rollback(); raise HTTPException(400, str(exc))

@router.post("/{return_id}/refund-payment")
def refund_payment(return_id: str, payload: ReturnPaymentIn, user: User = Depends(require_permission("RETURN_CREATE")), db: Session = Depends(db_session)):
    try:
        row = ReturnService(db).record_refund_payment(return_id=return_id, branch_id=user.branch_id, actor_user_id=user.id, payment_method=payload.payment_method, amount=payload.amount, payment_datetime=payload.payment_datetime, reference=payload.reference, idempotency_key=payload.idempotency_key)
        db.commit()
        service = ReturnService(db)
        paid = service.refund_paid_total(row.return_id)
        return {"return_id": str(row.return_id), "payment_id": str(row.id), "paid_total": paid, "payment_method": row.payment_method, "amount": row.amount}
    except ReturnValidationError as exc:
        db.rollback(); raise HTTPException(400, str(exc))


@router.get('/{return_id}')
def get_return(return_id: str, user: User = Depends(require_permission('RETURN_CREATE')), db: Session = Depends(db_session)):
    ret = db.scalar(select(Return).where(Return.id == return_id, Return.branch_id == user.branch_id))
    if ret is None:
        raise HTTPException(404, 'Return not found')
    lines = db.execute(select(ReturnLine, Item).join(Item, Item.id == ReturnLine.item_id).where(ReturnLine.return_id == ret.id)).all()
    paid = db.scalar(select(func.coalesce(func.sum(ReturnPayment.amount), 0)).where(ReturnPayment.return_id == ret.id)) or 0
    sale = db.get(Sale, ret.original_sale_id)
    customer = db.get(Customer, sale.customer_id) if (sale and sale.customer_id) else None
    cashier = db.get(User, ret.cashier_id)
    exchange_no = db.scalar(
        select(Exchange.exchange_no).where(
            Exchange.branch_id == user.branch_id,
            Exchange.return_id == ret.id,
        )
    )
    return {
        'return_id': str(ret.id), 'return_no': ret.return_no, 'original_sale_id': str(ret.original_sale_id),
        'invoice_no': sale.invoice_no if sale else None,
        'customer_name': customer.name if customer else None,
        'customer_contact': customer.contact_no if customer else None,
        'cashier_name': cashier.display_name if cashier else None,
        'entry_type': 'EXCHANGE' if exchange_no else 'RETURN',
        'exchange_no': exchange_no,
        'return_datetime': ret.return_datetime, 'refund_total': ret.refund_total, 'return_charge': ret.return_charge,
        'status': ret.status, 'reason': ret.reason, 'version': ret.version, 'paid_total': paid,
        'remaining_refund': max(Decimal('0'), Decimal(ret.refund_total) - Decimal(paid)),
        'lines': [{'return_line_id': str(line.id), 'item_id': str(line.item_id), 'item_code': item.item_code,
                   'description': item.description, 'quantity': line.quantity, 'refund_amount': line.refund_amount,
                   'condition': line.condition} for line, item in lines]
    }

@router.get('/{return_id}/refund-payments')
def return_refund_payments(return_id: str, user: User = Depends(require_permission('RETURN_CREATE')), db: Session = Depends(db_session)):
    from sqlalchemy import select
    from app.models.sales import ReturnPayment, Return
    ret = db.scalar(select(Return).where(Return.id == return_id, Return.branch_id == user.branch_id))
    if ret is None:
        raise HTTPException(404, 'Return not found')
    rows = db.scalars(select(ReturnPayment).where(ReturnPayment.return_id == ret.id).order_by(ReturnPayment.payment_datetime)).all()
    return [{'payment_id': str(x.id), 'payment_method': x.payment_method, 'amount': x.amount, 'payment_datetime': x.payment_datetime, 'reference': x.reference} for x in rows]

