from __future__ import annotations
from datetime import date, datetime
from decimal import Decimal
from typing import Literal
from uuid import UUID
from pydantic import BaseModel, Field, ConfigDict, field_validator, model_validator

class LoginIn(BaseModel):
    username: str = Field(min_length=1, max_length=80)
    password: str = Field(min_length=1, max_length=200)

class LoginOut(BaseModel):
    access_token: str
    token_type: str = "bearer"
    expires_at: datetime
    user_id: UUID
    username: str
    display_name: str
    role: str
    branch_id: UUID
    must_change_password: bool
    discount_limit_percent: Decimal | None = None

class SaleLineIn(BaseModel):
    item_id: UUID
    quantity: Decimal = Field(gt=0)
    unit_price: Decimal | None = Field(default=None, ge=0)
    discount: Decimal = Field(default=Decimal("0"), ge=0)
    serialized_unit_id: UUID | None = None
    # Chunk 6c — admin confirmation when selling a non-FIFO unit.
    admin_override: bool = False
    override_reason: str | None = Field(default=None, max_length=500)
    warranty_type: Literal["NONE", "DAYS", "MONTHS", "CHECKING ONLY", "CUSTOM"] | None = None
    warranty_duration_value: int | None = Field(default=None, ge=1)
    warranty_custom_rule: str | None = None

class PaymentIn(BaseModel):
    method: Literal["CASH", "CARD", "ONLINE"]
    amount: Decimal = Field(gt=0)
    reference: str | None = None

class SaleIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    lines: list[SaleLineIn] = Field(min_length=1)
    payments: list[PaymentIn] = Field(default_factory=list)
    cash_received: Decimal | None = Field(default=None, ge=0)
    credit_sale: bool = False
    document_type: Literal["SYSTEM_PRINTED", "MANUAL", "NO_PRINT"] = "SYSTEM_PRINTED"
    manual_invoice_ref: str | None = None
    customer_id: UUID | None = None
    sale_datetime: datetime | None = None
    idempotency_key: str | None = Field(default=None, max_length=120)
    admin_discount_approval_id: UUID | None = None
    version: int | None = None

class SaleLineOut(BaseModel):
    sale_line_id: UUID
    item_id: UUID
    item_code: str
    description: str
    quantity: Decimal
    unit_price: Decimal
    discount: Decimal
    final_total: Decimal
    serialized_unit_id: UUID | None = None
    # Chunk 45 — warranty snapshot for receipt printing.
    warranty_no: str | None = None
    warranty_type: str | None = None
    warranty_duration_value: int | None = None
    warranty_days: int | None = None
    warranty_expiry_date: date | None = None
    warranty_custom_rule: str | None = None
    warranty_status: str | None = None

class SaleOut(BaseModel):
    sale_id: UUID
    invoice_no: str
    grand_total: Decimal
    amount_paid: Decimal = Decimal("0")
    tendered_amount: Decimal = Decimal("0")
    change_amount: Decimal = Decimal("0")
    cash_amount: Decimal = Decimal("0")
    card_amount: Decimal = Decimal("0")
    online_amount: Decimal = Decimal("0")
    balance_amount: Decimal = Decimal("0")
    total_cost: Decimal | None = None
    negative_stock: bool
    warranty_ids: list[UUID]
    replayed: bool
    version: int = 1
    customer_name: str | None = None
    customer_contact: str | None = None
    customer_notes: str | None = None
    cashier_name: str | None = None
    payment_method_summary: str | None = None
    lines: list[SaleLineOut] = Field(default_factory=list)


class SaleListItemOut(BaseModel):
    """One row of GET /sales. Chunk 13b-3b fields are additive."""

    sale_id: UUID
    invoice_no: str
    sale_datetime: datetime
    customer_name: str | None = None
    customer_contact: str | None = None
    # Number of DISTINCT sale_lines (not summed quantity).
    item_count: int
    items_summary: str = ""
    grand_total: str
    payment_summary: str
    payment_methods: list[str] = Field(default_factory=list)
    cashier_name: str
    cashier_id: UUID
    status: str
    is_voided: bool
    return_status: Literal["NONE", "PARTIAL", "FULL"] = "NONE"
    void_reason: str | None = None


class SaleListOut(BaseModel):
    items: list[SaleListItemOut] = Field(default_factory=list)
    total: int
    has_more: bool

class DateRangeIn(BaseModel):
    start: date
    end: date

class ReportOut(BaseModel):
    start: date
    end: date
    sales_count: int
    sales_total: Decimal
    cash_total: Decimal
    card_total: Decimal
    online_total: Decimal
    cost_total: Decimal | None = None
    gross_profit: Decimal | None = None
    expenses_total: Decimal | None = None
    other_income_total: Decimal | None = None
    net_profit: Decimal | None = None
    refunds_total: Decimal | None = None
    return_charge_total: Decimal | None = None
    repair_income: Decimal | None = None
    repair_profit: Decimal | None = None
    damage_loss_total: Decimal | None = None

class PermissionOut(BaseModel):
    code: str
    name: str
    description: str | None

class RepairCreateIn(BaseModel):
    idempotency_key: str | None = Field(default=None, min_length=8, max_length=200)
    device_brand: str | None = None; model: str | None = None; given_accessories: str | None = None
    # Chunk 5 — optional repair IMEI/serial (boss decision: type only if needed).
    device_imei: str | None = Field(default=None, max_length=100)
    # Chunk 16l — optional manual bill / invoice reference captured at intake.
    repair_invoice_ref: str | None = Field(default=None, max_length=100)
    special_note: str | None = None; customer_id: UUID | None = None; customer_name: str | None = None
    contact_no: str | None = None; reported_fault: str | None = None; estimated_amount: Decimal | None = Field(default=None, ge=0)
    warranty_period: str | None = None

    @field_validator("device_imei", "repair_invoice_ref")
    @classmethod
    def _normalise_optional_text(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None

class RepairStatusIn(BaseModel):
    status: str
    version: int | None = None

class RepairPaymentIn(BaseModel):
    idempotency_key: str | None = Field(default=None, min_length=8, max_length=200)
    method: Literal["CASH","CARD","ONLINE"]; amount: Decimal = Field(gt=0); reference: str | None = None; proof_reference: str | None = None; payment_type: Literal["RECEIPT"] = "RECEIPT"

class RepairFinalizeIn(BaseModel):
    version: int | None = None
    final_amount: Decimal = Field(ge=0); labour_amount: Decimal = Field(ge=0)
    discount_amount: Decimal = Field(default=Decimal("0"), ge=0)
    repair_invoice_ref: str | None = None
    description_amount: str | None = None; hand_over_date: date | None = None

    @field_validator("repair_invoice_ref")
    @classmethod
    def _normalise_finalize_invoice_ref(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None

class RepairDeliverIn(BaseModel):
    hand_over_date: date | None = None
    warranty_period: str | None = Field(default=None, max_length=100)

    @field_validator("warranty_period")
    @classmethod
    def _normalise_warranty_period(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None

class RepairReturnHandoverIn(BaseModel):
    version: int | None = None
    hand_over_date: date | None = None
    refund_amount: Decimal | None = Field(default=None, ge=0)
    refund_method: Literal["CASH", "CARD", "ONLINE"] | None = None
    refund_reference: str | None = Field(default=None, max_length=150)

class QuickRepairServiceIn(BaseModel):
    name: str = Field(min_length=1, max_length=150)
    service_type: Literal["SOFTWARE", "HARDWARE"]
    default_amount: Decimal | None = Field(default=None, ge=0)

class QuickRepairIn(BaseModel):
    service_date: date | None = None
    device: str | None = Field(default=None, max_length=200)
    service_id: UUID | None = None
    service_name: str | None = Field(default=None, max_length=150)
    service_type: Literal["SOFTWARE", "HARDWARE"]
    amount: Decimal = Field(gt=0)
    payment_method: Literal["CASH", "CARD", "ONLINE"] = "CASH"
    notes: str | None = Field(default=None, max_length=500)
    idempotency_key: str | None = Field(default=None, min_length=8, max_length=200)

class RepairWarrantyClaimCreateIn(BaseModel):
    reported_issue: str = Field(min_length=2, max_length=1000)
    repair_part_id: UUID | None = None
    defective_item_id: UUID | None = None

class RepairWarrantyClaimResolveIn(BaseModel):
    version: int | None = None
    resolution_type: Literal["REPLACE_FROM_STOCK", "DAMAGED_SHOP_LOSS", "RETURN_TO_SUPPLIER"]
    notes: str | None = Field(default=None, max_length=1000)
    # Option 1: REPLACE_FROM_STOCK
    replacement_item_id: UUID | None = None
    replacement_quantity: Decimal | None = Field(default=Decimal("1"), gt=0)
    replacement_serialized_unit_id: UUID | None = None
    replacement_charge: Decimal = Field(default=Decimal("0"), ge=0)
    payment_method: Literal["CASH", "CARD", "ONLINE"] | None = "CASH"
    # Option 2: DAMAGED_SHOP_LOSS
    defective_item_id: UUID | None = None
    quantity: Decimal | None = Field(default=None, gt=0)
    # Option 3: RETURN_TO_SUPPLIER
    supplier_name: str | None = Field(default=None, max_length=150)
    supplier_ref: str | None = Field(default=None, max_length=120)

class RepairWarrantyClaimSupplierReturnIn(BaseModel):
    version: int | None = None
    item_id: UUID | None = None
    quantity: Decimal | None = Field(default=None, gt=0)
    serial_number: str | None = Field(default=None, max_length=100)
    notes: str | None = Field(default=None, max_length=1000)

class RepairWarrantyClaimRejectIn(BaseModel):
    version: int | None = None
    reason: str = Field(min_length=2, max_length=500)

class RepairCancelIn(BaseModel):
    version: int | None = None
    reason: str = Field(min_length=3, max_length=500)

class ApprovalCreateIn(BaseModel):
    action_type: str; payload: dict | None = None; source_transaction_id: UUID | None = None
class ApprovalReviewIn(BaseModel):
    version: int | None = None
    approve: bool; reject_reason: str | None = None

class SettlementIn(BaseModel):
    idempotency_key: str | None = Field(default=None, min_length=8, max_length=200)
    customer_id: UUID; amount: Decimal = Field(gt=0); payment_method: Literal["CASH","CARD","ONLINE"]
    sale_id: UUID | None = None; reference: str | None = None; proof_reference: str | None = None

class DayStartIn(BaseModel):
    business_date: date
    opening_cash: Decimal = Field(ge=0)
    denominations: dict[str, int] = Field(default_factory=dict)
    note: str | None = None
class DayOpeningCorrectionIn(BaseModel):
    day_session_id: UUID
    opening_cash: Decimal = Field(ge=0)
    denominations: dict[str,int] = Field(default_factory=dict)
    reason: str = Field(min_length=3)
    version: int | None = None

class ShiftEndIn(BaseModel):
    start: date
    end: date
    actual_cash: Decimal | None = Field(default=None, ge=0)
    denominations: dict[str, int] | None = None

class DayEndIn(BaseModel):
    version: int | None = None
    actual_cash: Decimal | None = Field(default=None, ge=0)
    denominations: dict[str, int] | None = None
    reason: str | None = None
    note: str | None = None
class CashInIn(BaseModel):
    amount: Decimal = Field(gt=0); note: str | None = None
class ReloadIn(BaseModel):
    day_session_id: UUID
    provider: Literal["Dialog", "Airtel", "Mobitel", "Hutch"]
    amount: Decimal = Field(gt=0)
    note: str | None = None


class ReturnLineIn(BaseModel):
    sale_line_id: UUID
    quantity: Decimal = Field(gt=0)
    condition: Literal["GOOD", "DAMAGED"] = "GOOD"
    refund_amount: Decimal | None = Field(default=None, ge=0)
    serialized_unit_id: UUID | None = None

class ReturnIn(BaseModel):
    original_sale_id: UUID
    lines: list[ReturnLineIn] = Field(min_length=1)
    return_charge: Decimal = Field(default=Decimal("0"), ge=0)
    reason: str | None = None
    return_datetime: datetime | None = None
    admin_override: bool = False
    version: int | None = None
    idempotency_key: str | None = Field(default=None, min_length=8, max_length=200)
    admin_password: str | None = None

class ReturnPaymentIn(BaseModel):
    idempotency_key: str | None = Field(default=None, min_length=8, max_length=200)
    payment_method: Literal["CASH", "CARD", "ONLINE"]
    amount: Decimal = Field(gt=0)
    payment_datetime: datetime | None = None
    reference: str | None = None

class ExchangeIn(BaseModel):
    return_id: UUID
    replacement_sale_id: UUID
    exchange_datetime: datetime | None = None
    version: int | None = None
    admin_override: bool = False
    reason: str | None = None
    admin_password: str | None = None

class ExchangeProcessIn(BaseModel):
    """One atomic return + replacement sale + exchange link."""
    model_config = ConfigDict(extra="forbid")
    original_sale_id: UUID
    return_lines: list[ReturnLineIn] = Field(min_length=1)
    new_lines: list[SaleLineIn] = Field(min_length=1)
    customer_id: UUID | None = None
    payment_method: Literal["CASH", "CARD", "ONLINE"] = "CASH"
    payments: list[PaymentIn] | None = None
    document_type: Literal["SYSTEM_PRINTED", "MANUAL", "NO_PRINT"] = "SYSTEM_PRINTED"
    manual_invoice_ref: str | None = None
    reason: str | None = None
    return_charge: Decimal = Field(default=Decimal("0"), ge=0)
    exchange_datetime: datetime | None = None
    sale_datetime: datetime | None = None
    idempotency_key: str | None = Field(default=None, min_length=8, max_length=100)
    admin_override: bool = False
    admin_password: str | None = None

class WarrantyClaimIn(BaseModel):
    item_id: UUID
    product_warranty_id: UUID | None = None
    quantity: Decimal = Field(default=Decimal("1"), gt=0)
    notes: str | None = None
    manual_document_id: UUID | None = None
    manual_reference_no: str | None = None

class WarrantyDecisionIn(BaseModel):
    version: int | None = None
    notes: str | None = None
    supplier_process: str = "SUPPLIER_WARRANTY_CLAIM"

class WarrantyReplacementIn(BaseModel):
    version: int | None = None
    quantity: Decimal | None = Field(default=None, gt=0)
    serial_number: str | None = None
    serial_numbers: list[str] | None = None
    imei: str | None = None

class PurchaseCostIn(BaseModel):
    version: int | None = None
    purchase_version: int | None = None
    purchase_id: UUID
    purchase_line_id: UUID
    unit_cost: Decimal = Field(ge=0)


class RepairPartRemoveIn(BaseModel):
    condition: Literal["GOOD", "DAMAGED"]
    reason: str = Field(min_length=3, max_length=500)

class RepairPartIn(BaseModel):
    item_id: UUID
    quantity: Decimal = Field(gt=0)
    charge_amount: Decimal = Field(default=Decimal("0"), ge=0)
    notes: str | None = None
    serialized_unit_id: UUID | None = None
    admin_override: bool = False
    override_reason: str | None = None

class RepairConsumableIn(BaseModel):
    item_id: UUID
    quantity: Decimal
    notes: str | None = None

class RepairConsumableRemoveIn(BaseModel):
    reason: str | None = None

class RepairFinalizeOut(BaseModel):
    repair_id: UUID
    repair_no: str
    status: str
    total_amount: Decimal
    labour_amount: Decimal
    outstanding: Decimal

class DayStatusOut(BaseModel):
    day_session_id: UUID | None
    business_date: date
    status: str
    opening_cash: Decimal
    expected_cash: Decimal | None = None
    version: int | None = None

class PendingPurchaseLineOut(BaseModel):
    version: int | None = None
    purchase_version: int | None = None
    purchase_id: UUID
    purchase_line_id: UUID
    purchase_date: date
    reference_no: str | None
    item_id: UUID
    quantity: Decimal
    unit_cost: Decimal | None

class WarrantyClaimOut(BaseModel):
    claim_id: UUID
    claim_no: str
    item_id: UUID
    quantity: Decimal
    admin_decision: str
    replacement_outcome: str | None
    notes: str | None


class ExpenseIn(BaseModel):
    category_id: UUID
    expense_date: date
    amount: Decimal = Field(gt=0)
    payment_method: Literal["CASH","CARD","ONLINE"]
    description: str | None = None
    # Chunk 42 — when true an approved CASH expense also posts DRAWER_OUT.
    deduct_from_drawer: bool = False
    idempotency_key: str | None = Field(default=None, min_length=8, max_length=200)

class OtherIncomeIn(BaseModel):
    income_date: date
    amount: Decimal = Field(gt=0)
    payment_method: Literal["CASH","CARD","ONLINE"]
    description: str | None = None
    # Chunk 43 — when true an approved CASH income also posts DRAWER_IN.
    deduct_from_drawer: bool = False
    idempotency_key: str | None = Field(default=None, min_length=8, max_length=200)

class TargetIn(BaseModel):
    target_type: Literal["SALES_AMOUNT","ITEM_SALES_PROFIT","REPAIR_INCOME","REPAIR_PROFIT","BILLS_COUNT","ITEMS_SOLD_COUNT"]
    target_value: Decimal = Field(gt=0)
    period_type: Literal["DAILY","WEEKLY","MONTHLY","YEARLY"]
    period_start: date
    period_end: date
    user_id: UUID | None = None

class TargetUpdateIn(BaseModel):
    target_type: Literal["SALES_AMOUNT","ITEM_SALES_PROFIT","REPAIR_INCOME","REPAIR_PROFIT","BILLS_COUNT","ITEMS_SOLD_COUNT"]
    target_value: Decimal = Field(gt=0)
    period_type: Literal["DAILY","WEEKLY","MONTHLY","YEARLY"]
    period_start: date
    period_end: date
    user_id: UUID | None = None
    version: int | None = None

class TargetProgressQueryIn(BaseModel):
    start: date
    end: date
    user_id: UUID | None = None

class RolePermissionUpdateIn(BaseModel):
    permission_codes: list[str]

class UserRoleUpdateIn(BaseModel):
    version: int | None = None
    role_code: str

class UserPermissionsUpdateIn(BaseModel):
    version: int | None = None
    # None resets the user to the role default; a list fully overrides it.
    override_permissions: list[str] | None = None

class BackupCreateIn(BaseModel):
    filename: str = Field(min_length=1, max_length=200)

class BackupOut(BaseModel):
    backup_id: UUID
    state: str
    filename: str
    sha256: str | None
    created_at: datetime | None = None
    verified_at: datetime | None
    sync_state: str = "LOCAL_ONLY"
    remote_path: str | None = None
    # Chunk 18c - non-null only when an admin explicitly lists deleted backups.
    deleted_at: datetime | None = None
    # Chunk 18b — Google Drive upload queue state for the per-row retry UI.
    # Independent from `state`/`sync_state`: a local VERIFIED backup is not the
    # same thing as a successfully uploaded Google Drive copy.
    queue_id: UUID | None = None
    upload_status: str | None = None
    upload_attempts: int | None = None
    upload_error: str | None = None
    upload_next_attempt_at: datetime | None = None

class DrillStatusOut(BaseModel):
    status: str  # PASS | FAIL | NEVER
    timestamp: datetime | None = None
    duration_seconds: float | None = None
    backup_filename: str | None = None
    failure_reason: str | None = None

class DocumentSearchOut(BaseModel):
    document_type: str
    document_id: UUID
    document_no: str
    document_datetime: datetime | date
    status: str

class StockAdjustIn(BaseModel):
    item_id: UUID
    quantity_delta: Decimal
    reason: str = Field(min_length=1)
    serialized_unit_ids: list[UUID] | None = None   # required for IMEI-tracked items when stock goes DOWN
    idempotency_key: str | None = Field(default=None, min_length=8, max_length=200)
class DamageLossIn(BaseModel):
    item_id: UUID
    quantity: Decimal = Field(gt=0)
    reason: str = Field(min_length=1)
    loss_type: Literal["DAMAGE","LOSS","INTERNAL_USE"] = "DAMAGE"
    serialized_unit_ids: list[UUID] | None = None   # required for IMEI-tracked items: which phones are damaged/lost
    idempotency_key: str | None = Field(default=None, min_length=8, max_length=200)



class AdminRecoveryIn(BaseModel):
    username: str = Field(min_length=1, max_length=100)
    recovery_code: str = Field(min_length=3, max_length=200)
    new_password: str = Field(min_length=10, max_length=200)

class PasswordChangeIn(BaseModel):
    current_password: str = Field(min_length=1, max_length=200)
    new_password: str = Field(min_length=10, max_length=200)

class CashierResetIn(BaseModel):
    user_id: UUID
    admin_password: str = Field(min_length=1, max_length=200)
    new_password: str = Field(min_length=10, max_length=200)

class PurchaseCostCorrectionIn(BaseModel):
    purchase_line_id: UUID
    version: int | None = None
    unit_cost: Decimal = Field(ge=0)
    reason: str = Field(min_length=3)

class PurchaseDateCorrectionIn(BaseModel):
    purchase_line_id: UUID
    version: int | None = None
    line_date: date
    reason: str = Field(min_length=3)

class PurchaseReferenceCorrectionIn(BaseModel):
    purchase_id: UUID
    version: int | None = None
    reference_no: str | None = None
    reason: str = Field(min_length=3)

class PurchaseQuantityCorrectionIn(BaseModel):
    purchase_line_id: UUID
    version: int | None = None
    quantity: Decimal = Field(gt=0)
    reason: str = Field(min_length=3)

class CustomerIn(BaseModel):
    name: str | None = None
    contact_no: str | None = None
    notes: str | None = None

    @model_validator(mode="after")
    def require_name_or_contact(self):
        if not (self.name or "").strip() and not (self.contact_no or "").strip():
            raise ValueError("Enter a customer name or phone number")
        return self

class CustomerUpdateIn(CustomerIn):
    version: int

class UserDiscountLimitIn(BaseModel):
    version: int | None = None
    discount_limit_percent: Decimal = Field(ge=0, le=100)

class ReauthIn(BaseModel):
    admin_password: str = Field(min_length=1, max_length=200)

class ManualWarrantyRegistrationIn(BaseModel):
    reference_no: str = Field(min_length=1, max_length=100)
    customer_name: str | None = None
    item_description: str | None = None
    notes: str | None = None
    start_date: date
    expiry_date: date | None = None
    warranty_type: str = "CUSTOM"

class WarrantySupplierOutcomeIn(BaseModel):
    version: int | None = None
    outcome: Literal["REPLACEMENT", "SHOP_HELD_DAMAGE", "CUSTOMER_KEEPS_ITEM"]
    quantity: Decimal | None = Field(default=None, gt=0)
    notes: str | None = None
    serial_number: str | None = None
    serial_numbers: list[str] | None = None
    imei: str | None = None


class ProvisioningIn(BaseModel):
    branch_code: str = Field(min_length=1, max_length=30)
    branch_name: str = Field(min_length=1, max_length=150)


class ProvisioningOut(BaseModel):
    status: str
    instance_id: str
    branch_code: str
    branch_name: str
    branch_id: UUID
    app_version: str
    protocol_version: str
    api_version: str
    setup_state: str

# ============ CHUNK 9a — BRANCH SHOP PROFILE ============

class BranchPublicOut(BaseModel):
    name: str
    developer_phone: str | None = None
    logo_base64: str | None = None  # legacy
    logo_mime: str | None = None  # legacy
    logo_base64_light: str | None = None
    logo_mime_light: str | None = None
    logo_base64_dark: str | None = None
    logo_mime_dark: str | None = None


class BranchProfileOut(BaseModel):
    branch_id: UUID
    code: str
    name: str
    address: str | None = None
    phone: str | None = None
    email: str | None = None
    logo_base64: str | None = None  # legacy
    logo_mime: str | None = None  # legacy
    logo_base64_light: str | None = None
    logo_mime_light: str | None = None
    logo_base64_dark: str | None = None
    logo_mime_dark: str | None = None
    invoice_prefix: str = 'INV'


class BranchProfileUpdateIn(BaseModel):
    name: str = Field(min_length=1, max_length=150)
    address: str | None = Field(default=None, max_length=255)
    phone: str | None = Field(default=None, max_length=50)
    email: str | None = Field(default=None, max_length=120)
    logo_base64: str | None = None  # legacy — maps to light
    logo_mime: str | None = None  # legacy
    logo_base64_light: str | None = None
    logo_mime_light: str | None = None
    logo_base64_dark: str | None = None
    logo_mime_dark: str | None = None
    invoice_prefix: str = Field(default='INV', max_length=20)

# ============ CHUNK 12a — SHOP IDENTITY + MACHINE ROLE ============

class ShopIdentityOut(BaseModel):
    shop_uuid: UUID
    shop_name: str | None = None
    schema_version: int
    created_at: datetime


class ShopNameUpdateIn(BaseModel):
    shop_name: str = Field(min_length=1, max_length=150)


class MachineIdentityOut(BaseModel):
    machine_role: str
    machine_name: str | None = None
    server_url: str | None = None
    registered_at: datetime
    last_seen_at: datetime | None
    server_shop_uuid: str | None = None


class MachineIdentityUpdateIn(BaseModel):
    machine_role: Literal['SERVER', 'CLIENT']
    machine_name: str | None = Field(default=None, max_length=100)
    server_url: str | None = Field(default=None, max_length=255)