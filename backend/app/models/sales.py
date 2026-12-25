from __future__ import annotations
import uuid
from datetime import date, datetime, timezone
from decimal import Decimal
from sqlalchemy import Boolean, CheckConstraint, Date, DateTime, ForeignKey, Index, Integer, Numeric, String, Text, Uuid, func, text
from sqlalchemy.orm import Mapped, mapped_column, relationship
from app.db.session import Base
from app.models.common import UUIDPrimaryKeyMixin, TimestampMixin, VersionMixin

class Customer(UUIDPrimaryKeyMixin, TimestampMixin, VersionMixin, Base):
    __tablename__ = "customers"
    name: Mapped[str | None] = mapped_column(String(150))
    contact_no: Mapped[str | None] = mapped_column(String(50))
    contact_no_normalized: Mapped[str | None] = mapped_column(String(50))
    notes: Mapped[str | None] = mapped_column(Text)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    __table_args__ = (
        Index("ix_customers_contact", "contact_no"),
        Index("ix_customers_contact_normalized", "contact_no_normalized"),
    )

class Sale(UUIDPrimaryKeyMixin, TimestampMixin, VersionMixin, Base):
    __tablename__ = "sales"
    branch_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("branches.id", ondelete="RESTRICT"), nullable=False)
    invoice_no: Mapped[str] = mapped_column(String(40), unique=True, nullable=False)
    customer_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), ForeignKey("customers.id", ondelete="RESTRICT"))
    sale_datetime: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    cashier_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("users.id", ondelete="RESTRICT"), nullable=False)
    document_type: Mapped[str] = mapped_column(String(30), nullable=False)
    manual_invoice_ref: Mapped[str | None] = mapped_column(String(100))
    subtotal: Mapped[Decimal] = mapped_column(Numeric(18,2), nullable=False)
    discount_total: Mapped[Decimal] = mapped_column(Numeric(18,2), nullable=False)
    grand_total: Mapped[Decimal] = mapped_column(Numeric(18,2), nullable=False)
    total_cost: Mapped[Decimal] = mapped_column(Numeric(18,2), nullable=False, default=0)
    status: Mapped[str] = mapped_column(String(30), nullable=False, default="DRAFT")
    void_reason: Mapped[str | None] = mapped_column(Text)
    branch = relationship("Branch")
    customer = relationship("Customer")
    __table_args__ = (
        Index("ix_sales_branch_datetime", "branch_id", "sale_datetime"),
        Index("ix_sales_manual_ref", "manual_invoice_ref"),
    )

class SaleLine(UUIDPrimaryKeyMixin, TimestampMixin, VersionMixin, Base):
    __tablename__ = "sale_lines"
    sale_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("sales.id", ondelete="RESTRICT"), nullable=False)
    item_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("items.id", ondelete="RESTRICT"), nullable=False)
    serialized_unit_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), ForeignKey("serialized_units.id", ondelete="RESTRICT"))
    quantity: Mapped[Decimal] = mapped_column(Numeric(18,3), nullable=False)
    unit_price: Mapped[Decimal] = mapped_column(Numeric(18,2), nullable=False)
    discount: Mapped[Decimal] = mapped_column(Numeric(18,2), nullable=False)
    final_total: Mapped[Decimal] = mapped_column(Numeric(18,2), nullable=False)
    __table_args__ = (Index("ix_sale_lines_item", "item_id"),)

class Payment(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "payments"
    sale_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), ForeignKey("sales.id", ondelete="RESTRICT"))
    settlement_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True))
    payment_method: Mapped[str] = mapped_column(String(30), nullable=False)
    amount: Mapped[Decimal] = mapped_column(Numeric(18,2), nullable=False)
    payment_datetime: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    reference: Mapped[str | None] = mapped_column(String(150))
    __table_args__ = (Index("ix_payments_sale", "sale_id"), Index("ix_payments_datetime", "payment_datetime"))

class Return(UUIDPrimaryKeyMixin, TimestampMixin, VersionMixin, Base):
    __tablename__ = "returns"
    branch_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("branches.id", ondelete="RESTRICT"), nullable=False)
    return_no: Mapped[str] = mapped_column(String(40), unique=True, nullable=False)
    original_sale_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("sales.id", ondelete="RESTRICT"), nullable=False)
    cashier_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("users.id", ondelete="RESTRICT"), nullable=False)
    return_datetime: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    refund_total: Mapped[Decimal] = mapped_column(Numeric(18,2), nullable=False)
    return_charge: Mapped[Decimal] = mapped_column(Numeric(18,2), nullable=False, default=0)
    status: Mapped[str] = mapped_column(String(30), nullable=False, default="COMPLETED")
    reason: Mapped[str | None] = mapped_column(Text)
    __table_args__ = (Index("ix_returns_sale", "original_sale_id"),)

class ReturnPayment(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "return_payments"
    return_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("returns.id", ondelete="RESTRICT"), nullable=False)
    payment_method: Mapped[str] = mapped_column(String(30), nullable=False)
    amount: Mapped[Decimal] = mapped_column(Numeric(18,2), nullable=False)
    payment_datetime: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    reference: Mapped[str | None] = mapped_column(String(150))
    idempotency_key: Mapped[str | None] = mapped_column(String(200), unique=True)
    __table_args__ = (Index("ix_return_payments_return", "return_id"), Index("ix_return_payments_datetime", "payment_datetime"))

class ReturnLine(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "return_lines"
    return_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("returns.id", ondelete="RESTRICT"), nullable=False)
    original_sale_line_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("sale_lines.id", ondelete="RESTRICT"), nullable=False)
    item_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("items.id", ondelete="RESTRICT"), nullable=False)
    quantity: Mapped[Decimal] = mapped_column(Numeric(18,3), nullable=False)
    refund_amount: Mapped[Decimal] = mapped_column(Numeric(18,2), nullable=False)
    condition: Mapped[str] = mapped_column(String(20), nullable=False)  # GOOD / DAMAGED

class Exchange(UUIDPrimaryKeyMixin, TimestampMixin, VersionMixin, Base):
    __tablename__ = "exchanges"
    branch_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("branches.id", ondelete="RESTRICT"), nullable=False)
    exchange_no: Mapped[str] = mapped_column(String(40), unique=True, nullable=False)
    return_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("returns.id", ondelete="RESTRICT"), nullable=False)
    replacement_sale_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("sales.id", ondelete="RESTRICT"), nullable=False)
    difference_amount: Mapped[Decimal] = mapped_column(Numeric(18,2), nullable=False)
    status: Mapped[str] = mapped_column(String(30), nullable=False, default="COMPLETED")

class Repair(UUIDPrimaryKeyMixin, TimestampMixin, VersionMixin, Base):
    __tablename__ = "repairs"
    branch_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("branches.id", ondelete="RESTRICT"), nullable=False)
    repair_no: Mapped[str] = mapped_column(String(40), unique=True, nullable=False)
    status: Mapped[str] = mapped_column(String(40), nullable=False, default="RECEIVED")
    device_brand: Mapped[str | None] = mapped_column(String(100))
    model: Mapped[str | None] = mapped_column(String(150))
    device_imei: Mapped[str | None] = mapped_column(String(100))
    given_accessories: Mapped[str | None] = mapped_column(Text)
    special_note: Mapped[str | None] = mapped_column(Text)
    customer_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), ForeignKey("customers.id", ondelete="RESTRICT"))
    customer_name: Mapped[str | None] = mapped_column(String(150))
    contact_no: Mapped[str | None] = mapped_column(String(50))
    date_in: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    hand_over_date: Mapped[date | None] = mapped_column(Date)
    description_amount: Mapped[str | None] = mapped_column(Text)
    repair_invoice_ref: Mapped[str | None] = mapped_column(String(100))
    advance_payment: Mapped[Decimal] = mapped_column(Numeric(18,2), nullable=False, default=0)
    total_amount: Mapped[Decimal] = mapped_column(Numeric(18,2), nullable=False, default=0)
    labour_amount: Mapped[Decimal] = mapped_column(Numeric(18,2), nullable=False, default=0)
    discount_amount: Mapped[Decimal] = mapped_column(Numeric(18,2), nullable=False, default=0, server_default="0")
    reported_fault: Mapped[str | None] = mapped_column(Text)
    estimated_amount: Mapped[Decimal | None] = mapped_column(Numeric(18,2))
    final_amount: Mapped[Decimal | None] = mapped_column(Numeric(18,2))
    warranty_period: Mapped[str | None] = mapped_column(String(100))
    authorized_by: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), ForeignKey("users.id", ondelete="RESTRICT"))
    customer_notified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    return_reason: Mapped[str | None] = mapped_column(Text)
    notes: Mapped[str | None] = mapped_column(Text)
    # Chunk 16o Fix 8 — Quick Repair metadata (additive)
    is_quick_repair: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    quick_service_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), ForeignKey("repair_services.id", ondelete="RESTRICT"))
    quick_service_name: Mapped[str | None] = mapped_column(String(150))
    quick_service_type: Mapped[str | None] = mapped_column(String(20))
    __table_args__ = (
        Index("ix_repairs_branch_status", "branch_id", "status"),
        Index("ix_repairs_contact", "contact_no"),
        Index("ix_repairs_is_quick_repair", "branch_id", "is_quick_repair"),
        CheckConstraint("quick_service_type IS NULL OR quick_service_type IN ('SOFTWARE', 'HARDWARE')", name="ck_repairs_quick_service_type"),
        CheckConstraint("discount_amount >= 0", name="ck_repairs_discount_nonnegative"),
    )


class RepairServiceItem(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """Chunk 16o Fix 8 — catalog of quick repair services (SOFTWARE / HARDWARE)."""
    __tablename__ = "repair_services"
    branch_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("branches.id", ondelete="RESTRICT"), nullable=False)
    name: Mapped[str] = mapped_column(String(150), nullable=False)
    service_type: Mapped[str] = mapped_column(String(20), nullable=False)
    default_amount: Mapped[Decimal | None] = mapped_column(Numeric(18, 2))
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default="true")
    __table_args__ = (
        CheckConstraint("service_type IN ('SOFTWARE', 'HARDWARE')", name="ck_repair_services_type"),
        Index("uq_repair_services_branch_lower_name", "branch_id", func.lower(name), unique=True),
    )

class RepairPart(UUIDPrimaryKeyMixin, TimestampMixin, VersionMixin, Base):
    __tablename__ = "repair_parts"
    repair_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("repairs.id", ondelete="RESTRICT"), nullable=False)
    item_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("items.id", ondelete="RESTRICT"), nullable=False)
    quantity: Mapped[Decimal] = mapped_column(Numeric(18,3), nullable=False)
    charge_amount: Mapped[Decimal] = mapped_column(Numeric(18,2), nullable=False, default=0)
    fifo_cost: Mapped[Decimal] = mapped_column(Numeric(18,2), nullable=False, default=0)
    status: Mapped[str] = mapped_column(String(30), nullable=False, default="USED")
    stock_movement_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), ForeignKey("stock_movements.id", ondelete="RESTRICT"))
    # Chunk 6b — exact unit consumed when an INDIVIDUAL_UNIT item is attached to a repair.
    serialized_unit_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), ForeignKey("serialized_units.id", ondelete="RESTRICT"))
    notes: Mapped[str | None] = mapped_column(Text)

class RepairConsumable(UUIDPrimaryKeyMixin, Base):
    __tablename__ = "repair_consumables"
    repair_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("repairs.id", ondelete="RESTRICT"), nullable=False)
    item_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("items.id", ondelete="RESTRICT"), nullable=False)
    quantity: Mapped[Decimal] = mapped_column(Numeric(18, 3), nullable=False)
    fifo_cost: Mapped[Decimal] = mapped_column(Numeric(18, 2), nullable=False)
    stock_movement_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("stock_movements.id", ondelete="RESTRICT"), nullable=False)
    notes: Mapped[str | None] = mapped_column(Text)
    created_by: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("users.id", ondelete="RESTRICT"), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=lambda: datetime.now(timezone.utc), server_default=text("NOW()"))
    version: Mapped[int] = mapped_column(Integer, nullable=False, default=1, server_default="1")
    __table_args__ = (
        CheckConstraint("quantity > 0", name="ck_repair_consumables_quantity_positive"),
        CheckConstraint("fifo_cost >= 0", name="ck_repair_consumables_fifo_cost_nonnegative"),
        Index("ix_repair_consumables_repair_id", "repair_id"),
        Index("ix_repair_consumables_item_id", "item_id"),
    )


class RepairPayment(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "repair_payments"
    repair_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("repairs.id", ondelete="RESTRICT"), nullable=False)
    payment_method: Mapped[str] = mapped_column(String(30), nullable=False)
    amount: Mapped[Decimal] = mapped_column(Numeric(18,2), nullable=False)
    payment_datetime: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    reference: Mapped[str | None] = mapped_column(String(150))
    payment_type: Mapped[str] = mapped_column(String(30), nullable=False, default="RECEIPT")
    reversal_of_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True))
    proof_reference: Mapped[str | None] = mapped_column(String(150))
    proof_no: Mapped[str | None] = mapped_column(String(40), unique=True)
    idempotency_key: Mapped[str | None] = mapped_column(String(200), unique=True)
    __table_args__ = (Index("ix_repair_payments_repair", "repair_id"),)

class RepairWarranty(UUIDPrimaryKeyMixin, TimestampMixin, VersionMixin, Base):
    __tablename__ = "repair_warranties"
    repair_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("repairs.id", ondelete="RESTRICT"), nullable=False)
    start_date: Mapped[date] = mapped_column(Date, nullable=False)
    expiry_date: Mapped[date | None] = mapped_column(Date)
    warranty_period: Mapped[str | None] = mapped_column(String(100))
    status: Mapped[str] = mapped_column(String(30), nullable=False, default="ACTIVE")


class RepairWarrantyClaim(UUIDPrimaryKeyMixin, TimestampMixin, VersionMixin, Base):
    """Chunk 16o Fix 4 — warranty claims against an active RepairWarranty."""
    __tablename__ = "repair_warranty_claims"
    branch_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("branches.id", ondelete="RESTRICT"), nullable=False)
    claim_no: Mapped[str] = mapped_column(String(40), unique=True, nullable=False)
    repair_warranty_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("repair_warranties.id", ondelete="RESTRICT"), nullable=False)
    repair_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("repairs.id", ondelete="RESTRICT"), nullable=False)
    repair_part_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), ForeignKey("repair_parts.id", ondelete="RESTRICT"))
    defective_item_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), ForeignKey("items.id", ondelete="RESTRICT"))
    reported_issue: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(String(30), nullable=False, default="PENDING")
    resolution_type: Mapped[str | None] = mapped_column(String(30))
    resolution_notes: Mapped[str | None] = mapped_column(Text)
    rejection_reason: Mapped[str | None] = mapped_column(Text)
    # Option 1: REPLACE_FROM_STOCK (consumes existing shop stock via FIFO/serialized)
    replacement_item_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), ForeignKey("items.id", ondelete="RESTRICT"))
    replacement_quantity: Mapped[Decimal | None] = mapped_column(Numeric(18, 3))
    replacement_serialized_unit_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), ForeignKey("serialized_units.id", ondelete="RESTRICT"))
    replacement_stock_movement_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), ForeignKey("stock_movements.id", ondelete="RESTRICT"))
    replacement_charge: Mapped[Decimal] = mapped_column(Numeric(18, 2), nullable=False, default=0, server_default="0")
    replacement_payment_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), ForeignKey("repair_payments.id", ondelete="RESTRICT"))
    # Option 2: DAMAGED_SHOP_LOSS (reuses DamageLossRecord)
    damage_loss_record_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), ForeignKey("damage_loss_records.id", ondelete="RESTRICT"))
    # Option 3: RETURN_TO_SUPPLIER -> later Supplier Returned
    supplier_name: Mapped[str | None] = mapped_column(String(150))
    supplier_ref: Mapped[str | None] = mapped_column(String(120))
    sent_to_supplier_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    supplier_returned_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    supplier_return_movement_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), ForeignKey("stock_movements.id", ondelete="RESTRICT"))
    supplier_return_serialized_unit_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), ForeignKey("serialized_units.id", ondelete="RESTRICT"))
    supplier_return_quantity: Mapped[Decimal | None] = mapped_column(Numeric(18, 3))
    # Actor & audit timestamps
    created_by: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("users.id", ondelete="RESTRICT"), nullable=False)
    decided_by: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), ForeignKey("users.id", ondelete="RESTRICT"))
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    resolved_by: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), ForeignKey("users.id", ondelete="RESTRICT"))
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    __table_args__ = (
        CheckConstraint("status IN ('PENDING', 'SENT_TO_SUPPLIER', 'RESOLVED', 'REJECTED')", name="ck_repair_warranty_claims_status"),
        CheckConstraint("resolution_type IS NULL OR resolution_type IN ('REPLACE_FROM_STOCK', 'DAMAGED_SHOP_LOSS', 'RETURN_TO_SUPPLIER')", name="ck_repair_warranty_claims_resolution"),
        Index("ix_repair_warranty_claims_warranty", "repair_warranty_id"),
        Index("ix_repair_warranty_claims_repair", "repair_id"),
        Index("ix_repair_warranty_claims_branch_status", "branch_id", "status"),
    )

class CreditSettlement(UUIDPrimaryKeyMixin, TimestampMixin, VersionMixin, Base):
    __tablename__ = "credit_settlements"
    branch_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("branches.id", ondelete="RESTRICT"), nullable=False)
    customer_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("customers.id", ondelete="RESTRICT"), nullable=False)
    sale_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), ForeignKey("sales.id", ondelete="RESTRICT"))
    payment_method: Mapped[str] = mapped_column(String(30), nullable=False)
    amount: Mapped[Decimal] = mapped_column(Numeric(18,2), nullable=False)
    settlement_datetime: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    previous_outstanding: Mapped[Decimal] = mapped_column(Numeric(18,2), nullable=False)
    remaining_outstanding: Mapped[Decimal] = mapped_column(Numeric(18,2), nullable=False)
    reference: Mapped[str | None] = mapped_column(String(150))
    proof_reference: Mapped[str | None] = mapped_column(String(150))
    proof_no: Mapped[str | None] = mapped_column(String(40), unique=True)
    idempotency_key: Mapped[str | None] = mapped_column(String(200), unique=True)
    __table_args__ = (Index("ix_credit_settlements_customer", "customer_id", "settlement_datetime"),)

class Expense(UUIDPrimaryKeyMixin, TimestampMixin, VersionMixin, Base):
    __tablename__ = "expenses"
    branch_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("branches.id", ondelete="RESTRICT"), nullable=False)
    category_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("expense_categories.id", ondelete="RESTRICT"), nullable=False)
    expense_date: Mapped[date] = mapped_column(Date, nullable=False)
    amount: Mapped[Decimal] = mapped_column(Numeric(18,2), nullable=False)
    payment_method: Mapped[str] = mapped_column(String(30), nullable=False)
    description: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(30), nullable=False, default="APPROVED")
    entered_by: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("users.id", ondelete="RESTRICT"), nullable=False)
    approved_by: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), ForeignKey("users.id", ondelete="RESTRICT"))
    # Chunk 42 — approved cash expenses may optionally leave the physical drawer.
    deduct_from_drawer: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")

class OtherIncome(UUIDPrimaryKeyMixin, TimestampMixin, VersionMixin, Base):
    __tablename__ = "other_income"
    branch_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("branches.id", ondelete="RESTRICT"), nullable=False)
    income_date: Mapped[date] = mapped_column(Date, nullable=False)
    amount: Mapped[Decimal] = mapped_column(Numeric(18,2), nullable=False)
    payment_method: Mapped[str] = mapped_column(String(30), nullable=False)
    description: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(30), nullable=False, default="APPROVED")
    entered_by: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("users.id", ondelete="RESTRICT"), nullable=False)
    approved_by: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), ForeignKey("users.id", ondelete="RESTRICT"))
    # Chunk 43 — approved cash income may optionally be added to the physical drawer.
    deduct_from_drawer: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
