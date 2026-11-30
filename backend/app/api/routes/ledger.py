"""Read-only ledger summary for the Profit / Cash reports (Chunk 17a).

This endpoint only reads aggregated ledger rows. It never writes, audits, or
mutates anything. Money is always reported from immutable movement rows, so a
report can be re-run later and produce exactly the same numbers.
"""
from __future__ import annotations

from collections import defaultdict
from datetime import date
from decimal import Decimal, ROUND_HALF_UP

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.api.deps import db_session, require_permission
from app.models.ledger import LedgerEntry
from app.models.master import User

router = APIRouter(prefix="/ledger", tags=["ledger"])

CENT = Decimal("0.01")


def _money(value) -> Decimal:
    return Decimal(value or 0).quantize(CENT, rounding=ROUND_HALF_UP)


@router.get("/summary")
def ledger_summary(
    date_from: date = Query(alias="from"),
    date_to: date = Query(alias="to"),
    user: User = Depends(require_permission("ADMIN_PANEL")),
    db: Session = Depends(db_session),
):
    if user.role.code.upper() != "ADMIN":
        raise HTTPException(403, "Ledger summary is Admin-only")
    if date_to < date_from:
        raise HTTPException(400, "End date cannot be before start date")

    totals: dict[str, Decimal] = defaultdict(lambda: Decimal("0"))
    for kind, direction, amount in db.execute(
        select(LedgerEntry.movement_kind, LedgerEntry.direction, func.sum(LedgerEntry.amount))
        .where(
            LedgerEntry.branch_id == user.branch_id,
            LedgerEntry.entry_date.between(date_from, date_to),
        )
        .group_by(LedgerEntry.movement_kind, LedgerEntry.direction)
    ).all():
        totals[kind] += _money(amount) if direction == "IN" else _money(amount)

    revenue = _money(totals["REVENUE"])
    other_income = _money(totals["OTHER_INCOME"])
    return_charge = _money(totals["RETURN_CHARGE_INCOME"])
    cogs_reversal = _money(totals["COGS_REVERSAL"])
    expense_reversal = _money(totals["EXPENSE_REVERSAL"])
    cogs = _money(totals["COGS"])
    expenses = _money(totals["EXPENSE"])
    losses = _money(totals["LOSS"])
    revenue_reversal = _money(totals["REVENUE_REVERSAL"])

    profit = (
        revenue + other_income + return_charge + cogs_reversal + expense_reversal
        - cogs - expenses - losses - revenue_reversal
    )

    cash_in = _money(totals["CASH_IN"])
    non_cash_in = _money(totals["NON_CASH_IN"])
    cash_out = _money(totals["CASH_OUT"])
    non_cash_out = _money(totals["NON_CASH_OUT"])
    cash_in_hands = cash_in + non_cash_in - cash_out - non_cash_out

    drawer_in = _money(totals["DRAWER_IN"])
    drawer_out = _money(totals["DRAWER_OUT"])
    reload_in = _money(totals["RELOAD_IN"])
    cash_drawer = drawer_in + reload_in - drawer_out

    by_day = []
    for entry_date, amount, direction in db.execute(
        select(LedgerEntry.entry_date, func.sum(LedgerEntry.amount), LedgerEntry.direction)
        .where(
            LedgerEntry.branch_id == user.branch_id,
            LedgerEntry.entry_date.between(date_from, date_to),
            LedgerEntry.movement_kind.in_(("DRAWER_IN", "DRAWER_OUT", "RELOAD_IN")),
        )
        .group_by(LedgerEntry.entry_date, LedgerEntry.direction)
        .order_by(LedgerEntry.entry_date)
    ).all():
        signed = _money(amount) if direction == "IN" else -_money(amount)
        by_day.append({"date": entry_date, "net": signed})

    daily: dict[date, Decimal] = defaultdict(lambda: Decimal("0"))
    for row in by_day:
        daily[row["date"]] += row["net"]

    return {
        "from": date_from,
        "to": date_to,
        "profit": {
            "amount": _money(profit),
            "breakdown": {
                "revenue": revenue,
                "cogs": -cogs,
                "expenses": -expenses,
                "losses": -losses,
                "other_income": other_income,
                "return_charge_income": return_charge,
                "revenue_reversal": -revenue_reversal,
                "cogs_reversal": cogs_reversal,
                "expense_reversal": expense_reversal,
            },
        },
        "cash_in_hands": {
            "amount": _money(cash_in_hands),
            "breakdown": {
                "cash_in": cash_in,
                "non_cash_in": non_cash_in,
                "cash_out": -cash_out,
                "non_cash_out": -non_cash_out,
            },
        },
        "cash_drawer": {
            "amount": _money(cash_drawer),
            "breakdown": {
                "drawer_in": drawer_in,
                "drawer_out": -drawer_out,
                "reload_in": reload_in,
            },
            "by_day": [{"date": d, "amount": _money(v)} for d, v in sorted(daily.items())],
        },
    }
