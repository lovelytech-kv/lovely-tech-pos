"""Append-only movement ledger builders and posting helper.

Design rules
------------
* A builder never writes. It only returns a list of plain dicts.
* ``post_ledger_entries`` only INSERTs. There is no update/delete path.
* Every dict uses a fixed movement kind and the direction locked in
  ``MOVEMENT_DIRECTIONS``. ``amount`` is always positive.
* ``INSERT ... ON CONFLICT DO NOTHING`` uses the migration's expression unique
  index, so a replayed request can never double-post a movement.
* Builders return ``[]`` when the source is not in a posting state.

Report buckets
--------------
profit          : REVENUE, COGS, EXPENSE, LOSS, OTHER_INCOME,
                  RETURN_CHARGE_INCOME, REVENUE_REVERSAL, COGS_REVERSAL,
                  EXPENSE_REVERSAL
cash in hands   : CASH_IN, CASH_OUT, NON_CASH_IN, NON_CASH_OUT
cash drawer     : DRAWER_IN, DRAWER_OUT, RELOAD_IN

Purchases and expenses intentionally create only CASH_OUT/NON_CASH_OUT rows -
never DRAWER_OUT - because the locked rule (requirements §11) says they do not
automatically reduce the physical day-end drawer.
"""
from __future__ import annotations

import uuid
from datetime import date, datetime, time, timezone
from decimal import Decimal, ROUND_HALF_UP

from sqlalchemy import and_, func, or_, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session, object_session

from app.core.time import local_date
from app.models.finance import DaySession, ReloadEntry
from app.models.inventory import DamageLossRecord, FifoAllocation, Purchase, PurchaseLine, PurchaseLot, StockMovement
from app.models.ledger import LedgerEntry
from app.models.sales import (
    CreditSettlement,
    Expense,
    OtherIncome,
    Payment,
    Repair,
    RepairConsumable,
    RepairPart,
    RepairPayment,
    Return,
    ReturnLine,
    ReturnPayment,
    Sale,
    SaleLine,
)
from app.models.finance import OtherCashIn

CENT = Decimal("0.01")
ZERO = Decimal("0")
_QTY = Decimal("0.001")


# Locked movement kind -> direction. Do not change without a migration review.
MOVEMENT_DIRECTIONS: dict[str, str] = {
    "REVENUE": "IN",
    "COGS": "OUT",
    "EXPENSE": "OUT",
    "LOSS": "OUT",
    "OTHER_INCOME": "IN",
    "RETURN_CHARGE_INCOME": "IN",
    "REVENUE_REVERSAL": "OUT",
    "COGS_REVERSAL": "IN",
    "EXPENSE_REVERSAL": "IN",
    "CASH_IN": "IN",
    "CASH_OUT": "OUT",
    "NON_CASH_IN": "IN",
    "NON_CASH_OUT": "OUT",
    "DRAWER_IN": "IN",
    "DRAWER_OUT": "OUT",
    "RELOAD_IN": "IN",
    "CREDIT_SETTLEMENT": "IN",
}

PROFIT_KINDS = {
    "REVENUE",
    "COGS",
    "EXPENSE",
    "LOSS",
    "OTHER_INCOME",
    "RETURN_CHARGE_INCOME",
    "REVENUE_REVERSAL",
    "COGS_REVERSAL",
    "EXPENSE_REVERSAL",
}
CASH_IN_HANDS_KINDS = {"CASH_IN", "CASH_OUT", "NON_CASH_IN", "NON_CASH_OUT"}
CASH_DRAWER_KINDS = {"DRAWER_IN", "DRAWER_OUT", "RELOAD_IN"}

# Posting states used by the builders.
SALE_POSTING_STATUSES = {"COMPLETED", "VOIDED"}
REPAIR_POSTING_STATUSES = {"DELIVERED", "RETURNED TO CUSTOMER"}

# Cost corrections (purchase price changes) can change a movement that was
# already posted.  Because the ledger is append-only we never UPDATE the old
# row: we append an explicit adjustment row under this dedicated source type.
# Operators can therefore see exactly which movements were corrected.
ADJUSTMENT_SOURCE_TYPE = "LEDGER_ADJUSTMENT"

# How to represent a downward adjustment for each movement kind without
# breaking the fixed kind -> direction lock.  Positive adjustments keep the
# original kind; negative adjustments use the opposite kind.
OPPOSITE_KINDS: dict[str, str] = {
    "REVENUE": "REVENUE_REVERSAL",
    "REVENUE_REVERSAL": "REVENUE",
    "COGS": "COGS_REVERSAL",
    "COGS_REVERSAL": "COGS",
    "EXPENSE": "EXPENSE_REVERSAL",
    "EXPENSE_REVERSAL": "EXPENSE",
    "LOSS": "EXPENSE_REVERSAL",
    "CASH_OUT": "CASH_IN",
    "CASH_IN": "CASH_OUT",
    "NON_CASH_OUT": "NON_CASH_IN",
    "NON_CASH_IN": "NON_CASH_OUT",
    "DRAWER_OUT": "DRAWER_IN",
    "DRAWER_IN": "DRAWER_OUT",
}


def money(value) -> Decimal:
    return Decimal(value or 0).quantize(CENT, rounding=ROUND_HALF_UP)


def _when(value: datetime | date | None) -> datetime:
    """Normalise a source timestamp to an aware UTC datetime."""
    if value is None:
        return datetime.now(timezone.utc)
    if isinstance(value, datetime):
        if value.tzinfo is None:
            return value.replace(tzinfo=timezone.utc)
        return value.astimezone(timezone.utc)
    return datetime.combine(value, time.min, tzinfo=timezone.utc)


def business_date(when: datetime) -> date:
    """The shop's local calendar day for an instant.

    ``entry_date`` is a business/report date, never a UTC date. Between 00:00
    and 05:29 local the UTC date is still the previous day, so a movement at
    02:00 local must land on that local day in every report.
    """
    return local_date(when)


def _session_of(obj) -> Session:
    session = object_session(obj)
    if session is None:
        raise ValueError("Ledger builder received a detached source object")
    return session


def _method(value: str | None) -> str:
    method = (value or "").strip().upper()
    if method in {"ONLINE_TRANSFER", "ONLINE TRANSFER"}:
        return "ONLINE"
    return method or "CASH"


def _movement(
    *,
    occurred_at,
    branch_id,
    source_type: str,
    source_id,
    source_ref: str | None,
    movement_kind: str,
    amount,
    payment_method: str | None = None,
    is_reversal: bool = False,
    notes: str | None = None,
    created_by=None,
) -> dict | None:
    value = money(amount)
    if value <= ZERO:
        return None
    when = _when(occurred_at)
    return {
        "id": uuid.uuid4(),
        "occurred_at": when,
        "entry_date": business_date(when),
        "branch_id": branch_id,
        "source_type": source_type,
        "source_id": source_id,
        "source_ref": (source_ref or None) and str(source_ref)[:64],
        "movement_kind": movement_kind,
        "payment_method": payment_method,
        "amount": value,
        "direction": MOVEMENT_DIRECTIONS[movement_kind],
        "is_reversal": bool(is_reversal),
        "backfilled": False,
        "notes": notes,
        "created_by": created_by,
    }


def _append(rows: list[dict], row: dict | None) -> None:
    if row is not None:
        rows.append(row)


def _payment_totals(payment_rows) -> dict[str, Decimal]:
    totals: dict[str, Decimal] = {}
    for payment in payment_rows:
        amount = money(getattr(payment, "amount", 0))
        if amount <= ZERO:
            continue
        method = _method(getattr(payment, "payment_method", None))
        totals[method] = totals.get(method, ZERO) + amount
    return totals


def _cash_movements(
    *,
    rows: list[dict],
    totals: dict[str, Decimal],
    occurred_at,
    branch_id,
    source_type: str,
    source_id,
    source_ref: str | None,
    notes: str | None,
    created_by,
    reversal: bool = False,
) -> None:
    """Emit cash-in-hands + drawer rows for a payment-method split.

    Cash affects both Cash In Hands and the physical drawer. Card/online only
    affects Cash In Hands (NON_CASH_*). Reversals flip the movement kind so the
    direction lock is never broken.
    """
    for method, amount in sorted(totals.items()):
        if amount <= ZERO:
            continue
        if method == "CASH":
            kind_cash = "CASH_OUT" if reversal else "CASH_IN"
            kind_drawer = "DRAWER_OUT" if reversal else "DRAWER_IN"
            _append(rows, _movement(
                occurred_at=occurred_at, branch_id=branch_id, source_type=source_type,
                source_id=source_id, source_ref=source_ref, movement_kind=kind_cash,
                amount=amount, payment_method="CASH", is_reversal=reversal,
                notes=notes, created_by=created_by,
            ))
            _append(rows, _movement(
                occurred_at=occurred_at, branch_id=branch_id, source_type=source_type,
                source_id=source_id, source_ref=source_ref, movement_kind=kind_drawer,
                amount=amount, payment_method="CASH", is_reversal=reversal,
                notes=notes, created_by=created_by,
            ))
        else:
            kind = "NON_CASH_OUT" if reversal else "NON_CASH_IN"
            _append(rows, _movement(
                occurred_at=occurred_at, branch_id=branch_id, source_type=source_type,
                source_id=source_id, source_ref=source_ref, movement_kind=kind,
                amount=amount, payment_method=method, is_reversal=reversal,
                notes=notes, created_by=created_by,
            ))


def _sale_line_fifo_cost(db: Session, line: SaleLine) -> Decimal:
    """Exact FIFO cost consumed by one sale line (sum of its allocations)."""
    movement = db.scalar(
        select(StockMovement)
        .where(StockMovement.source_type == "SALE", StockMovement.source_id == line.id)
        .order_by(StockMovement.occurred_at.desc(), StockMovement.id.desc())
    )
    if movement is None:
        return ZERO
    value = db.scalar(
        select(func.coalesce(
            func.sum(FifoAllocation.allocated_quantity * FifoAllocation.allocated_unit_cost), 0
        )).where(
            FifoAllocation.stock_movement_id == movement.id,
            FifoAllocation.allocated_unit_cost.is_not(None),
        )
    )
    return money(value)


def _sale_line_cost_for_quantity(db: Session, line: SaleLine, quantity: Decimal) -> Decimal:
    if line is None or Decimal(line.quantity or 0) <= ZERO:
        return ZERO
    full_cost = _sale_line_fifo_cost(db, line)
    return money(full_cost * Decimal(quantity or 0) / Decimal(line.quantity))


def _return_damaged_cost(db: Session, record: DamageLossRecord) -> Decimal:
    """Cost of the damaged return lines that belong to one damage record.

    Damaged returns book their loss in the return builder (source RETURN), not
    from the damage record, so the record itself carries no cost. The record is
    tied to the return by ``source_id``; when a return has several damaged lines
    for the same item, each record reverses its own quantity share.
    """
    if record.source_id is None:
        return ZERO
    lines = list(db.scalars(select(ReturnLine).where(ReturnLine.return_id == record.source_id)))
    matching = [l for l in lines if (l.condition or "").upper() == "DAMAGED" and l.item_id == record.item_id]
    if not matching:
        return ZERO
    total_qty = sum((Decimal(l.quantity or 0) for l in matching), ZERO)
    if total_qty <= ZERO:
        return ZERO
    total_cost = ZERO
    for line in matching:
        original = db.get(SaleLine, line.original_sale_line_id)
        total_cost += _sale_line_cost_for_quantity(db, original, line.quantity)
    qty = min(Decimal(record.quantity or 0), total_qty)
    return money(total_cost * qty / total_qty)


def _damage_loss_cost(db: Session, record: DamageLossRecord) -> Decimal:
    """Best exact cost available for a damage/loss record.

    Direct damage/loss and stock-adjustment records have a DAMAGE_LOSS stock
    movement with FIFO allocations. A repair part removal carries the part's
    own fifo_cost. Damaged returns are booked by the return builder; their
    record reverses the matching damaged-line cost when the item is restocked.
    """
    if record.source_type == "RETURN":
        return _return_damaged_cost(db, record)
    if record.source_type == "REPAIR_PART_REMOVAL":
        part = db.get(RepairPart, record.source_id) if record.source_id else None
        return money(part.fifo_cost) if part is not None else ZERO
    movement = db.scalar(
        select(StockMovement)
        .where(StockMovement.source_type == "DAMAGE_LOSS", StockMovement.source_id == record.id)
        .order_by(StockMovement.occurred_at.desc(), StockMovement.id.desc())
    )
    if movement is None:
        if record.source_type == "REPAIR_WARRANTY_CLAIM" and record.source_id is not None:
            from app.models.sales import RepairWarrantyClaim
            rw_claim = db.get(RepairWarrantyClaim, record.source_id)
            if rw_claim is not None and rw_claim.repair_part_id is not None:
                part = db.get(RepairPart, rw_claim.repair_part_id)
                if part is not None and money(part.fifo_cost) > ZERO:
                    return money(part.fifo_cost)
            latest_lot = db.scalar(
                select(PurchaseLot)
                .where(PurchaseLot.branch_id == record.branch_id, PurchaseLot.item_id == record.item_id)
                .order_by(PurchaseLot.lot_date.desc(), PurchaseLot.created_at.desc())
                .limit(1)
            )
            if latest_lot is not None:
                return money(Decimal(latest_lot.unit_cost) * Decimal(record.quantity or 0))
            return ZERO
        if record.source_type == "WARRANTY_CLAIM" and record.source_id is not None:
            # W-03: a customer item held for warranty is not shop sellable
            # stock. Its write-off has no sellable StockMovement/FIFO consume;
            # value it from the original claim/sale cost history instead.
            from app.models.warranty import WarrantyClaim
            from app.services.warranty_cost import resolve_claim_unit_cost
            claim = db.get(WarrantyClaim, record.source_id)
            if claim is None:
                return ZERO
            qty = Decimal(record.quantity or 0)
            if qty <= ZERO:
                return ZERO
            return money(resolve_claim_unit_cost(db, claim) * qty)
        return ZERO
    value = db.scalar(
        select(func.coalesce(
            func.sum(FifoAllocation.allocated_quantity * FifoAllocation.allocated_unit_cost), 0
        )).where(
            FifoAllocation.stock_movement_id == movement.id,
            FifoAllocation.allocated_unit_cost.is_not(None),
        )
    )
    return money(value)


# ---------------------------------------------------------------------------
# Builders
# ---------------------------------------------------------------------------
def build_sale_movements(sale: Sale, sale_lines: list[SaleLine], payments: list[Payment]) -> list[dict]:
    if sale.status not in SALE_POSTING_STATUSES:
        return []
    rows: list[dict] = []
    when = sale.sale_datetime
    ref = sale.invoice_no
    _append(rows, _movement(
        occurred_at=when, branch_id=sale.branch_id, source_type="SALE", source_id=sale.id,
        source_ref=ref, movement_kind="REVENUE", amount=sale.grand_total,
        notes=f"Invoice {ref}", created_by=sale.cashier_id,
    ))
    cogs = money(sale.total_cost)
    if cogs <= ZERO and sale_lines:
        cogs = money(sum((_sale_line_fifo_cost(_session_of(sale), line) for line in sale_lines), ZERO))
    _append(rows, _movement(
        occurred_at=when, branch_id=sale.branch_id, source_type="SALE", source_id=sale.id,
        source_ref=ref, movement_kind="COGS", amount=cogs,
        notes=f"Invoice {ref}", created_by=sale.cashier_id,
    ))
    _cash_movements(
        rows=rows, totals=_payment_totals(payments), occurred_at=when, branch_id=sale.branch_id,
        source_type="SALE", source_id=sale.id, source_ref=ref,
        notes=f"Invoice {ref}", created_by=sale.cashier_id,
    )
    return rows


def build_sale_void_movements(
    sale: Sale,
    sale_lines: list[SaleLine],
    payments: list[Payment],
    reason: str,
    *,
    created_by=None,
    occurred_at: datetime | None = None,
) -> list[dict]:
    if sale.status != "VOIDED":
        return []
    rows: list[dict] = []
    when = occurred_at or datetime.now(timezone.utc)
    ref = sale.invoice_no
    note = f"Void {ref}: {reason}".strip()
    _append(rows, _movement(
        occurred_at=when, branch_id=sale.branch_id, source_type="SALE_VOID", source_id=sale.id,
        source_ref=ref, movement_kind="REVENUE_REVERSAL", amount=sale.grand_total,
        is_reversal=True, notes=note, created_by=created_by,
    ))
    cogs = money(sale.total_cost)
    if cogs <= ZERO and sale_lines:
        cogs = money(sum((_sale_line_fifo_cost(_session_of(sale), line) for line in sale_lines), ZERO))
    _append(rows, _movement(
        occurred_at=when, branch_id=sale.branch_id, source_type="SALE_VOID", source_id=sale.id,
        source_ref=ref, movement_kind="COGS_REVERSAL", amount=cogs,
        is_reversal=True, notes=note, created_by=created_by,
    ))
    _cash_movements(
        rows=rows, totals=_payment_totals(payments), occurred_at=when, branch_id=sale.branch_id,
        source_type="SALE_VOID", source_id=sale.id, source_ref=ref,
        notes=note, created_by=created_by, reversal=True,
    )
    return rows


def build_return_movements(return_obj: Return, return_lines: list[ReturnLine]) -> list[dict]:
    if return_obj.status != "COMPLETED":
        return []
    db = _session_of(return_obj)
    rows: list[dict] = []
    when = return_obj.return_datetime
    ref = return_obj.return_no
    note = f"Return {ref}: {return_obj.reason}".strip() if return_obj.reason else f"Return {ref}"

    revenue_reversed = ZERO
    good_cost = ZERO
    damaged_cost = ZERO
    for line in return_lines:
        revenue_reversed += money(line.refund_amount)
        original = db.get(SaleLine, line.original_sale_line_id)
        cost = _sale_line_cost_for_quantity(db, original, line.quantity) if original else ZERO
        if (line.condition or "").upper() == "DAMAGED":
            damaged_cost += cost
        else:
            good_cost += cost

    _append(rows, _movement(
        occurred_at=when, branch_id=return_obj.branch_id, source_type="RETURN",
        source_id=return_obj.id, source_ref=ref, movement_kind="REVENUE_REVERSAL",
        amount=revenue_reversed, notes=note, created_by=return_obj.cashier_id,
    ))
    # Restore the returned goods' cost out of COGS, then book damaged goods as
    # a loss. The two rows net to zero for damaged lines, which is the same net
    # effect as leaving the original COGS in place, while keeping Damage/Loss
    # visible in the statement. (A lone LOSS row would subtract the cost twice.)
    _append(rows, _movement(
        occurred_at=when, branch_id=return_obj.branch_id, source_type="RETURN",
        source_id=return_obj.id, source_ref=ref, movement_kind="COGS_REVERSAL",
        amount=money(good_cost + damaged_cost), notes=note,
        created_by=return_obj.cashier_id,
    ))
    _append(rows, _movement(
        occurred_at=when, branch_id=return_obj.branch_id, source_type="RETURN",
        source_id=return_obj.id, source_ref=ref, movement_kind="LOSS",
        amount=damaged_cost, notes=f"{note} (damaged goods)",
        created_by=return_obj.cashier_id,
    ))

    # The refund cash movement is posted by build_return_payment_movements when
    # the audited ReturnPayment row is recorded. refund_total is the maximum
    # refund and may be paid in several instalments/methods afterwards, so it
    # must never be posted here as a single cash row.
    _append(rows, _movement(
        occurred_at=when, branch_id=return_obj.branch_id, source_type="RETURN",
        source_id=return_obj.id, source_ref=ref, movement_kind="RETURN_CHARGE_INCOME",
        amount=return_obj.return_charge, notes=note, created_by=return_obj.cashier_id,
    ))
    return rows


def build_return_payment_movements(payment: ReturnPayment) -> list[dict]:
    """Cash paid back to the customer (may be partial and/or non-cash)."""
    db = _session_of(payment)
    ret = db.get(Return, payment.return_id)
    if ret is None or ret.status != "COMPLETED":
        return []
    amount = money(payment.amount)
    if amount <= ZERO:
        return []
    method = _method(payment.payment_method)
    rows: list[dict] = []
    when = payment.payment_datetime
    note = f"Refund {ret.return_no}"
    kind = "CASH_OUT" if method == "CASH" else "NON_CASH_OUT"
    _append(rows, _movement(
        occurred_at=when, branch_id=ret.branch_id, source_type="RETURN_PAYMENT",
        source_id=payment.id, source_ref=ret.return_no, movement_kind=kind,
        amount=amount, payment_method=method, notes=note,
        created_by=ret.cashier_id,
    ))
    if method == "CASH":
        _append(rows, _movement(
            occurred_at=when, branch_id=ret.branch_id, source_type="RETURN_PAYMENT",
            source_id=payment.id, source_ref=ret.return_no, movement_kind="DRAWER_OUT",
            amount=amount, payment_method="CASH", notes=note,
            created_by=ret.cashier_id,
        ))
    return rows


def build_expense_movements(expense: Expense, *, deduct_from_drawer: bool | None = None) -> list[dict]:
    if expense.status != "APPROVED":
        return []
    rows: list[dict] = []
    method = _method(expense.payment_method)
    note = expense.description or f"Expense {expense.id}"
    _append(rows, _movement(
        occurred_at=expense.expense_date, branch_id=expense.branch_id, source_type="EXPENSE",
        source_id=expense.id, source_ref=None, movement_kind="EXPENSE", amount=expense.amount,
        notes=note, created_by=expense.entered_by,
    ))
    # §11 baseline: expenses reduce Cash In Hands and never the drawer. Chunk 42
    # lets the operator opt in per expense with "Deduct from Cash Drawer".
    if deduct_from_drawer is None:
        deduct_from_drawer = bool(getattr(expense, "deduct_from_drawer", False))
    _append(rows, _movement(
        occurred_at=expense.expense_date, branch_id=expense.branch_id, source_type="EXPENSE",
        source_id=expense.id, source_ref=None,
        movement_kind="CASH_OUT" if method == "CASH" else "NON_CASH_OUT",
        amount=expense.amount, payment_method=method, notes=note,
        created_by=expense.entered_by,
    ))
    if deduct_from_drawer and method == "CASH":
        _append(rows, _movement(
            occurred_at=expense.expense_date, branch_id=expense.branch_id, source_type="EXPENSE",
            source_id=expense.id, source_ref=None, movement_kind="DRAWER_OUT",
            amount=expense.amount, payment_method="CASH", notes=note,
            created_by=expense.entered_by,
        ))
    return rows


def build_other_income_movements(income: OtherIncome, *, deduct_from_drawer: bool | None = None) -> list[dict]:
    if income.status != "APPROVED":
        return []
    rows: list[dict] = []
    method = _method(income.payment_method)
    note = income.description or f"Other income {income.id}"
    _append(rows, _movement(
        occurred_at=income.income_date, branch_id=income.branch_id, source_type="OTHER_INCOME",
        source_id=income.id, source_ref=None, movement_kind="OTHER_INCOME",
        amount=income.amount, notes=note, created_by=income.entered_by,
    ))
    # Chunk 43 — other income mirrors expenses: it always increases Cash In Hands,
    # but only touches the physical drawer when the operator opts in.
    if method == "CASH":
        _append(rows, _movement(
            occurred_at=income.income_date, branch_id=income.branch_id, source_type="OTHER_INCOME",
            source_id=income.id, source_ref=None, movement_kind="CASH_IN",
            amount=income.amount, payment_method="CASH", notes=note,
            created_by=income.entered_by,
        ))
        if deduct_from_drawer is None:
            deduct_from_drawer = bool(getattr(income, "deduct_from_drawer", False))
        if deduct_from_drawer:
            _append(rows, _movement(
                occurred_at=income.income_date, branch_id=income.branch_id, source_type="OTHER_INCOME",
                source_id=income.id, source_ref=None, movement_kind="DRAWER_IN",
                amount=income.amount, payment_method="CASH", notes=note,
                created_by=income.entered_by,
            ))
    else:
        _append(rows, _movement(
            occurred_at=income.income_date, branch_id=income.branch_id, source_type="OTHER_INCOME",
            source_id=income.id, source_ref=None, movement_kind="NON_CASH_IN",
            amount=income.amount, payment_method=method, notes=note,
            created_by=income.entered_by,
        ))
    return rows


def build_other_cash_in_movements(cash_in: OtherCashIn) -> list[dict]:
    rows: list[dict] = []
    note = cash_in.note or "Other cash in"
    _append(rows, _movement(
        occurred_at=cash_in.transaction_datetime, branch_id=cash_in.branch_id,
        source_type="OTHER_CASH_IN", source_id=cash_in.id, source_ref=None,
        movement_kind="CASH_IN", amount=cash_in.amount, payment_method="CASH",
        notes=note, created_by=cash_in.entered_by,
    ))
    _append(rows, _movement(
        occurred_at=cash_in.transaction_datetime, branch_id=cash_in.branch_id,
        source_type="OTHER_CASH_IN", source_id=cash_in.id, source_ref=None,
        movement_kind="DRAWER_IN", amount=cash_in.amount, payment_method="CASH",
        notes=note, created_by=cash_in.entered_by,
    ))
    return rows


def build_credit_settlement_movements(settlement: CreditSettlement) -> list[dict]:
    rows: list[dict] = []
    method = _method(settlement.payment_method)
    note = f"Credit settlement {settlement.reference or settlement.id}"
    _cash_movements(
        rows=rows, totals={method: money(settlement.amount)},
        occurred_at=settlement.settlement_datetime, branch_id=settlement.branch_id,
        source_type="CREDIT_SETTLEMENT", source_id=settlement.id,
        source_ref=settlement.reference or settlement.proof_no, notes=note, created_by=None,
    )
    return rows


def build_repair_payment_movements(payment: RepairPayment) -> list[dict]:
    db = _session_of(payment)
    repair = db.get(Repair, payment.repair_id)
    if repair is None:
        return []
    rows: list[dict] = []
    method = _method(payment.payment_method)
    amount = money(payment.amount)
    note = f"Repair payment {repair.repair_no}"
    if amount > ZERO:
        _cash_movements(
            rows=rows, totals={method: amount}, occurred_at=payment.payment_datetime,
            branch_id=repair.branch_id, source_type="REPAIR_PAYMENT", source_id=payment.id,
            source_ref=payment.proof_no, notes=note, created_by=None,
        )
    elif amount < ZERO:
        _cash_movements(
            rows=rows, totals={method: -amount}, occurred_at=payment.payment_datetime,
            branch_id=repair.branch_id, source_type="REPAIR_PAYMENT", source_id=payment.id,
            source_ref=payment.proof_no, notes=f"{note} reversal",
            created_by=None, reversal=True,
        )
    return rows


def build_repair_delivered_movements(
    repair: Repair,
    repair_parts: list[RepairPart],
    *,
    force: bool = False,
    occurred_at: datetime | None = None,
) -> list[dict]:
    if not force and repair.status not in REPAIR_POSTING_STATUSES:
        return []
    rows: list[dict] = []
    when = occurred_at or repair.hand_over_date or repair.date_in
    revenue = repair.final_amount if repair.final_amount is not None else repair.total_amount
    parts_cost = money(sum(
        (money(part.fifo_cost) for part in repair_parts
         if (part.status or "").upper() == "USED" or (force and money(part.fifo_cost) > ZERO)),
        ZERO,
    ))
    note = f"Repair {repair.repair_no}"
    _append(rows, _movement(
        occurred_at=when, branch_id=repair.branch_id, source_type="REPAIR",
        source_id=repair.id, source_ref=repair.repair_no, movement_kind="REVENUE",
        amount=revenue, notes=note, created_by=repair.authorized_by,
    ))
    _append(rows, _movement(
        occurred_at=when, branch_id=repair.branch_id, source_type="REPAIR",
        source_id=repair.id, source_ref=repair.repair_no, movement_kind="COGS",
        amount=parts_cost, notes=note, created_by=repair.authorized_by,
    ))
    return rows


def build_repair_cancel_movements(
    repair: Repair,
    repair_parts: list[RepairPart],
    *,
    was_delivered: bool,
    created_by=None,
    occurred_at: datetime | None = None,
) -> list[dict]:
    """Reverse recognised repair revenue/cost when a delivered repair is cancelled.

    Cash refunds are not invented here: repair payments are refunded through the
    explicit, audited ``reverse_payment`` endpoint which posts its own reversal.
    """
    if not was_delivered:
        return []
    rows: list[dict] = []
    when = occurred_at or datetime.now(timezone.utc)
    revenue = repair.final_amount if repair.final_amount is not None else repair.total_amount
    parts_cost = money(sum(
        (money(part.fifo_cost) for part in repair_parts if (part.status or "").upper() == "USED"),
        ZERO,
    ))
    note = f"Repair cancelled: {repair.repair_no}"
    _append(rows, _movement(
        occurred_at=when, branch_id=repair.branch_id, source_type="REPAIR",
        source_id=repair.id, source_ref=repair.repair_no, movement_kind="REVENUE_REVERSAL",
        amount=revenue, is_reversal=True, notes=note, created_by=created_by,
    ))
    _append(rows, _movement(
        occurred_at=when, branch_id=repair.branch_id, source_type="REPAIR",
        source_id=repair.id, source_ref=repair.repair_no, movement_kind="COGS_REVERSAL",
        amount=parts_cost, is_reversal=True, notes=note, created_by=created_by,
    ))
    return rows


def build_repair_consumable_loss_movements(
    consumable: RepairConsumable,
    repair: Repair,
    *,
    occurred_at: datetime | None = None,
) -> list[dict]:
    """Chunk 8a — consumables used in a repair are expensed as an internal-use LOSS.

    ``repair_consumables.fifo_cost`` stores the total FIFO cost of the consumed
    quantity (same convention as ``repair_parts.fifo_cost``), so the ledger LOSS
    is posted for that total and never added to the customer's repair bill.
    """
    rows: list[dict] = []
    _append(rows, _movement(
        occurred_at=occurred_at or consumable.created_at,
        branch_id=repair.branch_id,
        source_type="REPAIR_CONSUMABLE",
        source_id=consumable.id,
        source_ref=repair.repair_no,
        movement_kind="LOSS",
        amount=consumable.fifo_cost,
        notes=f"Repair {repair.repair_no} consumable",
        created_by=consumable.created_by,
    ))
    return rows


def build_repair_consumable_reversal_movements(
    consumable: RepairConsumable,
    repair: Repair,
    *,
    reason: str,
    created_by=None,
    occurred_at: datetime | None = None,
) -> list[dict]:
    """Append-only reversal when a consumable is removed from a repair.

    The original LOSS row is never modified or deleted; the reversal is a new
    row using the opposite movement kind (EXPENSE_REVERSAL) with is_reversal=True.
    """
    rows: list[dict] = []
    _append(rows, _movement(
        occurred_at=occurred_at or datetime.now(timezone.utc),
        branch_id=repair.branch_id,
        source_type="REPAIR_CONSUMABLE",
        source_id=consumable.id,
        source_ref=repair.repair_no,
        movement_kind="EXPENSE_REVERSAL",
        amount=consumable.fifo_cost,
        is_reversal=True,
        notes=f"Repair {repair.repair_no} consumable removed: {reason}".strip(),
        created_by=created_by or consumable.created_by,
    ))
    return rows


def build_purchase_movements(purchase: Purchase) -> list[dict]:
    if purchase.status != "COMPLETED":
        return []
    db = _session_of(purchase)
    lines = list(db.scalars(select(PurchaseLine).where(PurchaseLine.purchase_id == purchase.id)))
    if not lines or any(line.unit_cost is None for line in lines):
        return []
    total = money(sum((Decimal(line.quantity) * Decimal(line.unit_cost) for line in lines), ZERO))
    rows: list[dict] = []
    # Requirements 08/11: purchases never record or ask for a payment method,
    # so the ledger row must stay in Cash In Hands but must not be attributed
    # to CASH specifically. A NULL method is the schema's neutral/unknown
    # classification (the unique index normalises NULL to 'NONE').
    _append(rows, _movement(
        occurred_at=purchase.purchase_date, branch_id=purchase.branch_id, source_type="PURCHASE",
        source_id=purchase.id, source_ref=purchase.reference_no, movement_kind="CASH_OUT",
        amount=total, payment_method=None,
        notes=purchase.notes or f"Purchase {purchase.reference_no or purchase.id}", created_by=None,
    ))
    return rows


def build_damage_loss_movements(
    record: DamageLossRecord,
    *,
    force: bool = False,
    occurred_at: datetime | None = None,
) -> list[dict]:
    # Damaged returns are already booked by build_return_movements; finalizing
    # the cashier-marked record must not post the loss a second time.
    if record.source_type == "RETURN":
        return []
    if not force and (record.review_status or "").upper() != "APPROVED":
        return []
    db = _session_of(record)
    cost = _damage_loss_cost(db, record)
    if cost <= ZERO:
        return []
    rows: list[dict] = []
    _append(rows, _movement(
        occurred_at=occurred_at or record.created_at, branch_id=record.branch_id, source_type="DAMAGE_LOSS",
        source_id=record.id, source_ref=None, movement_kind="LOSS", amount=cost,
        notes=record.reason, created_by=record.approved_by,
    ))
    return rows


def build_damage_restock_movements(record: DamageLossRecord, *, occurred_at: datetime | None = None) -> list[dict]:
    """Reverse a previously booked damage/loss after an audited restock."""
    if (record.review_status or "").upper() != "RESTOCKED":
        return []
    db = _session_of(record)
    cost = _damage_loss_cost(db, record)
    if cost <= ZERO:
        return []
    rows: list[dict] = []
    _append(rows, _movement(
        occurred_at=occurred_at or record.updated_at, branch_id=record.branch_id, source_type="DAMAGE_RESTOCK",
        source_id=record.id, source_ref=None, movement_kind="EXPENSE_REVERSAL", amount=cost,
        is_reversal=True, notes=f"Restocked: {record.reason}", created_by=None,
    ))
    return rows


def build_reload_movements(reload_entry: ReloadEntry) -> list[dict]:
    db = _session_of(reload_entry)
    day = db.get(DaySession, reload_entry.day_session_id)
    if day is None:
        return []
    rows: list[dict] = []
    _append(rows, _movement(
        occurred_at=reload_entry.created_at, branch_id=day.branch_id,
        source_type="DAY_END_RELOAD", source_id=reload_entry.id,
        source_ref=reload_entry.provider, movement_kind="RELOAD_IN",
        amount=reload_entry.amount, payment_method="CASH",
        notes=reload_entry.note or f"Reload {reload_entry.provider}",
        created_by=reload_entry.entered_by,
    ))
    return rows


def post_ledger_entries(db: Session, movements: list[dict]) -> int:
    """Bulk INSERT ledger rows in the caller's transaction.

    Never commits. The caller's existing commit/rollback therefore makes the
    ledger atomic with the source transaction. Duplicate movements are ignored
    through the expression unique index, which is what makes retries/replays
    and a second backfill run safe.
    """
    if not movements:
        return 0
    prepared: list[dict] = []
    for row in movements:
        item = dict(row)
        item.setdefault("id", uuid.uuid4())
        item.setdefault("backfilled", False)
        item.setdefault("is_reversal", False)
        # Builders own the business date. There is deliberately no fallback:
        # a missing or stale entry_date must fail loudly rather than post into
        # the wrong report day.
        if "entry_date" not in item or "occurred_at" not in item:
            raise ValueError(
                f"Ledger movement for {item.get('movement_kind')} is missing entry_date/occurred_at"
            )
        expected_date = business_date(item["occurred_at"])
        if item["entry_date"] != expected_date:
            raise ValueError(
                f"Ledger entry_date {item['entry_date']} does not match the shop-local "
                f"date {expected_date} for {item.get('movement_kind')}"
            )
        if item["amount"] <= ZERO:
            continue
        if item["direction"] != MOVEMENT_DIRECTIONS[item["movement_kind"]]:
            raise ValueError(f"Ledger direction mismatch for {item['movement_kind']}")
        prepared.append(item)
    if not prepared:
        return 0
    inserted = 0
    for start in range(0, len(prepared), 500):
        chunk = prepared[start:start + 500]
        stmt = pg_insert(LedgerEntry).values(chunk).on_conflict_do_nothing().returning(LedgerEntry.id)
        result = db.execute(stmt)
        inserted += len(result.scalars().all())
    return inserted


# ---------------------------------------------------------------------------
# Append-only amount corrections
# ---------------------------------------------------------------------------
def adjustment_ref(source_type: str, source_id) -> str:
    """Stable human-readable link from an adjustment row back to its source."""
    return f"{source_type}:{source_id}"[:64]


def has_source_entries(db: Session, source_type: str, source_id) -> bool:
    return db.scalar(
        select(LedgerEntry.id)
        .where(LedgerEntry.source_type == source_type, LedgerEntry.source_id == source_id)
        .limit(1)
    ) is not None


def effective_source_amount(
    db: Session,
    *,
    source_type: str,
    source_id,
    movement_kind: str,
    payment_method: str | None = None,
    is_reversal: bool = False,
) -> Decimal:
    """Signed amount currently carried by a source for one movement kind.

    Includes both the original movement rows and any ``LEDGER_ADJUSTMENT`` rows
    previously appended for the same source.  Opposite kinds are subtracted so
    a downward correction is reflected as a reduction.
    """
    opposite = OPPOSITE_KINDS.get(movement_kind)
    kinds = [movement_kind] + ([opposite] if opposite else [])
    ref = adjustment_ref(source_type, source_id)
    # Compatibility: historical purchase rows were labelled CASH before the
    # neutral NULL classification. Lookups for a CASH purchase therefore also
    # match the neutral rows so corrections stay aligned without rewriting
    # immutable history.
    if source_type == "PURCHASE" and (payment_method or "").strip().upper() == "CASH":
        method_filter = or_(
            func.coalesce(LedgerEntry.payment_method, "NONE").in_(("CASH", "NONE")),
        )
    else:
        method_filter = func.coalesce(LedgerEntry.payment_method, "NONE") == (payment_method or "NONE")
    rows = db.execute(
        select(LedgerEntry.movement_kind, LedgerEntry.amount)
        .where(
            or_(
                and_(
                    LedgerEntry.source_type == source_type,
                    LedgerEntry.source_id == source_id,
                ),
                and_(
                    LedgerEntry.source_type == ADJUSTMENT_SOURCE_TYPE,
                    LedgerEntry.source_ref == ref,
                ),
            ),
            LedgerEntry.movement_kind.in_(kinds),
            method_filter,
            LedgerEntry.is_reversal.is_(bool(is_reversal)),
        )
    ).all()
    total = ZERO
    for kind, amount in rows:
        total += money(amount) if kind == movement_kind else -money(amount)
    return money(total)


def adjust_source_amount(
    db: Session,
    *,
    branch_id,
    source_type: str,
    source_id,
    movement_kind: str,
    expected_amount,
    payment_method: str | None = None,
    is_reversal: bool = False,
    occurred_at=None,
    entry_date: date | None = None,
    notes: str | None = None,
    created_by=None,
) -> int:
    """Append one adjustment row when the stored ledger disagrees with source.

    No-op when the amounts already match, so it is safe to call repeatedly (for
    example from the cost-correction service and from the backfill repair pass).
    """
    actual = effective_source_amount(
        db,
        source_type=source_type,
        source_id=source_id,
        movement_kind=movement_kind,
        payment_method=payment_method,
        is_reversal=is_reversal,
    )
    delta = money(expected_amount) - actual
    if delta == ZERO:
        return 0
    if delta > ZERO:
        kind = movement_kind
        amount = delta
    else:
        kind = OPPOSITE_KINDS.get(movement_kind)
        if kind is None:
            raise ValueError(
                f"Cannot post a downward {movement_kind} adjustment for {source_type} {source_id}"
            )
        amount = -delta
    row = _movement(
        occurred_at=occurred_at,
        branch_id=branch_id,
        source_type=ADJUSTMENT_SOURCE_TYPE,
        source_id=uuid.uuid4(),
        source_ref=adjustment_ref(source_type, source_id),
        movement_kind=kind,
        amount=amount,
        payment_method=payment_method,
        is_reversal=is_reversal,
        notes=notes or f"Ledger adjustment for {source_type} {source_id}",
        created_by=created_by,
    )
    if row is None:
        return 0
    if entry_date is not None:
        row["entry_date"] = entry_date
    return post_ledger_entries(db, [row])
