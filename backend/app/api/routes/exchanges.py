from __future__ import annotations

import hashlib
import json
import uuid
from datetime import datetime, timezone
from decimal import Decimal, ROUND_HALF_UP

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import db_session, require_permission
from app.models.master import Item, User
from app.models.sales import Customer, Exchange, Return, Sale
from app.models.security import AuditLog, IdempotencyKey
from app.schemas.api import ExchangeProcessIn
from app.security.reauth import require_admin_reauth
from app.services.returns import (
    ExchangeRequest,
    ExchangeService,
    ReturnLineInput,
    ReturnRequest,
    ReturnService,
    ReturnValidationError,
)
from app.services.sales import (
    PaymentInput,
    SaleLineInput,
    SaleRequest,
    SaleService,
    SaleValidationError,
)

router = APIRouter(prefix="/exchanges", tags=["exchanges"])

CENT = Decimal("0.01")


def _money(value: Decimal) -> Decimal:
    return Decimal(value).quantize(CENT, rounding=ROUND_HALF_UP)


def _request_hash(payload: ExchangeProcessIn, *, honour_client_values: bool = True) -> str:
    data = payload.model_dump(mode="json", exclude={"admin_password"})
    if not honour_client_values:
        # Client timestamps and refund amounts are ignored for non-override
        # requests, so they must not change the idempotency fingerprint.
        data["exchange_datetime"] = None
        data["sale_datetime"] = None
        for line in data.get("return_lines", []):
            line["refund_amount"] = None
    raw = json.dumps(data, sort_keys=True, default=str)
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _as_utc(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def _sale_total(db: Session, lines) -> Decimal:
    """Preview the replacement-sale total exactly like SaleService.complete."""
    total = Decimal("0")
    for line in lines:
        item = db.get(Item, line.item_id)
        if item is None or not item.is_active:
            raise ReturnValidationError("Replacement item is not available")
        price = line.unit_price if line.unit_price is not None else item.master_sale_price
        if price is None:
            raise ReturnValidationError(f"Sale price is required for item {item.item_code}")
        price = _money(price)
        gross = _money(price * line.quantity)
        discount = _money(line.discount or Decimal("0"))
        if discount > gross:
            raise ReturnValidationError(f"Discount exceeds line total for item {item.item_code}")
        total += _money(gross - discount)
    return _money(total)


@router.post("/process")
def process_exchange(
    payload: ExchangeProcessIn,
    admin_password: str | None = None,
    user: User = Depends(require_permission("RETURN_CREATE")),
    db: Session = Depends(db_session),
):
    """Create the return, replacement sale and exchange link in one transaction."""
    is_admin = user.role.code.upper() == "ADMIN"
    admin_override = bool(payload.admin_override and is_admin)
    password = payload.admin_password or admin_password
    if payload.admin_override and any(line.refund_amount is not None for line in payload.return_lines):
        if not is_admin:
            raise HTTPException(403, "Admin only")
        if not (payload.reason or "").strip():
            raise HTTPException(400, "Admin override reason is required")
        require_admin_reauth(user=user, password=password, db=db, action="exchange refund override")
    server_now = datetime.now(timezone.utc)
    requested_exchange = _as_utc(payload.exchange_datetime)
    requested_sale = _as_utc(payload.sale_datetime)
    if requested_exchange is not None and requested_exchange > server_now:
        raise HTTPException(400, "Exchange date cannot be in the future")
    if requested_sale is not None and requested_sale > server_now:
        raise HTTPException(400, "Sale date cannot be in the future")
    if admin_override:
        if not (payload.reason or "").strip():
            raise HTTPException(400, "Admin override reason is required")
        effective_exchange = requested_exchange or server_now
        effective_sale = requested_sale or server_now
    else:
        # Server timestamps are authoritative for cashier exchanges.
        effective_exchange = server_now
        effective_sale = server_now

    request_hash = _request_hash(payload, honour_client_values=admin_override)
    if payload.idempotency_key:
        existing = db.scalar(
            select(IdempotencyKey).where(IdempotencyKey.key == payload.idempotency_key)
        )
        if existing is not None:
            if existing.user_id != user.id:
                raise HTTPException(409, "Idempotency key belongs to another user")
            if existing.request_hash != request_hash:
                raise HTTPException(409, "Idempotency key was already used for a different exchange")
            return existing.response_json

    original = db.scalar(
        select(Sale).where(
            Sale.id == payload.original_sale_id,
            Sale.branch_id == user.branch_id,
        )
    )
    if original is None:
        raise HTTPException(404, "Original sale not found")
    if original.status != "COMPLETED":
        raise HTTPException(400, "Only completed sales can be exchanged")

    customer_id = payload.customer_id or original.customer_id
    if payload.customer_id is not None:
        customer = db.scalar(
            select(Customer).where(
                Customer.id == payload.customer_id,
                Customer.is_active.is_(True),
            )
        )
        if customer is None:
            raise HTTPException(404, "Customer not found")

    key = payload.idempotency_key or f"exchange-{uuid.uuid4()}"
    now = effective_exchange
    sale_datetime = effective_sale

    try:
        returned = ReturnService(db).complete(
            ReturnRequest(
                branch_id=user.branch_id,
                cashier_id=user.id,
                original_sale_id=original.id,
                lines=tuple(
                    ReturnLineInput(
                        sale_line_id=line.sale_line_id,
                        quantity=line.quantity,
                        condition=line.condition,
                        refund_amount=line.refund_amount,
                        serialized_unit_id=line.serialized_unit_id,
                    )
                    for line in payload.return_lines
                ),
                return_charge=payload.return_charge,
                reason=payload.reason,
                return_datetime=now,
                admin_override=admin_override,
                idempotency_key=f"{key}:return",
            )
        )

        new_total = _sale_total(db, payload.new_lines)
        if new_total <= Decimal("0"):
            raise ReturnValidationError("Replacement sale must have a positive total")

        if payload.payments:
            sale_payments = tuple(
                PaymentInput(method=p.method, amount=p.amount, reference=p.reference)
                for p in payload.payments
            )
        else:
            sale_payments = (PaymentInput(method=payload.payment_method, amount=new_total),)

        replacement = SaleService(db).complete(
            SaleRequest(
                branch_id=user.branch_id,
                cashier_id=user.id,
                lines=tuple(
                    SaleLineInput(
                        item_id=line.item_id,
                        quantity=line.quantity,
                        unit_price=line.unit_price,
                        discount=line.discount,
                        serialized_unit_id=line.serialized_unit_id,
                        warranty_type=line.warranty_type,
                        warranty_duration_value=line.warranty_duration_value,
                        warranty_custom_rule=line.warranty_custom_rule,
                    )
                    for line in payload.new_lines
                ),
                payments=sale_payments,
                document_type=payload.document_type,
                manual_invoice_ref=payload.manual_invoice_ref,
                customer_id=customer_id,
                sale_datetime=sale_datetime,
                idempotency_key=f"{key}:sale",
                discount_limit_percent=(
                    user.discount_limit_percent
                    if user.role.code.upper() != "ADMIN"
                    else None
                ),
            )
        )

        # Settle both sides of the exchange so the drawer ledger nets to the
        # real difference: full replacement-sale payment in, full return refund
        # out.  The customer only hands over/receives the net difference.
        if returned.refund_total > Decimal("0"):
            ReturnService(db).record_refund_payment(
                return_id=returned.return_id,
                branch_id=user.branch_id,
                actor_user_id=user.id,
                payment_method=payload.payment_method,
                amount=returned.refund_total,
                payment_datetime=now,
                reference="Exchange settlement",
            )

        exchange = ExchangeService(db).complete(
            ExchangeRequest(
                branch_id=user.branch_id,
                cashier_id=user.id,
                return_id=returned.return_id,
                replacement_sale_id=replacement.sale_id,
                exchange_datetime=now,
                version=returned.version,
                admin_override=admin_override,
                reason=payload.reason,
            )
        )
        if admin_override:
            db.add(AuditLog(
                branch_id=user.branch_id,
                actor_user_id=user.id,
                action_type="EXCHANGE_ADMIN_OVERRIDE",
                entity_type="EXCHANGE",
                entity_id=exchange.exchange_id,
                timestamp=server_now,
                reason=payload.reason,
                before_json={"exchange_datetime": server_now.isoformat(), "sale_datetime": server_now.isoformat()},
                after_json={
                    "exchange_datetime": effective_exchange.isoformat(),
                    "sale_datetime": effective_sale.isoformat(),
                    "reason": payload.reason,
                },
                source_transaction_id=exchange.exchange_id,
            ))

        result = {
            "exchange_id": str(exchange.exchange_id),
            "exchange_no": exchange.exchange_no,
            "return_id": str(returned.return_id),
            "return_no": returned.return_no,
            "sale_id": str(replacement.sale_id),
            "invoice_no": replacement.invoice_no,
            "return_value": str(returned.refund_total),
            "new_sale_total": str(replacement.grand_total),
            "difference_amount": str(exchange.difference_amount),
            "customer_id": str(customer_id) if customer_id else None,
        }
        if payload.idempotency_key:
            db.add(
                IdempotencyKey(
                    key=payload.idempotency_key,
                    user_id=user.id,
                    request_hash=request_hash,
                    created_at=now,
                    response_json=result,
                    completed_at=now,
                )
            )
        db.commit()
        return result
    except (ReturnValidationError, SaleValidationError) as exc:
        db.rollback()
        raise HTTPException(400, str(exc))
    except HTTPException:
        db.rollback()
        raise
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Exchange was already processed")
    except Exception:
        db.rollback()
        raise


@router.get("")
def list_exchanges(
    limit: int = 20,
    user: User = Depends(require_permission("RETURN_CREATE")),
    db: Session = Depends(db_session),
):
    limit = max(1, min(int(limit), 100))
    rows = db.execute(
        select(Exchange, Return, Sale, Customer)
        .join(Return, Return.id == Exchange.return_id)
        .join(Sale, Sale.id == Exchange.replacement_sale_id)
        .outerjoin(Customer, Customer.id == Sale.customer_id)
        .where(Exchange.branch_id == user.branch_id)
        .order_by(Exchange.created_at.desc())
        .limit(limit)
    ).all()
    return [
        {
            "exchange_id": str(exchange.id),
            "exchange_no": exchange.exchange_no,
            "date": exchange.created_at,
            "return_id": str(ret.id),
            "return_no": ret.return_no,
            "invoice_no": sale.invoice_no,
            "return_value": ret.refund_total,
            "new_sale_total": sale.grand_total,
            "difference_amount": exchange.difference_amount,
            "status": exchange.status,
            "customer_name": customer.name if customer else None,
            "customer_contact": customer.contact_no if customer else None,
        }
        for exchange, ret, sale, customer in rows
    ]
