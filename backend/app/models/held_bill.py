"""Held bills - parked POS sale and purchase entry state (Chunk 9).

Held bills are pure storage.  Creating, updating, resuming or deleting a hold
never touches stock, FIFO lots, ledger entries, sales or purchases.  The
``payload`` column is JSONB and is stored verbatim so new cart/entry fields do
not require a future schema migration; the backend only enforces the minimal
top-level contract documented in migration ``0072_held_bills``.
"""
from __future__ import annotations

import uuid
from datetime import datetime
from decimal import Decimal

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Index, Integer, Numeric, String, Uuid, func, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.session import Base
from app.models.common import UUIDPrimaryKeyMixin


class HeldBill(UUIDPrimaryKeyMixin, Base):
    __tablename__ = 'held_bills'

    branch_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey('branches.id', ondelete='RESTRICT'), nullable=False
    )
    cashier_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey('users.id', ondelete='RESTRICT'), nullable=False
    )
    hold_type: Mapped[str] = mapped_column(String(10), nullable=False)
    label: Mapped[str | None] = mapped_column(String(120))
    payload: Mapped[dict] = mapped_column(JSONB, nullable=False)
    item_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default='0')
    total_amount: Mapped[Decimal | None] = mapped_column(Numeric(18, 2))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default='1')

    __table_args__ = (
        CheckConstraint("hold_type IN ('SALE', 'PURCHASE')", name='ck_held_bills_hold_type'),
        CheckConstraint('item_count >= 0', name='ck_held_bills_item_count_nonnegative'),
        CheckConstraint(
            'total_amount IS NULL OR total_amount >= 0',
            name='ck_held_bills_total_amount_nonnegative',
        ),
        Index(
            'ix_held_bills_branch_cashier_type_created',
            'branch_id',
            'cashier_id',
            'hold_type',
            text('created_at DESC'),
        ),
    )
