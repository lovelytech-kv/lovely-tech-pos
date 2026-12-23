import uuid
from datetime import date, datetime, timezone
from decimal import Decimal
from sqlalchemy import Boolean, CheckConstraint, Date, DateTime, ForeignKey, Index, Integer, Numeric, String, Text, UniqueConstraint, Uuid, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship
from app.db.session import Base
from app.models.common import UUIDPrimaryKeyMixin, TimestampMixin, VersionMixin

class Branch(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "branches"
    code: Mapped[str] = mapped_column(String(30), unique=True, nullable=False)
    name: Mapped[str] = mapped_column(String(150), nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    address: Mapped[str | None] = mapped_column(String(255))
    phone: Mapped[str | None] = mapped_column(String(50))
    email: Mapped[str | None] = mapped_column(String(120))
    logo_base64: Mapped[str | None] = mapped_column(Text)
    logo_mime: Mapped[str | None] = mapped_column(String(50))
    logo_base64_light: Mapped[str | None] = mapped_column(Text)
    logo_mime_light: Mapped[str | None] = mapped_column(String(50))
    logo_base64_dark: Mapped[str | None] = mapped_column(Text)
    logo_mime_dark: Mapped[str | None] = mapped_column(String(50))
    invoice_prefix: Mapped[str] = mapped_column(
        String(20), nullable=False, server_default='INV', default='INV'
    )

class Role(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "roles"
    code: Mapped[str] = mapped_column(String(50), unique=True, nullable=False)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    is_system: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)

class Permission(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "permissions"
    code: Mapped[str] = mapped_column(String(100), unique=True, nullable=False)
    name: Mapped[str] = mapped_column(String(150), nullable=False)
    description: Mapped[str | None] = mapped_column(Text)

class RolePermission(Base):
    __tablename__ = "role_permissions"
    role_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("roles.id", ondelete="RESTRICT"), primary_key=True)
    permission_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("permissions.id", ondelete="RESTRICT"), primary_key=True)

class User(UUIDPrimaryKeyMixin, TimestampMixin, VersionMixin, Base):
    __tablename__ = "users"
    username: Mapped[str] = mapped_column(String(80), unique=True, nullable=False)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    display_name: Mapped[str] = mapped_column(String(150), nullable=False)
    role_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("roles.id", ondelete="RESTRICT"), nullable=False)
    branch_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("branches.id", ondelete="RESTRICT"), nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    must_change_password: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    failed_login_count: Mapped[int] = mapped_column(default=0, nullable=False)
    locked_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    discount_limit_percent: Mapped[Decimal] = mapped_column(Numeric(5, 2), nullable=False, default=0)
    # Chunk 42 — NULL means "use the role permissions"; a JSON list of codes
    # fully replaces the role default for this one user.
    override_permissions: Mapped[list | None] = mapped_column(JSONB)
    role = relationship(Role)
    branch = relationship(Branch)
    __table_args__ = (Index("ix_users_branch_active", "branch_id", "is_active"),)

class Category(UUIDPrimaryKeyMixin, TimestampMixin, VersionMixin, Base):
    __tablename__ = "categories"
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    parent_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), ForeignKey("categories.id", ondelete="RESTRICT"))
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    # Chunk 6b — item-code and unit-code prefixes (uppercase alphanumeric, unique case-insensitively).
    code_prefix: Mapped[str | None] = mapped_column(String(10))
    unit_prefix: Mapped[str | None] = mapped_column(String(10))
    # Chunk 13b-2 — category separation by item kind (POS / REPAIR / CONSUMABLE).
    # Existing rows default to POS.  category_kind_explicit records whether an
    # Admin explicitly chose the kind; legacy (implicit POS) categories remain
    # usable by old items for backward compatibility.
    category_kind: Mapped[str] = mapped_column(
        String(20), nullable=False, default="POS", server_default="POS"
    )
    category_kind_explicit: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default="false"
    )
    __table_args__ = (
        UniqueConstraint("parent_id", "name", name="uq_categories_parent_name"),
        CheckConstraint(
            "category_kind IN ('POS', 'REPAIR', 'CONSUMABLE')",
            name="ck_categories_category_kind",
        ),
    )

class ItemType(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "item_types"
    code: Mapped[str] = mapped_column(String(50), unique=True, nullable=False)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    is_serialized: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    # Chunk 42 — optional Category scope; NULL means the type is usable for
    # any category.
    category_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), ForeignKey("categories.id", ondelete="RESTRICT"))
    category = relationship(Category)

class Brand(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """Chunk 6a — dynamic device/part brand catalog."""
    __tablename__ = "brands"
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    __table_args__ = (Index("uq_brands_lower_name", func.lower(name), unique=True),)


class PhoneModel(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    """Chunk 6a — dynamic phone model catalog, scoped to one brand."""
    __tablename__ = "phone_models"
    brand_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("brands.id", ondelete="RESTRICT"), nullable=False)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    brand = relationship(Brand)
    __table_args__ = (
        Index("uq_phone_models_brand_lower_name", "brand_id", func.lower(name), unique=True),
    )


class Item(UUIDPrimaryKeyMixin, TimestampMixin, VersionMixin, Base):
    __tablename__ = "items"
    item_code: Mapped[str] = mapped_column(String(30), unique=True, nullable=False)
    description: Mapped[str] = mapped_column(String(255), nullable=False)
    quality_description: Mapped[str | None] = mapped_column(Text)
    brand: Mapped[str | None] = mapped_column(String(100))
    model: Mapped[str | None] = mapped_column(String(100))
    compatible_models: Mapped[str | None] = mapped_column(Text)
    category_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("categories.id", ondelete="RESTRICT"), nullable=False)
    item_type_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), ForeignKey("item_types.id", ondelete="RESTRICT"))
    item_kind: Mapped[str] = mapped_column(String(20), nullable=False, default="POS", server_default="POS")
    # Chunk 6b — single runtime source of truth for unit tracking.
    tracking_method: Mapped[str] = mapped_column(
        String(30), nullable=False, default="QUANTITY_FIFO", server_default="QUANTITY_FIFO"
    )
    # Chunk 6a — structured compatibility for repair items. NULL = legacy item.
    compatibility_mode: Mapped[str | None] = mapped_column(String(30))
    brand_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), ForeignKey("brands.id", ondelete="RESTRICT"))
    model_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), ForeignKey("phone_models.id", ondelete="RESTRICT"))
    master_sale_price: Mapped[Decimal | None] = mapped_column(Numeric(18, 2))
    buy_cost: Mapped[Decimal | None] = mapped_column(Numeric(12, 2))
    needs_admin_review: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false", nullable=False)
    low_stock_threshold: Mapped[int] = mapped_column(Integer, default=5, server_default="5", nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    category = relationship(Category)
    item_type = relationship(ItemType)
    brand_ref = relationship(Brand, foreign_keys=[brand_id])
    model_ref = relationship(PhoneModel, foreign_keys=[model_id])
    compatibility_rows = relationship(
        "ItemCompatibility",
        back_populates="item",
        cascade="all, delete-orphan",
        lazy="selectin",
        order_by="ItemCompatibility.created_at",
    )
    barcodes = relationship("ItemBarcode", back_populates="item", cascade="all, delete-orphan")
    warranty_defaults = relationship("WarrantyDefault", back_populates="item")
    __table_args__ = (
        CheckConstraint("master_sale_price IS NULL OR master_sale_price >= 0", name="ck_items_sale_price_nonnegative"),
        CheckConstraint("item_kind IN ('POS', 'REPAIR', 'CONSUMABLE')", name="ck_items_item_kind"),
        CheckConstraint(
            "tracking_method IN ('QUANTITY_FIFO', 'INDIVIDUAL_UNIT', 'IMEI')",
            name="ck_items_tracking_method",
        ),
        CheckConstraint(
            "compatibility_mode IS NULL OR compatibility_mode IN "
            "('MODEL_SPECIFIC', 'MULTIPLE_MODELS', 'PART_CONNECTOR_BASED', 'UNIVERSAL')",
            name="ck_items_compatibility_mode",
        ),
        Index("ix_items_search", "description", "brand", "model"),
    )


class ItemCompatibility(UUIDPrimaryKeyMixin, Base):
    """Chunk 6a — (brand, model) pairs for MULTIPLE_MODELS repair items."""
    __tablename__ = "item_compatibility"
    item_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("items.id", ondelete="CASCADE"), nullable=False)
    brand_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("brands.id", ondelete="RESTRICT"), nullable=False)
    model_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("phone_models.id", ondelete="RESTRICT"), nullable=False)
    is_primary: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)
    item = relationship(Item, back_populates="compatibility_rows")
    brand_ref = relationship(Brand, lazy="joined")
    model_ref = relationship(PhoneModel, lazy="joined")
    __table_args__ = (
        Index("uq_item_compatibility_item_brand_model", "item_id", "brand_id", "model_id", unique=True),
        Index("ix_item_compatibility_item", "item_id"),
    )

class ItemBarcode(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "item_barcodes"
    item_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("items.id", ondelete="RESTRICT"), nullable=False)
    barcode: Mapped[str] = mapped_column(String(100), unique=True, nullable=False)
    is_primary: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    item = relationship(Item, back_populates="barcodes")
    __table_args__ = (Index("ix_item_barcodes_item", "item_id"),)

class Variant(UUIDPrimaryKeyMixin, TimestampMixin, VersionMixin, Base):
    __tablename__ = "variants"
    item_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("items.id", ondelete="RESTRICT"), nullable=False)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    value: Mapped[str] = mapped_column(String(120), nullable=False)
    item = relationship(Item)
    __table_args__ = (UniqueConstraint("item_id", "name", "value", name="uq_variants_item_name_value"),)

class WarrantyDefault(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = "warranty_defaults"
    item_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("items.id", ondelete="RESTRICT"), nullable=False)
    warranty_type: Mapped[str] = mapped_column(String(30), nullable=False)
    duration_value: Mapped[int | None] = mapped_column(Integer)
    custom_rule: Mapped[str | None] = mapped_column(Text)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    item = relationship(Item, back_populates="warranty_defaults")

class Supplier(UUIDPrimaryKeyMixin, TimestampMixin, VersionMixin, Base):
    __tablename__ = "suppliers"
    name: Mapped[str] = mapped_column(String(180), nullable=False)
    contact_no: Mapped[str | None] = mapped_column(String(50))
    address: Mapped[str | None] = mapped_column(Text)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)

class ExpenseCategory(UUIDPrimaryKeyMixin, TimestampMixin, VersionMixin, Base):
    __tablename__ = "expense_categories"
    name: Mapped[str] = mapped_column(String(120), unique=True, nullable=False)
    is_system: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)

class TargetProgressSnapshot(UUIDPrimaryKeyMixin, Base):
    __tablename__ = "target_progress_snapshots"
    target_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("targets.id", ondelete="RESTRICT"), nullable=False)
    branch_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("branches.id", ondelete="RESTRICT"), nullable=False)
    target_version: Mapped[int] = mapped_column(Integer, nullable=False)
    target_type: Mapped[str] = mapped_column(String(50), nullable=False)
    target_value: Mapped[Decimal] = mapped_column(Numeric(18, 2), nullable=False)
    achieved_value: Mapped[Decimal] = mapped_column(Numeric(18, 2), nullable=False)
    percentage: Mapped[Decimal] = mapped_column(Numeric(18, 4), nullable=False)
    period_type: Mapped[str] = mapped_column(String(20), nullable=False)
    period_start: Mapped[date] = mapped_column(Date, nullable=False)
    period_end: Mapped[date] = mapped_column(Date, nullable=False)
    captured_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    captured_by: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), ForeignKey("users.id", ondelete="RESTRICT"))
    __table_args__ = (UniqueConstraint("target_id", "target_version", name="uq_target_progress_snapshot_version"), Index("ix_target_snapshots_branch_period", "branch_id", "period_start", "period_end"))


class Target(UUIDPrimaryKeyMixin, TimestampMixin, VersionMixin, Base):
    __tablename__ = "targets"
    branch_id: Mapped[uuid.UUID] = mapped_column(Uuid(as_uuid=True), ForeignKey("branches.id", ondelete="RESTRICT"), nullable=False)
    user_id: Mapped[uuid.UUID | None] = mapped_column(Uuid(as_uuid=True), ForeignKey("users.id", ondelete="RESTRICT"))
    target_type: Mapped[str] = mapped_column(String(50), nullable=False)
    target_value: Mapped[Decimal] = mapped_column(Numeric(18, 2), nullable=False)
    period_type: Mapped[str] = mapped_column(String(20), nullable=False)
    period_start: Mapped[date] = mapped_column(Date, nullable=False)
    period_end: Mapped[date] = mapped_column(Date, nullable=False)
    __table_args__ = (
        Index("ix_targets_branch_period", "branch_id", "period_start", "period_end"),
        Index("ix_targets_branch_user_period", "branch_id", "user_id", "period_start", "period_end"),
    )
