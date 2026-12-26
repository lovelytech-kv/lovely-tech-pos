#!/usr/bin/env python3
"""Read-only reconciliation of the movement ledger against operational tables.

It never writes. For every source transaction it compares the expected ledger
source count with the actual distinct ``source_id`` count, then recomputes the
three report totals straight from the source tables:

    profit         revenue - COGS + other income + return charges
                   - expenses - damage/loss
    cash in hands  customer/repair/settlement/other receipts - refunds
                   - approved expenses - completed purchases
    cash drawer    cash receipts + reloads - cash refunds (no expenses or
                   purchases: the locked §11 rule never touches the drawer)

Exits 0 when clean, 1 on any mismatch, 2 when the check cannot run.

Usage:
    python scripts/reconcile_ledger.py
    python scripts/reconcile_ledger.py --verbose
"""
from __future__ import annotations

import argparse
import os
import sys
from collections import defaultdict
from datetime import date, datetime, timedelta
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = REPO_ROOT / "backend"
os.environ.setdefault("LTPOS_ENV_FILE", str(BACKEND_DIR / ".env"))
sys.path.insert(0, str(BACKEND_DIR))

from sqlalchemy import func, select  # noqa: E402

from _db_safety import print_target  # noqa: E402
from app.core.config import settings  # noqa: E402
from app.core.time import SHOP_TIMEZONE as SHOP_TZ, today_local
from app.db.session import get_session_factory  # noqa: E402
from app.models.finance import OtherCashIn, ReloadEntry  # noqa: E402
from app.models.inventory import DamageLossRecord, FifoAllocation, Purchase, PurchaseLine, StockMovement  # noqa: E402
from app.models.ledger import LedgerEntry  # noqa: E402
from app.models.sales import (  # noqa: E402
    CreditSettlement,
    Expense,
    OtherIncome,
    Payment,
    Repair,
    RepairConsumable,
    RepairPart,
    RepairPayment,
    RepairWarrantyClaim,
    Return,
    ReturnLine,
    ReturnPayment,
    Sale,
    SaleLine,
)
from app.models.security import AuditLog  # noqa: E402
from app.services import ledger  # noqa: E402

CENT = Decimal("0.01")
ZERO = Decimal("0")
TOLERANCE = Decimal("0.01")


def money(value) -> Decimal:
    return Decimal(value or 0).quantize(CENT, rounding=ROUND_HALF_UP)


def on_date(value) -> date | None:
    """Business date in the shop's timezone (matches ledger_entries.entry_date)."""
    if value is None:
        return None
    if isinstance(value, datetime):
        if value.tzinfo is not None:
            value = value.astimezone(SHOP_TZ)
        return value.date()
    return value


def local_date(column):
    """SQL expression: the Asia/Colombo calendar date of a timestamp column.

    Never rely on the database session timezone; the reconciliation must compare
    source transactions on exactly the same local days as ``entry_date``.
    """
    return func.date(func.timezone("Asia/Colombo", column))


def in_range(value, start: date, end: date) -> bool:
    d = on_date(value)
    return d is not None and start <= d <= end


def audit_timestamp(db, action_type: str, entity_id):
    return db.scalar(
        select(AuditLog.timestamp)
        .where(AuditLog.action_type == action_type, AuditLog.entity_id == entity_id)
        .order_by(AuditLog.timestamp.desc())
        .limit(1)
    )


def _json_obj(raw):
    import json

    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except ValueError:
            return {}
    return raw or {}


def restock_prior_status(db, record_id):
    raw = db.scalar(
        select(AuditLog.before_json)
        .where(AuditLog.action_type == "DAMAGE_RESTOCK", AuditLog.entity_id == record_id)
        .order_by(AuditLog.timestamp.desc())
        .limit(1)
    )
    return _json_obj(raw).get("review_status")


def ledger_totals(db, start: date, end: date) -> dict[str, Decimal]:
    totals: dict[str, Decimal] = defaultdict(lambda: ZERO)
    rows = db.execute(
        select(LedgerEntry.movement_kind, LedgerEntry.direction, func.sum(LedgerEntry.amount))
        .where(LedgerEntry.entry_date.between(start, end))
        .group_by(LedgerEntry.movement_kind, LedgerEntry.direction)
    ).all()
    for kind, direction, amount in rows:
        totals[kind] += money(amount) if direction == "IN" else -money(amount)
    return totals


def ledger_sources(db) -> dict[str, int]:
    rows = db.execute(
        select(LedgerEntry.source_type, func.count(func.distinct(LedgerEntry.source_id)))
        .group_by(LedgerEntry.source_type)
    ).all()
    return {source: int(count) for source, count in rows}


def _sale_line_cost(db, line: SaleLine) -> Decimal:
    if line is None:
        return ZERO
    movement_ids = list(db.scalars(
        select(StockMovement.id).where(
            StockMovement.source_type == "SALE",
            StockMovement.source_id == line.id,
        )
    ))
    if not movement_ids:
        return ZERO
    value = db.scalar(
        select(func.coalesce(func.sum(
            FifoAllocation.allocated_quantity * FifoAllocation.allocated_unit_cost
        ), 0)).where(
            FifoAllocation.stock_movement_id.in_(movement_ids),
            FifoAllocation.allocated_unit_cost.is_not(None),
        )
    )
    return money(value)


def expected_counts(db) -> dict[str, int]:
    counts: dict[str, int] = defaultdict(int)
    counts["SALE"] = int(db.scalar(select(func.count(Sale.id)).where(
        Sale.status.in_(("COMPLETED", "VOIDED")))) or 0)
    counts["SALE_VOID"] = int(db.scalar(select(func.count(Sale.id)).where(
        Sale.status == "VOIDED")) or 0)
    counts["RETURN"] = int(db.scalar(select(func.count(Return.id)).where(
        Return.status == "COMPLETED")) or 0)
    counts["RETURN_PAYMENT"] = int(db.scalar(select(func.count(ReturnPayment.id))) or 0)
    counts["EXPENSE"] = int(db.scalar(select(func.count(Expense.id)).where(
        Expense.status == "APPROVED")) or 0)
    counts["OTHER_INCOME"] = int(db.scalar(select(func.count(OtherIncome.id)).where(
        OtherIncome.status == "APPROVED")) or 0)
    counts["OTHER_CASH_IN"] = int(db.scalar(select(func.count(OtherCashIn.id))) or 0)
    counts["CREDIT_SETTLEMENT"] = int(db.scalar(select(func.count(CreditSettlement.id))) or 0)
    counts["REPAIR_PAYMENT"] = int(db.scalar(select(func.count(RepairPayment.id))) or 0)
    counts["DAY_END_RELOAD"] = int(db.scalar(select(func.count(ReloadEntry.id))) or 0)
    counts["PURCHASE"] = int(db.scalar(select(func.count(Purchase.id)).where(
        Purchase.status == "COMPLETED")) or 0)

    repair_sources = 0
    for repair in db.scalars(select(Repair)):
        was_delivered_audit = audit_timestamp(db, "REPAIR_DELIVERED", repair.id) or (
            audit_timestamp(db, "REPAIR_QUICK_CREATED", repair.id)
            if getattr(repair, "is_quick_repair", False)
            else None
        )
        should_post = repair.status in ledger.REPAIR_POSTING_STATUSES or (
            repair.status == "CANCELLED" and was_delivered_audit
        )
        if not should_post:
            continue
        # A zero-value repair intentionally posts no ledger row (amounts must be > 0).
        revenue = repair.final_amount if repair.final_amount is not None else repair.total_amount
        parts = list(db.scalars(select(RepairPart).where(RepairPart.repair_id == repair.id)))
        parts_cost = sum(
            (money(part.fifo_cost) for part in parts if (part.status or "").upper() == "USED"),
            ZERO,
        )
        if money(revenue) > ZERO or parts_cost > ZERO:
            repair_sources += 1
    counts["REPAIR"] = repair_sources

    damages = 0
    restocks = 0
    for rec in db.scalars(select(DamageLossRecord)):
        status = (rec.review_status or "").upper()
        prior = restock_prior_status(db, rec.id) if status == "RESTOCKED" else None
        # A zero-cost damage has no financial effect and intentionally posts no
        # ledger row, so it must not be counted as a missing source.
        has_cost = ledger._damage_loss_cost(db, rec) > ZERO
        if rec.source_type != "RETURN" and (status == "APPROVED" or (status == "RESTOCKED" and prior == "APPROVED")):
            if has_cost:
                damages += 1
        if status == "RESTOCKED" and (prior == "APPROVED" or rec.source_type == "RETURN"):
            if has_cost:
                restocks += 1
    counts["DAMAGE_LOSS"] = damages
    counts["DAMAGE_RESTOCK"] = restocks

    # Chunk 8a — each repair consumable with a positive FIFO cost posts one
    # append-only source (LOSS at attach; optional reversal keeps the same id).
    consumable_ids = set()
    for raw in db.scalars(
        select(AuditLog.after_json).where(AuditLog.action_type == "REPAIR_CONSUMABLE_ADDED")
    ):
        data = _json_obj(raw)
        cid = data.get("consumable_id")
        if cid and money(data.get("fifo_cost", 0)) > ZERO:
            consumable_ids.add(str(cid))
    for row in db.scalars(select(RepairConsumable)):
        if money(row.fifo_cost) > ZERO:
            consumable_ids.add(str(row.id))
    counts["REPAIR_CONSUMABLE"] = len(consumable_ids)

    # Chunk 16o Fix 4 — REPLACE_FROM_STOCK repair warranty claims post LOSS (FIFO
    # cost of existing stock consumed) and optional REVENUE (replacement_charge).
    # DAMAGED_SHOP_LOSS posts through DAMAGE_LOSS, and RETURN_TO_SUPPLIER /
    # SUPPLIER_WARRANTY_RETURN post no ledger entries.
    rw_claim_sources = 0
    for claim in db.scalars(
        select(RepairWarrantyClaim).where(RepairWarrantyClaim.resolution_type == "REPLACE_FROM_STOCK")
    ):
        claim_cost = ZERO
        if claim.replacement_stock_movement_id is not None:
            claim_cost = money(db.scalar(
                select(func.coalesce(func.sum(
                    FifoAllocation.allocated_quantity * FifoAllocation.allocated_unit_cost
                ), 0)).where(
                    FifoAllocation.stock_movement_id == claim.replacement_stock_movement_id,
                    FifoAllocation.allocated_unit_cost.is_not(None),
                )
            ))
        if claim_cost > ZERO or money(claim.replacement_charge) > ZERO:
            rw_claim_sources += 1
    counts["REPAIR_WARRANTY_CLAIM"] = rw_claim_sources
    return counts


def expected_totals(db, start: date, end: date) -> dict[str, Decimal]:
    sales_revenue = ZERO
    sales_cost = ZERO
    return_revenue = ZERO
    return_cost_restored = ZERO
    return_damaged_loss = ZERO
    return_charge = ZERO
    repair_revenue = ZERO
    repair_cost = ZERO
    other_income = ZERO
    expenses = ZERO
    damage_loss = ZERO
    damage_reversal = ZERO
    repair_consumable_loss = ZERO
    repair_warranty_claim_loss = ZERO
    repair_warranty_claim_revenue = ZERO
    sale_cash_all = ZERO
    sale_cash_drawer = ZERO
    repair_cash_all = ZERO
    repair_cash_drawer = ZERO
    settlement_all = ZERO
    settlement_drawer = ZERO
    other_income_cash = ZERO
    other_income_drawer = ZERO
    other_cash = ZERO
    reloads = ZERO
    refund_cash_all = ZERO
    refund_cash_drawer = ZERO
    expense_out = ZERO
    expense_drawer = ZERO
    purchase_out = ZERO

    # Sales: original rows sit on the sale's local day, while a void's reversal
    # rows sit on the day the void happened.  When both fall inside the window
    # they net to zero; a backdated void can split them across two windows.
    void_days = dict(db.execute(
        select(LedgerEntry.source_id, func.max(LedgerEntry.entry_date))
        .where(LedgerEntry.source_type == "SALE_VOID")
        .group_by(LedgerEntry.source_id)
    ).all())

    for sale in db.scalars(select(Sale).where(Sale.status.in_(("COMPLETED", "VOIDED")))):
        sale_day = on_date(sale.sale_datetime)
        void_day = void_days.get(sale.id) if sale.status == "VOIDED" else None
        sale_in_window = sale_day is not None and start <= sale_day <= end
        void_in_window = void_day is not None and start <= void_day <= end
        if not sale_in_window and not void_in_window:
            continue
        payments = list(db.scalars(select(Payment).where(Payment.sale_id == sale.id)))
        for sign, active in ((1, sale_in_window), (-1, void_in_window)):
            if not active:
                continue
            sales_revenue += sign * money(sale.grand_total)
            sales_cost += sign * money(sale.total_cost)
            for payment in payments:
                amount = money(payment.amount)
                sale_cash_all += sign * amount
                if (payment.payment_method or "").upper() == "CASH":
                    sale_cash_drawer += sign * amount

    # Returns and their damaged/good cost split.
    for ret in db.scalars(select(Return).where(
        Return.status == "COMPLETED",
        local_date(Return.return_datetime).between(start, end),
    )):
        return_charge += money(ret.return_charge)
        for line in db.scalars(select(ReturnLine).where(ReturnLine.return_id == ret.id)):
            original = db.get(SaleLine, line.original_sale_line_id)
            cost = ZERO
            if original is not None and Decimal(original.quantity or 0) > ZERO:
                cost = money(
                    _sale_line_cost(db, original) * Decimal(line.quantity or 0)
                    / Decimal(original.quantity)
                )
            return_revenue += money(line.refund_amount)
            return_cost_restored += cost
            if (line.condition or "").upper() == "DAMAGED":
                return_damaged_loss += cost

    # Refund payments actually paid in this window.
    for pay in db.scalars(select(ReturnPayment).where(
        local_date(ReturnPayment.payment_datetime).between(start, end),
    )):
        amount = money(pay.amount)
        refund_cash_all += amount
        if (pay.payment_method or "").upper() == "CASH":
            refund_cash_drawer += amount

    # Repairs: delivered revenue/cost plus cancelled-after-delivery pairs.
    for repair in db.scalars(select(Repair)):
        parts = list(db.scalars(select(RepairPart).where(RepairPart.repair_id == repair.id)))
        delivered_at = None
        cancelled_at = None
        force = False
        if repair.status in ledger.REPAIR_POSTING_STATUSES:
            delivered_at = repair.hand_over_date or on_date(repair.date_in)
            force = False
        elif repair.status == "CANCELLED":
            if getattr(repair, "is_quick_repair", False):
                delivered_at = on_date(audit_timestamp(db, "REPAIR_QUICK_CREATED", repair.id))
                cancelled_at = on_date(audit_timestamp(db, "REPAIR_QUICK_VOIDED", repair.id))
            else:
                delivered_at = on_date(audit_timestamp(db, "REPAIR_DELIVERED", repair.id))
                cancelled_at = on_date(audit_timestamp(db, "REPAIR_CANCELLED", repair.id))
            force = delivered_at is not None
        if delivered_at is None:
            continue
        revenue = repair.final_amount if repair.final_amount is not None else repair.total_amount
        cost = money(sum(
            (money(part.fifo_cost) for part in parts
             if (part.status or "").upper() == "USED" or (force and money(part.fifo_cost) > ZERO)),
            ZERO,
        ))
        if delivered_at and start <= delivered_at <= end:
            repair_revenue += money(revenue)
            repair_cost += cost
        if cancelled_at and start <= cancelled_at <= end:
            repair_revenue -= money(revenue)
            repair_cost -= cost

    for pay in db.scalars(select(RepairPayment).where(
        local_date(RepairPayment.payment_datetime).between(start, end),
    )):
        amount = money(pay.amount)
        repair_cash_all += amount
        if (pay.payment_method or "").upper() == "CASH":
            repair_cash_drawer += amount

    for settlement in db.scalars(select(CreditSettlement).where(
        local_date(CreditSettlement.settlement_datetime).between(start, end),
    )):
        amount = money(settlement.amount)
        settlement_all += amount
        if (settlement.payment_method or "").upper() == "CASH":
            settlement_drawer += amount

    for income in db.scalars(select(OtherIncome).where(
        OtherIncome.status == "APPROVED",
        OtherIncome.income_date.between(start, end),
    )):
        amount = money(income.amount)
        other_income += amount
        other_income_cash += amount
        # Chunk 43 — cash income only reaches the physical drawer when the
        # operator ticked "Deduct from Cash Drawer" (mirrors expenses).
        if (income.payment_method or "").upper() == "CASH" and getattr(income, "deduct_from_drawer", False):
            other_income_drawer += amount

    for row in db.scalars(select(OtherCashIn).where(
        local_date(OtherCashIn.transaction_datetime).between(start, end),
    )):
        other_cash += money(row.amount)

    for row in db.scalars(select(ReloadEntry).where(
        local_date(ReloadEntry.created_at).between(start, end),
    )):
        reloads += money(row.amount)

    for expense in db.scalars(select(Expense).where(
        Expense.status == "APPROVED",
        Expense.expense_date.between(start, end),
    )):
        amount = money(expense.amount)
        expenses += amount
        # Chunk 42: an approved CASH expense reduces the physical drawer only
        # when the operator ticked "Deduct from Cash Drawer".
        if (expense.payment_method or "").upper() == "CASH" and getattr(expense, "deduct_from_drawer", False):
            expense_drawer += amount
    expense_out = expenses

    for purchase in db.scalars(select(Purchase).where(
        Purchase.status == "COMPLETED",
        Purchase.purchase_date.between(start, end),
    )):
        lines = list(db.scalars(select(PurchaseLine).where(PurchaseLine.purchase_id == purchase.id)))
        if lines and all(line.unit_cost is not None for line in lines):
            purchase_out += money(sum(
                (Decimal(line.quantity) * Decimal(line.unit_cost) for line in lines), ZERO
            ))

    for rec in db.scalars(select(DamageLossRecord)):
        status = (rec.review_status or "").upper()
        prior = restock_prior_status(db, rec.id) if status == "RESTOCKED" else None
        cost = ledger._damage_loss_cost(db, rec)
        if rec.source_type != "RETURN" and (status == "APPROVED" or (status == "RESTOCKED" and prior == "APPROVED")):
            if in_range(rec.created_at, start, end):
                damage_loss += cost
        if status == "RESTOCKED" and (prior == "APPROVED" or rec.source_type == "RETURN"):
            if in_range(rec.updated_at, start, end):
                damage_reversal += cost

    # Chunk 8a — repair consumables are expensed as internal-use LOSS at attach;
    # removing one appends an EXPENSE_REVERSAL on the removal day.
    for audit in db.scalars(
        select(AuditLog)
        .where(AuditLog.action_type.in_(("REPAIR_CONSUMABLE_ADDED", "REPAIR_CONSUMABLE_REMOVED")))
        .order_by(AuditLog.timestamp, AuditLog.id)
    ):
        cost = money(_json_obj(audit.after_json).get("fifo_cost", 0))
        if cost <= ZERO or not in_range(audit.timestamp, start, end):
            continue
        if audit.action_type == "REPAIR_CONSUMABLE_ADDED":
            repair_consumable_loss += cost
        else:
            repair_consumable_loss -= cost

    # Chunk 16o Fix 4 — repair warranty claims resolved with REPLACE_FROM_STOCK.
    # Optional customer charge cash/non-cash receipt is already counted via RepairPayment.
    for claim in db.scalars(
        select(RepairWarrantyClaim).where(RepairWarrantyClaim.resolution_type == "REPLACE_FROM_STOCK")
    ):
        when = claim.resolved_at or claim.decided_at or claim.updated_at
        if not in_range(when, start, end):
            continue
        if claim.replacement_stock_movement_id is not None:
            claim_cost = money(db.scalar(
                select(func.coalesce(func.sum(
                    FifoAllocation.allocated_quantity * FifoAllocation.allocated_unit_cost
                ), 0)).where(
                    FifoAllocation.stock_movement_id == claim.replacement_stock_movement_id,
                    FifoAllocation.allocated_unit_cost.is_not(None),
                )
            ))
            repair_warranty_claim_loss += claim_cost
        repair_warranty_claim_revenue += money(claim.replacement_charge)

    profit = (
        sales_revenue - sales_cost
        - return_revenue + return_cost_restored - return_damaged_loss
        + repair_revenue - repair_cost
        + other_income + return_charge
        - expenses - damage_loss + damage_reversal
        - repair_consumable_loss
        + repair_warranty_claim_revenue - repair_warranty_claim_loss
    )
    cash_in_hands = (
        sale_cash_all + repair_cash_all + settlement_all
        + other_income_cash + other_cash
        - refund_cash_all - expense_out - purchase_out
    )
    cash_drawer = (
        sale_cash_drawer + repair_cash_drawer + settlement_drawer
        + other_income_drawer + other_cash + reloads
        - refund_cash_drawer - expense_drawer
    )
    return {
        "profit": money(profit),
        "cash_in_hands": money(cash_in_hands),
        "cash_drawer": money(cash_drawer),
    }


def ledger_expected(db, start: date, end: date) -> dict[str, Decimal]:
    totals = ledger_totals(db, start, end)
    # ``ledger_totals`` already signs OUT rows negative, so a bucket is just the
    # sum of its movement kinds.
    profit = sum(
        (totals[kind] for kind in (
            "REVENUE", "COGS", "EXPENSE", "LOSS", "OTHER_INCOME",
            "RETURN_CHARGE_INCOME", "REVENUE_REVERSAL", "COGS_REVERSAL",
            "EXPENSE_REVERSAL",
        )),
        ZERO,
    )
    cash = sum(
        (totals[kind] for kind in ("CASH_IN", "CASH_OUT", "NON_CASH_IN", "NON_CASH_OUT")),
        ZERO,
    )
    drawer = sum((totals[kind] for kind in ("DRAWER_IN", "DRAWER_OUT", "RELOAD_IN")), ZERO)
    return {
        "profit": money(profit),
        "cash_in_hands": money(cash),
        "cash_drawer": money(drawer),
    }


def fmt(value: Decimal) -> str:
    return f"{value:,.2f}"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Reconcile ledger_entries with source tables")
    parser.add_argument("--verbose", action="store_true")
    args = parser.parse_args(argv)

    factory = get_session_factory()
    db = factory()
    failures = 0
    try:
        print_target("reconcile_ledger.py", str(settings.database_url))
        print("LEDGER RECONCILIATION")
        print("=" * 60)
        expected_src = expected_counts(db)
        actual_src = ledger_sources(db)
        for source in sorted(set(expected_src) | set(actual_src)):
            exp = expected_src.get(source, 0)
            act = actual_src.get(source, 0)
            if source == ledger.ADJUSTMENT_SOURCE_TYPE:
                # Append-only corrections have no operational source table, so
                # there is nothing to count them against. Their amounts are
                # still part of every profit/cash total below.
                print(f"Source: {source:<20} derived adjustment rows={act:<5} OK")
                continue
            ok = exp == act
            failures += 0 if ok else 1
            print(f"Source: {source:<20} expected={exp:<5} actual={act:<5} {'OK' if ok else 'FAIL'}")

        latest = db.scalar(select(func.max(LedgerEntry.entry_date))) or today_local()
        earliest = db.scalar(select(func.min(LedgerEntry.entry_date))) or latest
        today = today_local()
        windows = [
            (f"ALL TIME ({earliest}..{max(latest, today)})", earliest, max(latest, today)),
            ("LAST 30 DAYS", today - timedelta(days=29), today),
            ("LAST 7 DAYS", today - timedelta(days=6), today),
            ("TODAY", today, today),
        ]
        for label, start, end in windows:
            expected = expected_totals(db, start, end)
            actual = ledger_expected(db, start, end)
            print("-" * 60)
            print(f"{label} ({start}..{end})")
            for key in ("profit", "cash_in_hands", "cash_drawer"):
                exp = expected[key]
                act = actual[key]
                diff = money(act - exp)
                ok = abs(diff) <= TOLERANCE
                failures += 0 if ok else 1
                print(
                    f"  {key.replace('_', ' ').title():<16} expected={fmt(exp):>15} "
                    f"actual={fmt(act):>15} diff={fmt(diff):>12} {'OK' if ok else 'FAIL'}"
                )
    except Exception as exc:  # noqa: BLE001 - operator-facing script
        print(f"Reconciliation could not run: {exc}", file=sys.stderr)
        return 2
    finally:
        db.close()

    print("=" * 60)
    if failures:
        print(f"RESULT: FAIL ({failures} mismatch{'es' if failures != 1 else ''})")
        return 1
    print("RESULT: CLEAN")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
