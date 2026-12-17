"""Chunk 8b — profit separation report schemas.

Money values are emitted as string-typed decimals (two decimal places) so
callers never lose exactness to floating point conversion.
"""
from __future__ import annotations

from datetime import date

from pydantic import BaseModel, field_validator


class ProfitSeparationIn(BaseModel):
    date_from: date | None = None
    date_to: date | None = None

    @field_validator("date_from", "date_to", mode="before")
    @classmethod
    def _blank_to_none(cls, value):
        if isinstance(value, str) and not value.strip():
            return None
        return value


class ProfitSectionOut(BaseModel):
    revenue: str
    cost: str
    profit: str
    line_count: int


class ProfitRepairOut(BaseModel):
    revenue: str
    parts_cost: str
    consumables_cost: str
    profit: str
    repair_count: int


class ProfitConsumablesOut(BaseModel):
    cost: str
    attach_count: int


class ProfitDamageLossOut(BaseModel):
    cost: str
    record_count: int


class ProfitTotalOut(BaseModel):
    revenue: str
    cost: str
    profit: str


class ProfitSeparationOut(BaseModel):
    date_from: date
    date_to: date
    accessories: ProfitSectionOut
    phones: ProfitSectionOut
    repair: ProfitRepairOut
    consumables: ProfitConsumablesOut
    damage_loss: ProfitDamageLossOut
    total: ProfitTotalOut
