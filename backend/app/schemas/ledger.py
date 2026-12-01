"""Response models for the read-only ledger summary (Chunk 17b).

The endpoint is additive: every field from Chunk 17a is preserved. Amounts are
emitted as JSON numbers (not strings) so the existing report UI keeps the same
value handling, while the Decimal math stays exact on the server.
"""
from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, PlainSerializer

Money = Annotated[Decimal, PlainSerializer(lambda value: float(value), return_type=float, when_used="json")]


class DailyAmount(BaseModel):
    date: date
    amount: Money


class ProfitBreakdown(BaseModel):
    revenue: Money
    cogs: Money
    expenses: Money
    losses: Money
    other_income: Money
    return_charge_income: Money
    revenue_reversal: Money
    cogs_reversal: Money
    expense_reversal: Money


class ProfitOut(BaseModel):
    amount: Money
    breakdown: ProfitBreakdown
    by_day: list[DailyAmount]


class CashInHandsBreakdown(BaseModel):
    cash_in: Money
    non_cash_in: Money
    cash_out: Money
    non_cash_out: Money


class CashInHandsOut(BaseModel):
    amount: Money
    breakdown: CashInHandsBreakdown
    by_day: list[DailyAmount]


class CashDrawerBreakdown(BaseModel):
    drawer_in: Money
    drawer_out: Money
    reload_in: Money


class CashDrawerDaily(BaseModel):
    """One active drawer day. Sparse by design (existing 17a shape plus split)."""

    date: date
    amount: Money
    inflow: Money
    outflow: Money
    reload: Money


class CashDrawerOut(BaseModel):
    amount: Money
    breakdown: CashDrawerBreakdown
    by_day: list[CashDrawerDaily]


class CashFlowBucket(BaseModel):
    """One payment method. ``in``/``out`` are Python keywords, hence aliases."""

    model_config = ConfigDict(populate_by_name=True)

    inflow: Money = Field(alias="in", serialization_alias="in")
    outflow: Money = Field(alias="out", serialization_alias="out")
    net: Money


class CashFlowOut(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    cash: CashFlowBucket
    card: CashFlowBucket
    online: CashFlowBucket
    total: CashFlowBucket


class LedgerSummaryOut(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    date_from: date = Field(alias="from", serialization_alias="from")
    date_to: date = Field(alias="to", serialization_alias="to")
    profit: ProfitOut
    cash_in_hands: CashInHandsOut
    cash_drawer: CashDrawerOut
    cash_flow: CashFlowOut


class DrawerDayOut(BaseModel):
    """One business day for the Cash Drawer report (opening + day-end state)."""

    business_date: date
    status: str
    opening_cash: Money
    expected_cash: Money | None
    actual_cash: Money | None
    difference: Money | None
    reload_total: Money | None
    reason: str | None
