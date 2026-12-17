"""Pydantic schemas for held bills (Chunk 9)."""
from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, Field

HeldBillType = Literal['SALE', 'PURCHASE']


class HeldBillCreateIn(BaseModel):
    hold_type: HeldBillType
    label: str | None = Field(default=None, max_length=120)
    payload: dict[str, Any]
    item_count: int = Field(ge=0)
    total_amount: Decimal | None = Field(default=None, ge=0)


class HeldBillUpdateIn(BaseModel):
    label: str | None = Field(default=None, max_length=120)
    payload: dict[str, Any] | None = None
    item_count: int | None = Field(default=None, ge=0)
    total_amount: Decimal | None = Field(default=None, ge=0)
    version: int = Field(ge=1)


class HeldBillSummary(BaseModel):
    id: UUID
    hold_type: HeldBillType
    label: str | None = None
    item_count: int
    total_amount: Decimal | None = None
    created_at: datetime
    updated_at: datetime
    cashier_id: UUID
    cashier_name: str


class HeldBillOut(HeldBillSummary):
    branch_id: UUID
    version: int
    payload: dict[str, Any]


class HeldBillDeleteOut(BaseModel):
    deleted: bool
    id: UUID


class HeldBillCleanupIn(BaseModel):
    older_than_days: int = Field(ge=1, le=3650)


class HeldBillCleanupOut(BaseModel):
    deleted: int
    older_than_days: int
