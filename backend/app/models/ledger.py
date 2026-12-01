from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Numeric,
    String,
    Text,
    Uuid,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.session import Base


class LedgerEntry(Base):
    """Append-only financial movement row.

    The service layer only ever INSERTs these rows. There is deliberately no
    update/delete path anywhere in the application. Corrections are represented
    by new rows with ``is_reversal=True``; the source rows are kept forever so
    profit, cash-in-hands and drawer reports remain auditable.

    ``amount`` is always positive. ``direction`` gives the sign (IN/OUT) and
    ``movement_kind`` decides which report bucket the row belongs to.
    """

    __tablename__ = "ledger_entries"

    id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), primary_key=True, default=uuid.uuid4, server_default=text("gen_random_uuid()")
    )
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    entry_date: Mapped[date] = mapped_column(Date, nullable=False)
    branch_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("branches.id", ondelete="RESTRICT"), nullable=False
    )
    source_type: Mapped[str] = mapped_column(String(32), nullable=False)
    source_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), nullable=False)
    source_ref: Mapped[str | None] = mapped_column(String(64))
    movement_kind: Mapped[str] = mapped_column(String(32), nullable=False)
    payment_method: Mapped[str | None] = mapped_column(String(16))
    amount: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False)
    direction: Mapped[str] = mapped_column(String(4), nullable=False)
    is_reversal: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    backfilled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    notes: Mapped[str | None] = mapped_column(Text)
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("users.id", ondelete="RESTRICT")
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=text("NOW()")
    )

    __table_args__ = (
        CheckConstraint("amount > 0", name="ck_ledger_entries_amount_positive"),
        CheckConstraint("direction IN ('IN','OUT')", name="ck_ledger_entries_direction"),
        Index("ix_ledger_entries_entry_date", "entry_date"),
        Index("ix_ledger_entries_branch_id", "branch_id"),
        Index("ix_ledger_entries_source", "source_type", "source_id"),
        Index("ix_ledger_entries_movement_kind", "movement_kind"),
        # Expression index: NULL payment_method is normalised to 'NONE' so a
        # source can never post the same movement twice, even for rows without
        # a payment method (profit rows, drawer rows, reload, etc.).
        Index(
            "uq_ledger_entries_source",
            "source_type",
            "source_id",
            "movement_kind",
            text("COALESCE(payment_method, 'NONE')"),
            "is_reversal",
            unique=True,
        ),
    )
