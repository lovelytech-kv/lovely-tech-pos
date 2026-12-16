"""Ledger-backed report aggregation (Chunk 17b).

One grouped read over ``ledger_entries`` produces every report bucket. This is
the single source of truth for the Profit, Cash Flow, Cash In Hands and Cash
Drawer reports (API and PDF/Excel export alike). It is pure read logic: no
writes, no commits.

``entry_date`` is the shop-local business date (Asia/Colombo), so callers pass
local dates and never UTC dates.
"""
from __future__ import annotations

from collections import defaultdict
from datetime import date, timedelta
from decimal import Decimal, ROUND_HALF_UP

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models.ledger import LedgerEntry
from app.schemas.ledger import (
    CashDrawerBreakdown,
    CashDrawerDaily,
    CashDrawerOut,
    CashFlowBucket,
    CashFlowOut,
    CashInHandsBreakdown,
    CashInHandsOut,
    DailyAmount,
    LedgerSummaryOut,
    ProfitBreakdown,
    ProfitOut,
)

CENT = Decimal("0.01")
ZERO = Decimal("0")
MAX_RANGE_DAYS = 366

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


def money(value) -> Decimal:
    return Decimal(value or 0).quantize(CENT, rounding=ROUND_HALF_UP)


def _bucket(inflow: Decimal = ZERO, outflow: Decimal = ZERO) -> CashFlowBucket:
    inflow = money(inflow)
    outflow = money(outflow)
    return CashFlowBucket(inflow=inflow, outflow=outflow, net=inflow - outflow)


def build_summary(db: Session, *, branch_id, date_from: date, date_to: date) -> LedgerSummaryOut:
    if date_to < date_from:
        raise ValueError("End date cannot be before start date")
    if (date_to - date_from).days + 1 > MAX_RANGE_DAYS:
        raise ValueError(f"Date range cannot exceed {MAX_RANGE_DAYS} days")

    rows = db.execute(
        select(
            LedgerEntry.entry_date,
            LedgerEntry.source_type,
            LedgerEntry.movement_kind,
            LedgerEntry.direction,
            LedgerEntry.payment_method,
            func.sum(LedgerEntry.amount),
        )
        .where(
            LedgerEntry.branch_id == branch_id,
            LedgerEntry.entry_date.between(date_from, date_to),
        )
        .group_by(
            LedgerEntry.entry_date,
            LedgerEntry.source_type,
            LedgerEntry.movement_kind,
            LedgerEntry.direction,
            LedgerEntry.payment_method,
        )
    ).all()

    totals: dict[str, Decimal] = defaultdict(lambda: ZERO)
    profit_by_day: dict[date, Decimal] = defaultdict(lambda: ZERO)
    cash_by_day: dict[date, Decimal] = defaultdict(lambda: ZERO)
    drawer_in_by_day: dict[date, Decimal] = defaultdict(lambda: ZERO)
    drawer_out_by_day: dict[date, Decimal] = defaultdict(lambda: ZERO)
    reload_by_day: dict[date, Decimal] = defaultdict(lambda: ZERO)
    cash_flow = {
        "cash": {"in": ZERO, "out": ZERO},
        "card": {"in": ZERO, "out": ZERO},
        "online": {"in": ZERO, "out": ZERO},
    }
    # Purchases have no payment method (Requirements 08/11). They belong in
    # Cash In Hands and the overall total, but not in Cash/Card/Online.
    unknown_flow = {"in": ZERO, "out": ZERO}

    for entry_date, source_type, kind, direction, method, amount in rows:
        value = money(amount)
        signed = value if direction == "IN" else -value
        totals[kind] += signed

        # Daily buckets are signed: IN adds, OUT subtracts.
        if kind in PROFIT_KINDS:
            profit_by_day[entry_date] += signed
        if kind in CASH_IN_HANDS_KINDS:
            cash_by_day[entry_date] += signed
        if kind == "DRAWER_IN":
            drawer_in_by_day[entry_date] += value
        elif kind == "DRAWER_OUT":
            drawer_out_by_day[entry_date] -= value
        elif kind == "RELOAD_IN":
            reload_by_day[entry_date] += value

        # Cash flow is by payment method. Drawer rows are deliberately excluded:
        # they are the physical-drawer view, not customer money in/out.
        if kind in {"CASH_IN", "CASH_OUT", "NON_CASH_IN", "NON_CASH_OUT"}:
            method_key = (method or "").strip().upper()
            side = "in" if kind in {"CASH_IN", "NON_CASH_IN"} else "out"
            if source_type == "PURCHASE":
                unknown_flow[side] += value
            elif method_key == "CASH":
                cash_flow["cash"][side] += value
            elif method_key == "CARD":
                cash_flow["card"][side] += value
            elif method_key == "ONLINE":
                cash_flow["online"][side] += value
            else:
                unknown_flow[side] += value

    revenue = money(totals["REVENUE"])
    other_income = money(totals["OTHER_INCOME"])
    return_charge = money(totals["RETURN_CHARGE_INCOME"])
    cogs_reversal = money(totals["COGS_REVERSAL"])
    expense_reversal = money(totals["EXPENSE_REVERSAL"])
    # OUT kinds carry their sign in ``totals``; expose positive magnitudes so
    # the breakdown keeps the documented "negative line" presentation.
    cogs = money(-totals["COGS"])
    expenses = money(-totals["EXPENSE"])
    losses = money(-totals["LOSS"])
    revenue_reversal = money(-totals["REVENUE_REVERSAL"])

    profit = sum((totals[kind] for kind in PROFIT_KINDS), ZERO)

    cash_in = money(totals["CASH_IN"])
    non_cash_in = money(totals["NON_CASH_IN"])
    cash_out = money(-totals["CASH_OUT"])
    non_cash_out = money(-totals["NON_CASH_OUT"])
    cash_in_hands = sum((totals[kind] for kind in CASH_IN_HANDS_KINDS), ZERO)

    drawer_in = money(totals["DRAWER_IN"])
    drawer_out = money(-totals["DRAWER_OUT"])
    reload_in = money(totals["RELOAD_IN"])
    cash_drawer = sum((totals[kind] for kind in CASH_DRAWER_KINDS), ZERO)

    def every_day(values: dict[date, Decimal]) -> list[DailyAmount]:
        """One point per day in the requested range (zero-filled)."""
        days = (date_to - date_from).days + 1
        return [
            DailyAmount(
                date=day,
                amount=money(values.get(day, ZERO)),
            )
            for day in (date_from + timedelta(days=offset) for offset in range(days))
        ]

    drawer_days = sorted(set(drawer_in_by_day) | set(drawer_out_by_day) | set(reload_by_day))
    drawer_by_day = [
        CashDrawerDaily(
            date=day,
            amount=money(
                drawer_in_by_day.get(day, ZERO)
                + drawer_out_by_day.get(day, ZERO)
                + reload_by_day.get(day, ZERO)
            ),
            inflow=money(drawer_in_by_day.get(day, ZERO)),
            outflow=money(drawer_out_by_day.get(day, ZERO)),
            reload=money(reload_by_day.get(day, ZERO)),
        )
        for day in drawer_days
    ]

    cash_bucket = _bucket(cash_flow["cash"]["in"], cash_flow["cash"]["out"])
    card_bucket = _bucket(cash_flow["card"]["in"], cash_flow["card"]["out"])
    online_bucket = _bucket(cash_flow["online"]["in"], cash_flow["online"]["out"])
    total_bucket = _bucket(
        cash_flow["cash"]["in"] + cash_flow["card"]["in"] + cash_flow["online"]["in"] + unknown_flow["in"],
        cash_flow["cash"]["out"] + cash_flow["card"]["out"] + cash_flow["online"]["out"] + unknown_flow["out"],
    )

    return LedgerSummaryOut(
        date_from=date_from,
        date_to=date_to,
        profit=ProfitOut(
            amount=money(profit),
            breakdown=ProfitBreakdown(
                revenue=revenue,
                cogs=-cogs,
                expenses=-expenses,
                losses=-losses,
                other_income=other_income,
                return_charge_income=return_charge,
                revenue_reversal=-revenue_reversal,
                cogs_reversal=cogs_reversal,
                expense_reversal=expense_reversal,
            ),
            by_day=every_day(profit_by_day),
        ),
        cash_in_hands=CashInHandsOut(
            amount=money(cash_in_hands),
            breakdown=CashInHandsBreakdown(
                cash_in=cash_in,
                non_cash_in=non_cash_in,
                cash_out=-cash_out,
                non_cash_out=-non_cash_out,
            ),
            by_day=every_day(cash_by_day),
        ),
        cash_drawer=CashDrawerOut(
            amount=money(cash_drawer),
            breakdown=CashDrawerBreakdown(
                drawer_in=drawer_in,
                drawer_out=-drawer_out,
                reload_in=reload_in,
            ),
            by_day=drawer_by_day,
        ),
        cash_flow=CashFlowOut(
            cash=cash_bucket,
            card=card_bucket,
            online=online_bucket,
            total=total_bucket,
        ),
    )
