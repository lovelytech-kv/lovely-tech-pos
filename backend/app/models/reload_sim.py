"""Chunk 7a - Reload & SIM tables.

These tables are intentionally separate from the POS ledger.  They never
create ``ledger_entries``; Day End ``expected_cash`` queries them directly so
POS profit / cash flow / cash-in-hands reports stay untouched.
"""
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
    Integer,
    Numeric,
    String,
    Text,
    Uuid,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.session import Base
from app.models.common import TimestampMixin, UUIDPrimaryKeyMixin, VersionMixin


class ReloadSimBrand(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """Shared brand catalogue for reload and SIM (Dialog, Mobitel, ...)."""

    __tablename__ = "reload_sim_brands"

    name: Mapped[str] = mapped_column(String(100), nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    reload_profit_percent: Mapped[Decimal | None] = mapped_column(Numeric(5, 2))

    __table_args__ = (
        CheckConstraint(
            "reload_profit_percent IS NULL OR "
            "(reload_profit_percent >= 0 AND reload_profit_percent <= 100)",
            name="ck_reload_sim_brands_profit_percent",
        ),
        Index("uq_reload_sim_brands_lower_name", func.lower(name), unique=True),
    )


class ReloadTopup(UUIDPrimaryKeyMixin, TimestampMixin, VersionMixin, Base):
    """Agent wallet top-up (per transaction)."""

    __tablename__ = "reload_topups"

    branch_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("branches.id", ondelete="RESTRICT"), nullable=False
    )
    brand_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("reload_sim_brands.id", ondelete="RESTRICT"), nullable=False
    )
    amount: Mapped[Decimal] = mapped_column(Numeric(18, 2), nullable=False)
    source: Mapped[str] = mapped_column(String(10), nullable=False)
    business_date: Mapped[date] = mapped_column(Date, nullable=False)
    notes: Mapped[str | None] = mapped_column(Text)
    created_by: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("users.id", ondelete="RESTRICT"), nullable=False
    )
    updated_by: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("users.id", ondelete="RESTRICT")
    )

    brand = relationship("ReloadSimBrand")

    __table_args__ = (
        CheckConstraint("amount > 0", name="ck_reload_topups_amount_positive"),
        CheckConstraint("source IN ('DRAWER','OWNER')", name="ck_reload_topups_source"),
        Index("ix_reload_topups_branch_date", "branch_id", "business_date"),
        Index("ix_reload_topups_brand", "brand_id"),
    )


class ReloadCustomerSale(UUIDPrimaryKeyMixin, TimestampMixin, VersionMixin, Base):
    """Day-end customer reload sales totals (one row per brand/payment/day)."""

    __tablename__ = "reload_customer_sales"

    branch_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("branches.id", ondelete="RESTRICT"), nullable=False
    )
    brand_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("reload_sim_brands.id", ondelete="RESTRICT"), nullable=False
    )
    payment_method: Mapped[str] = mapped_column(String(20), nullable=False)
    amount: Mapped[Decimal] = mapped_column(Numeric(18, 2), nullable=False)
    business_date: Mapped[date] = mapped_column(Date, nullable=False)
    notes: Mapped[str | None] = mapped_column(Text)
    created_by: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("users.id", ondelete="RESTRICT"), nullable=False
    )
    updated_by: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("users.id", ondelete="RESTRICT")
    )

    brand = relationship("ReloadSimBrand")

    __table_args__ = (
        CheckConstraint("amount > 0", name="ck_reload_customer_sales_amount_positive"),
        CheckConstraint(
            "payment_method IN ('CASH','ONLINE')",
            name="ck_reload_customer_sales_payment_method",
        ),
        Index(
            "uq_reload_customer_sales_branch_brand_payment_date",
            "branch_id",
            "brand_id",
            "payment_method",
            "business_date",
            unique=True,
        ),
        Index("ix_reload_customer_sales_branch_date", "branch_id", "business_date"),
        Index("ix_reload_customer_sales_brand", "brand_id"),
    )


class SimBuy(UUIDPrimaryKeyMixin, TimestampMixin, VersionMixin, Base):
    """SIM purchase per transaction."""

    __tablename__ = "sim_buys"

    branch_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("branches.id", ondelete="RESTRICT"), nullable=False
    )
    brand_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("reload_sim_brands.id", ondelete="RESTRICT"), nullable=False
    )
    unit_buy_price: Mapped[Decimal] = mapped_column(Numeric(18, 2), nullable=False)
    quantity: Mapped[int] = mapped_column(Integer, nullable=False)
    total_cost: Mapped[Decimal] = mapped_column(Numeric(18, 2), nullable=False)
    drawer_effect: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    business_date: Mapped[date] = mapped_column(Date, nullable=False)
    notes: Mapped[str | None] = mapped_column(Text)
    created_by: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("users.id", ondelete="RESTRICT"), nullable=False
    )
    updated_by: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("users.id", ondelete="RESTRICT")
    )

    brand = relationship("ReloadSimBrand")

    __table_args__ = (
        CheckConstraint("unit_buy_price > 0", name="ck_sim_buys_unit_price_positive"),
        CheckConstraint("quantity > 0", name="ck_sim_buys_quantity_positive"),
        CheckConstraint("total_cost > 0", name="ck_sim_buys_total_cost_positive"),
        Index("ix_sim_buys_branch_brand_date", "branch_id", "brand_id", "business_date"),
        Index("ix_sim_buys_brand", "brand_id"),
    )


class SimSale(UUIDPrimaryKeyMixin, TimestampMixin, VersionMixin, Base):
    """SIM sale per transaction."""

    __tablename__ = "sim_sales"

    branch_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("branches.id", ondelete="RESTRICT"), nullable=False
    )
    brand_id: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("reload_sim_brands.id", ondelete="RESTRICT"), nullable=False
    )
    unit_sale_price: Mapped[Decimal] = mapped_column(Numeric(18, 2), nullable=False)
    quantity: Mapped[int] = mapped_column(Integer, nullable=False)
    total_amount: Mapped[Decimal] = mapped_column(Numeric(18, 2), nullable=False)
    payment_method: Mapped[str] = mapped_column(String(20), nullable=False)
    business_date: Mapped[date] = mapped_column(Date, nullable=False)
    notes: Mapped[str | None] = mapped_column(Text)
    created_by: Mapped[uuid.UUID] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("users.id", ondelete="RESTRICT"), nullable=False
    )
    updated_by: Mapped[uuid.UUID | None] = mapped_column(
        Uuid(as_uuid=True), ForeignKey("users.id", ondelete="RESTRICT")
    )

    brand = relationship("ReloadSimBrand")

    __table_args__ = (
        CheckConstraint("unit_sale_price > 0", name="ck_sim_sales_unit_price_positive"),
        CheckConstraint("quantity > 0", name="ck_sim_sales_quantity_positive"),
        CheckConstraint("total_amount > 0", name="ck_sim_sales_total_amount_positive"),
        CheckConstraint(
            "payment_method IN ('CASH','ONLINE')",
            name="ck_sim_sales_payment_method",
        ),
        Index("ix_sim_sales_branch_brand_date", "branch_id", "brand_id", "business_date"),
        Index("ix_sim_sales_brand", "brand_id"),
    )
