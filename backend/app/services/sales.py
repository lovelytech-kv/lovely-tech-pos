from __future__ import annotations

import hashlib
import json
import uuid
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import date, datetime, timezone
from decimal import Decimal, ROUND_HALF_UP

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.time import local_date
from app.fifo.engine import FifoEngine
from app.models.master import Branch, Item, WarrantyDefault
from app.models.sales import Payment, Sale, SaleLine
from app.models.security import AuditLog, DocumentEvent, IdempotencyKey
from app.models.warranty import ProductWarranty
from app.models.inventory import SerializedUnit
from app.services.numbering import NumberingService
from app.services.ledger import build_sale_movements, post_ledger_entries

CENT = Decimal("0.01")
QTY_PLACES = Decimal("0.001")
ZERO = Decimal("0")

ITEM_SUMMARY_MAX_LENGTH = 60
PAYMENT_METHOD_ORDER = ("CASH", "CARD", "ONLINE")


def truncate_item_description(
    description: str, max_length: int = ITEM_SUMMARY_MAX_LENGTH
) -> str:
    """Truncate an item description to ``max_length`` chars including the "..." ellipsis."""
    text = (description or "").strip()
    if len(text) <= max_length:
        return text
    if max_length <= 3:
        return text[:max_length]
    return text[: max_length - 3].rstrip() + "..."


def build_items_summary(descriptions: Iterable[str]) -> str:
    """List-row item summary.

    Single line: "<item description>".
    Multiple lines: "<first item description> +<N-1> more".
    The first description is capped at 60 characters (including ellipsis).
    """
    cleaned = [(description or "").strip() for description in descriptions]
    if not cleaned:
        return ""
    first = truncate_item_description(cleaned[0])
    if len(cleaned) == 1:
        return first
    return f"{first} +{len(cleaned) - 1} more"


def calculate_return_status(
    line_quantities: dict[uuid.UUID, Decimal],
    returned_quantities: dict[uuid.UUID, Decimal],
) -> str:
    """Return status enum: NONE (no returns), PARTIAL, or FULL (all quantities returned)."""
    if not line_quantities:
        return "NONE"
    returned_total = ZERO
    fully_returned = True
    for line_id, original_quantity in line_quantities.items():
        original = Decimal(original_quantity or ZERO)
        returned = Decimal(returned_quantities.get(line_id, ZERO) or ZERO)
        if returned > ZERO:
            returned_total += returned
        if original > ZERO and returned < original:
            fully_returned = False
    if returned_total <= ZERO:
        return "NONE"
    return "FULL" if fully_returned else "PARTIAL"


def order_payment_methods(methods: Iterable[str]) -> list[str]:
    """Unique methods in canonical order (CASH, CARD, ONLINE, then others alphabetically)."""
    unique = {str(method).strip().upper() for method in methods if str(method).strip()}
    ordered = [method for method in PAYMENT_METHOD_ORDER if method in unique]
    others = sorted(method for method in unique if method not in PAYMENT_METHOD_ORDER)
    return ordered + others


def calculate_tendered_amount(
    amount_paid: Decimal,
    cash_portion: Decimal,
    change: Decimal,
    payment_methods: tuple[str, ...] | list[str],
) -> Decimal:
    """Amount the customer actually handed over.

    Cash-only (or non-cash-only) sales: applied payments plus cash change.
    Split cash + non-cash sales: only the cash portion was physically tendered
    (plus any cash change). This is derived from existing payment rows and the
    transient cash_received value; it does not change how payments are stored.
    """
    paid = Decimal(amount_paid or ZERO)
    cash = Decimal(cash_portion or ZERO)
    change_value = Decimal(change or ZERO)
    if change_value < ZERO:
        change_value = ZERO
    has_non_cash = any(str(method).upper() != "CASH" for method in payment_methods)
    if cash > ZERO and has_non_cash:
        tendered = cash + change_value
    else:
        tendered = paid + change_value
    return tendered.quantize(CENT, rounding=ROUND_HALF_UP)


def calculate_payment_breakdown(
    payment_rows: tuple[tuple[str, Decimal], ...] | list[tuple[str, Decimal]],
    grand_total: Decimal,
    *,
    cash_amount: Decimal | None = None,
    legacy_total: Decimal | None = None,
) -> tuple[Decimal, Decimal, Decimal, Decimal]:
    """Return (cash, card, online, balance) for the receipt breakdown.

    The cash figure is the amount handed over in cash (including any change),
    not the applied cash payment row: a 500 note for a 350 bill prints Cash 500
    and Balance 150. Card/online use the applied payment rows. Sales created
    before tender tracking only have a total, so they fall back to
    cash=amount_paid, card=online=0.
    """
    total = Decimal(grand_total or ZERO)
    if legacy_total is not None:
        cash = Decimal(legacy_total or ZERO)
        return (
            cash.quantize(CENT, rounding=ROUND_HALF_UP),
            ZERO.quantize(CENT),
            ZERO.quantize(CENT),
            (cash - total).quantize(CENT, rounding=ROUND_HALF_UP),
        )

    cash_payment = Decimal(ZERO)
    card = Decimal(ZERO)
    online = Decimal(ZERO)
    for method, amount in payment_rows:
        value = Decimal(amount or ZERO)
        code = str(method).upper()
        if code == "CASH":
            cash_payment += value
        elif code == "CARD":
            card += value
        elif code in ("ONLINE", "ONLINE_TRANSFER"):
            online += value
    cash = Decimal(cash_amount) if cash_amount is not None else cash_payment
    balance = cash + card + online - total
    return (
        cash.quantize(CENT, rounding=ROUND_HALF_UP),
        card.quantize(CENT, rounding=ROUND_HALF_UP),
        online.quantize(CENT, rounding=ROUND_HALF_UP),
        balance.quantize(CENT, rounding=ROUND_HALF_UP),
    )


class SaleValidationError(ValueError):
    pass


class SaleIdempotencyConflictError(SaleValidationError):
    """The same idempotency key was reused for a different sale request."""


@dataclass(frozen=True)
class SaleLineInput:
    item_id: uuid.UUID
    quantity: Decimal
    unit_price: Decimal | None = None
    discount: Decimal = ZERO
    serialized_unit_id: uuid.UUID | None = None
    warranty_type: str | None = None
    warranty_duration_value: int | None = None
    warranty_custom_rule: str | None = None
    admin_override: bool = False
    override_reason: str | None = None


@dataclass(frozen=True)
class PaymentInput:
    method: str
    amount: Decimal
    reference: str | None = None


@dataclass(frozen=True)
class SaleRequest:
    branch_id: uuid.UUID
    cashier_id: uuid.UUID
    lines: tuple[SaleLineInput, ...]
    payments: tuple[PaymentInput, ...]
    document_type: str = "SYSTEM_PRINTED"
    manual_invoice_ref: str | None = None
    customer_id: uuid.UUID | None = None
    sale_datetime: datetime | None = None
    idempotency_key: str | None = None
    request_hash: str | None = None
    credit_sale: bool = False
    cash_received: Decimal | None = None
    discount_limit_percent: Decimal | None = None
    admin_discount_approved: bool = False


@dataclass(frozen=True)
class SaleResult:
    sale_id: uuid.UUID
    invoice_no: str
    grand_total: Decimal
    total_cost: Decimal
    negative_stock: bool
    version: int = 1
    warranty_ids: tuple[uuid.UUID, ...] = field(default_factory=tuple)
    replayed: bool = False


class SaleService:
    """Completes a sale inside the caller's DB transaction.

    The API layer must wrap the call in one database transaction. This service
    never commits partial sale effects: sale rows, payments, FIFO movements,
    serialized status, warranties, audit and document events are all flushed
    into the same transaction.
    """

    ALLOWED_DOCUMENT_TYPES = {"SYSTEM_PRINTED", "MANUAL", "NO_PRINT"}
    ALLOWED_PAYMENT_METHODS = {"CASH", "CARD", "ONLINE"}

    def __init__(self, session: Session):
        self.session = session
        self.fifo = FifoEngine(session)

    @staticmethod
    def _money(value: Decimal) -> Decimal:
        return Decimal(value).quantize(CENT, rounding=ROUND_HALF_UP)

    @classmethod
    def validate_request(cls, request: SaleRequest) -> None:
        if not request.lines:
            raise SaleValidationError("Sale must contain at least one line")
        if not request.payments and not request.credit_sale:
            raise SaleValidationError("A completed sale requires payment unless it is an Admin credit sale")
        if request.credit_sale and not request.customer_id:
            raise SaleValidationError("Credit sale requires a customer")
        if request.cash_received is not None and request.cash_received < ZERO:
            raise SaleValidationError("Cash received cannot be negative")
        if request.document_type not in cls.ALLOWED_DOCUMENT_TYPES:
            raise SaleValidationError("Invalid document type")
        if request.document_type == "MANUAL" and not request.manual_invoice_ref:
            raise SaleValidationError("Manual invoice reference is required")
        if request.document_type != "MANUAL" and request.manual_invoice_ref:
            raise SaleValidationError("Manual invoice reference is only valid for MANUAL documents")

        for line in request.lines:
            if line.quantity <= ZERO:
                raise SaleValidationError("Sale quantity must be greater than zero")
            if line.discount < ZERO:
                raise SaleValidationError("Discount cannot be negative")
            if line.unit_price is not None and line.unit_price < ZERO:
                raise SaleValidationError("Sale price cannot be negative")
            if line.serialized_unit_id is not None and line.quantity != Decimal("1"):
                raise SaleValidationError("A serialized sale line must have quantity 1")
            if line.warranty_type is not None:
                wt = line.warranty_type.strip().upper()
                if wt not in {"NONE", "DAYS", "MONTHS", "CHECKING ONLY", "CUSTOM"}:
                    raise SaleValidationError("Unsupported sale-time warranty type")
                if wt in {"NONE", "CHECKING ONLY"} and (line.warranty_duration_value is not None or (line.warranty_custom_rule or '').strip()):
                    raise SaleValidationError("This warranty override cannot have duration/custom rule")
                if wt in {"DAYS", "MONTHS"} and line.warranty_duration_value is None:
                    raise SaleValidationError("Warranty override duration is required")
                if wt == "CUSTOM" and not (line.warranty_custom_rule or '').strip():
                    raise SaleValidationError("Custom warranty rule is required")

        if request.discount_limit_percent is not None and not request.admin_discount_approved:
            subtotal = sum((Decimal(x.unit_price or 0) * Decimal(x.quantity) for x in request.lines), ZERO)
            discount = sum((Decimal(x.discount) for x in request.lines), ZERO)
            if subtotal > ZERO:
                pct = (discount / subtotal) * Decimal("100")
                if pct > Decimal(request.discount_limit_percent):
                    raise SaleValidationError(f"Discount limit exceeded ({pct.quantize(Decimal('0.01'))}% > {Decimal(request.discount_limit_percent).quantize(Decimal('0.01'))}%). Admin approval required.")

        for payment in request.payments:
            if payment.method.upper() not in cls.ALLOWED_PAYMENT_METHODS:
                raise SaleValidationError(f"Unsupported payment method: {payment.method}")
            if payment.amount <= ZERO:
                raise SaleValidationError("Payment amount must be greater than zero")

    @staticmethod
    def canonical_request_hash(request: SaleRequest) -> str:
        payload = {
            "branch_id": str(request.branch_id),
            "cashier_id": str(request.cashier_id),
            "document_type": request.document_type,
            "manual_invoice_ref": request.manual_invoice_ref,
            "customer_id": str(request.customer_id) if request.customer_id else None,
            "sale_datetime": request.sale_datetime.isoformat() if request.sale_datetime else None,
            "lines": [
                {
                    "item_id": str(x.item_id),
                    "quantity": str(x.quantity),
                    "unit_price": str(x.unit_price) if x.unit_price is not None else None,
                    "discount": str(x.discount),
                    "serialized_unit_id": str(x.serialized_unit_id) if x.serialized_unit_id else None,
                    "warranty_type": x.warranty_type,
                    "warranty_duration_value": x.warranty_duration_value,
                    "warranty_custom_rule": x.warranty_custom_rule,
                }
                for x in request.lines
            ],
            "credit_sale": request.credit_sale,
            "cash_received": str(request.cash_received) if request.cash_received is not None else None,
            "payments": [
                {"method": x.method.upper(), "amount": str(x.amount), "reference": x.reference}
                for x in request.payments
            ],
        }
        raw = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()
        return hashlib.sha256(raw).hexdigest()

    def _get_idempotent_replay(self, request: SaleRequest, request_hash: str) -> SaleResult | None:
        if not request.idempotency_key:
            return None
        key = self.session.scalar(
            select(IdempotencyKey).where(IdempotencyKey.key == request.idempotency_key).with_for_update()
        )
        if key is None:
            return None
        if key.request_hash != request_hash:
            raise SaleIdempotencyConflictError("Idempotency key was already used for a different request")
        if not key.completed_at or not key.response_json:
            raise SaleIdempotencyConflictError("The same request is currently being completed; retry after transaction finishes")
        response = key.response_json
        return SaleResult(
            sale_id=uuid.UUID(response["sale_id"]),
            invoice_no=response["invoice_no"],
            grand_total=Decimal(response["grand_total"]),
            total_cost=Decimal(response["total_cost"]),
            negative_stock=bool(response["negative_stock"]),
            version=int(response.get("version", 1)),
            warranty_ids=tuple(uuid.UUID(x) for x in response.get("warranty_ids", [])),
            replayed=True,
        )

    def _reserve_idempotency(self, request: SaleRequest, request_hash: str) -> None:
        if not request.idempotency_key:
            return
        row = IdempotencyKey(
            key=request.idempotency_key,
            user_id=request.cashier_id,
            request_hash=request_hash,
            created_at=datetime.now(timezone.utc),
        )
        try:
            with self.session.begin_nested():
                self.session.add(row)
                self.session.flush()
        except IntegrityError:
            existing = self.session.scalar(
                select(IdempotencyKey).where(IdempotencyKey.key == request.idempotency_key).with_for_update()
            )
            if existing is None or existing.request_hash != request_hash:
                raise SaleIdempotencyConflictError("Idempotency key conflict")
            if existing.completed_at and existing.response_json:
                raise SaleIdempotencyConflictError("Idempotency request has already completed")

    def _lock_item(self, item_id: uuid.UUID) -> Item:
        item = self.session.scalar(select(Item).where(Item.id == item_id).with_for_update())
        if item is None or not item.is_active:
            raise SaleValidationError("Item is not available")
        return item

    def _resolve_price(self, line: SaleLineInput, item: Item) -> Decimal:
        price = line.unit_price if line.unit_price is not None else item.master_sale_price
        if price is None:
            raise SaleValidationError(f"Sale price is required for item {item.item_code}")
        return self._money(price)

    def _create_warranty(self, *, branch_id: uuid.UUID, sale_line: SaleLine, item: Item, sale_date: date, serialized_unit_id: uuid.UUID | None,
                         warranty_type: str | None = None, warranty_duration_value: int | None = None, warranty_custom_rule: str | None = None) -> ProductWarranty | None:
        default = self.session.scalar(
            select(WarrantyDefault)
            .where(WarrantyDefault.item_id == item.id, WarrantyDefault.is_active.is_(True))
            .order_by(WarrantyDefault.created_at.desc())
        )
        if warranty_type is None:
            if default is None:
                return None
            warranty_type, warranty_duration_value, warranty_custom_rule = default.warranty_type, default.duration_value, default.custom_rule
        else:
            warranty_type = warranty_type.strip().upper()
            if warranty_type not in {"NONE", "DAYS", "MONTHS", "CHECKING ONLY", "CUSTOM"}:
                raise SaleValidationError("Unsupported sale-time warranty type")
            if warranty_type in {"NONE", "CHECKING ONLY"} and (warranty_duration_value is not None or (warranty_custom_rule or '').strip()):
                raise SaleValidationError("This warranty override cannot have duration/custom rule")
            if warranty_type in {"DAYS", "MONTHS"} and warranty_duration_value is None:
                raise SaleValidationError("Warranty override duration is required")
            if warranty_type == "CUSTOM" and not (warranty_custom_rule or '').strip():
                raise SaleValidationError("Custom warranty rule is required")
        from app.services.warranty_calculator import calculate_expiry, warranty_status, WarrantyCalculationError
        try:
            expiry = calculate_expiry(sale_date, warranty_type, warranty_duration_value, warranty_custom_rule)
        except WarrantyCalculationError as exc:
            raise SaleValidationError(str(exc)) from exc
        computed_status = warranty_status(sale_date, expiry, sale_date, warranty_type=warranty_type)
        warranty = ProductWarranty(
            branch_id=branch_id, sale_line_id=sale_line.id, serialized_unit_id=serialized_unit_id,
            warranty_no=NumberingService.next_number(self.session, "WAR", str(branch_id)),
            start_date=sale_date, expiry_date=expiry, warranty_type=warranty_type,
            duration_value=warranty_duration_value, custom_rule=warranty_custom_rule,
            source="SALE", status=computed_status,
        )
        self.session.add(warranty); self.session.flush(); return warranty

    def complete(self, request: SaleRequest, *, version: int | None = None) -> SaleResult:
        self.validate_request(request)
        request_hash = request.request_hash or self.canonical_request_hash(request)

        replay = self._get_idempotent_replay(request, request_hash)
        if replay is not None:
            return replay
        self._reserve_idempotency(request, request_hash)

        now = request.sale_datetime or datetime.now(timezone.utc)
        # Invoice number: always use the "INV" counter (proven safe, existing behavior).
        # If the branch has a custom prefix (e.g. "LT"), replace the display prefix only —
        # the counter sequence continues unchanged, so INV-000123 → LT-000124.
        base_invoice = NumberingService.next_number(self.session, "INV", str(request.branch_id))
        branch_obj = self.session.get(Branch, request.branch_id)
        custom_prefix = 'INV'
        if branch_obj is not None and branch_obj.invoice_prefix:
            custom_prefix = (branch_obj.invoice_prefix or 'INV').strip().upper() or 'INV'
        if custom_prefix == 'INV' or '-' not in base_invoice:
            invoice_no = base_invoice
        else:
            _, _, numeric_part = base_invoice.partition('-')
            invoice_no = f"{custom_prefix}-{numeric_part}"
        sale = Sale(
            branch_id=request.branch_id,
            invoice_no=invoice_no,
            customer_id=request.customer_id,
            sale_datetime=now,
            cashier_id=request.cashier_id,
            document_type=request.document_type,
            manual_invoice_ref=request.manual_invoice_ref,
            subtotal=ZERO,
            discount_total=ZERO,
            grand_total=ZERO,
            status="DRAFT",
        )
        self.session.add(sale)
        self.session.flush()
        if version is not None and sale.version != version:
            raise SaleValidationError("Sale changed; reload before editing")

        subtotal = ZERO
        discount_total = ZERO
        grand_total = ZERO
        total_cost = ZERO
        negative_stock = False
        warranties: list[uuid.UUID] = []
        sale_lines: list[SaleLine] = []
        payment_rows: list[Payment] = []

        for input_line in request.lines:
            item = self._lock_item(input_line.item_id)
            price = self._resolve_price(input_line, item)
            gross = self._money(price * input_line.quantity)
            discount = self._money(input_line.discount)
            if discount > gross:
                raise SaleValidationError(f"Discount exceeds line total for item {item.item_code}")
            final_total = self._money(gross - discount)

            serialized = None
            if input_line.admin_override and not (input_line.override_reason or "").strip():
                raise SaleValidationError("Override reason is required for a non-FIFO unit sale")
            tracking_method = (item.tracking_method or "QUANTITY_FIFO").strip().upper()
            if tracking_method in {"IMEI", "INDIVIDUAL_UNIT"}:
                if not input_line.serialized_unit_id:
                    if tracking_method == "IMEI":
                        raise SaleValidationError(f"IMEI / serial number is required to sell {item.item_code}")
                    raise SaleValidationError(f"A serialized unit is required to sell {item.item_code}")
            elif tracking_method == "QUANTITY_FIFO":
                if input_line.serialized_unit_id is not None:
                    raise SaleValidationError(
                        f"{item.item_code} is QUANTITY_FIFO tracked and cannot be sold with a serialized_unit_id"
                    )
            if input_line.serialized_unit_id:
                serialized = self.session.scalar(
                    select(SerializedUnit)
                    .where(SerializedUnit.id == input_line.serialized_unit_id)
                    .with_for_update()
                )
                if serialized is None or serialized.branch_id != request.branch_id or serialized.item_id != item.id or serialized.status != "IN_STOCK":
                    raise SaleValidationError("Serialized/IMEI unit is not available for this sale")

            line = SaleLine(
                sale_id=sale.id,
                item_id=item.id,
                serialized_unit_id=input_line.serialized_unit_id,
                quantity=input_line.quantity,
                unit_price=price,
                discount=discount,
                final_total=final_total,
            )
            self.session.add(line)
            self.session.flush()
            sale_lines.append(line)

            allocation = self.fifo.consume(
                branch_id=request.branch_id,
                item_id=item.id,
                quantity=input_line.quantity,
                source_type="SALE",
                source_id=line.id,
                occurred_at=now,
                reason=f"Invoice {invoice_no}",
                # Chunk 5 — sell this exact IMEI: cost it from its own purchase lot.
                preferred_lot_id=serialized.purchase_lot_id if serialized else None,
            )
            total_cost += allocation.total_cost
            # Fix 5: only warn about negative stock when actual on-hand stock
            # (SUM of stock_movements after this sale's movement) is below zero.
            # FIFO negative allocation stays internal for cost reconciliation
            # (e.g. PURCHASE_PENDING stock has no lot lineage yet).
            if allocation.negative_quantity > ZERO:
                from app.models.inventory import StockMovement
                from sqlalchemy import func as sa_func
                actual_stock = Decimal(
                    self.session.scalar(
                        select(sa_func.coalesce(sa_func.sum(StockMovement.quantity_delta), 0))
                        .where(
                            StockMovement.branch_id == request.branch_id,
                            StockMovement.item_id == item.id,
                        )
                    ) or 0
                )
                if actual_stock < ZERO:
                    negative_stock = True

            if serialized:
                serialized.status = "SOLD"
            warranty = self._create_warranty(
                branch_id=request.branch_id,
                sale_line=line,
                item=item,
                sale_date=local_date(now),
                serialized_unit_id=input_line.serialized_unit_id,
                warranty_type=input_line.warranty_type,
                warranty_duration_value=input_line.warranty_duration_value,
                warranty_custom_rule=input_line.warranty_custom_rule,
            )
            if warranty:
                warranties.append(warranty.id)

            subtotal += gross
            discount_total += discount
            grand_total += final_total

        subtotal = self._money(subtotal)
        discount_total = self._money(discount_total)
        grand_total = self._money(grand_total)
        payment_total = self._money(sum((p.amount for p in request.payments), ZERO))
        cash_component = self._money(sum((p.amount for p in request.payments if p.method.upper() == "CASH"), ZERO))
        if request.credit_sale:
            if payment_total != ZERO:
                raise SaleValidationError("Credit sale cannot include immediate payment")
        else:
            if payment_total != grand_total:
                raise SaleValidationError(f"Payment total {payment_total} does not match sale total {grand_total}")
            if request.cash_received is not None and request.cash_received < cash_component:
                raise SaleValidationError(f"Cash received {request.cash_received} is less than the cash payment {cash_component}")
            if request.cash_received is not None and cash_component == ZERO and request.cash_received > ZERO:
                raise SaleValidationError("Cash received cannot be entered when the sale has no cash payment")

        if request.discount_limit_percent is not None and not request.admin_discount_approved and subtotal > ZERO:
            pct = (discount_total / subtotal) * Decimal("100")
            if pct > Decimal(request.discount_limit_percent):
                raise SaleValidationError(f"Discount limit exceeded ({pct.quantize(Decimal('0.01'))}% > {Decimal(request.discount_limit_percent).quantize(Decimal('0.01'))}%). Admin approval required.")

        sale.subtotal = subtotal
        sale.discount_total = discount_total
        sale.grand_total = grand_total
        sale.total_cost = self._money(total_cost)
        sale.status = "COMPLETED"

        for payment_input in request.payments:
            payment = Payment(
                sale_id=sale.id,
                payment_method=payment_input.method.upper(),
                amount=self._money(payment_input.amount),
                payment_datetime=now,
                reference=payment_input.reference,
            )
            self.session.add(payment)
            payment_rows.append(payment)

        audit = AuditLog(
            branch_id=request.branch_id,
            actor_user_id=request.cashier_id,
            action_type="SALE_COMPLETED",
            entity_type="SALE",
            entity_id=sale.id,
            timestamp=now,
            after_json={
                "invoice_no": invoice_no,
                "subtotal": str(subtotal),
                "discount_total": str(discount_total),
                "grand_total": str(grand_total),
                "total_cost": str(total_cost),
                "negative_stock": negative_stock,
                # Transient cash tender is not persisted on the sale/payment
                # rows; keeping it in the sale-completed audit lets reprints
                # show the amount actually handed over.
                "cash_received": str(request.cash_received) if request.cash_received is not None else None,
            },
            source_transaction_id=sale.id,
        )
        self.session.add(audit)
        self.session.add(
            DocumentEvent(
                document_type="SALE",
                document_id=sale.id,
                event_type="ORIGINAL",
                actor_user_id=request.cashier_id,
                occurred_at=now,
                reason="Sale completed",
            )
        )

        if request.idempotency_key:
            idem = self.session.scalar(
                select(IdempotencyKey).where(IdempotencyKey.key == request.idempotency_key).with_for_update()
            )
            if idem is not None:
                idem.response_json = {
                    "sale_id": str(sale.id),
                    "invoice_no": invoice_no,
                    "grand_total": str(grand_total),
                    "total_cost": str(total_cost),
                    "negative_stock": negative_stock,
                    "version": sale.version,
                    "warranty_ids": [str(x) for x in warranties],
                }
                idem.completed_at = datetime.now(timezone.utc)

        # Same transaction as the sale/payments/FIFO rows: if this insert fails
        # the API rolls back the whole sale, never a half-posted ledger.
        self.session.flush()
        post_ledger_entries(self.session, build_sale_movements(sale, sale_lines, payment_rows))

        sale.version += 1
        self.session.flush()
        return SaleResult(
            sale_id=sale.id,
            invoice_no=invoice_no,
            grand_total=grand_total,
            total_cost=total_cost,
            negative_stock=negative_stock,
            version=sale.version,
            warranty_ids=tuple(warranties),
        )
