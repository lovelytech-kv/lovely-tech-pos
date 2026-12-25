from datetime import date
from datetime import date as date_type
from decimal import Decimal
from uuid import UUID
from pydantic import BaseModel, Field, ConfigDict, model_validator

class PurchaseLineCreateIn(BaseModel):
    item_id: UUID
    quantity: Decimal = Field(gt=0)
    # Admin-only: ignored for cashier purchases (defense in depth).
    unit_cost: Decimal | None = Field(default=None, ge=0)
    line_date: date | None = None
    notes: str | None = None
    # Required for serialized (IMEI/serial tracked) items: exactly one entry per unit purchased.
    serial_numbers: list[str] | None = None

class PurchaseCreateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    purchase_date: date
    lines: list[PurchaseLineCreateIn] = Field(min_length=1)
    reference_no: str | None = Field(default=None, max_length=100)
    supplier_id: UUID | None = None
    notes: str | None = None
    idempotency_key: str | None = Field(default=None, max_length=120)

class PurchaseAdminEditIn(BaseModel):
    supplier_id: UUID | None = None
    reference_no: str | None = Field(default=None, max_length=100)
    purchase_date: date | None = None
    notes: str | None = None


class PurchaseUpdateIn(BaseModel):
    """Admin purchase-header edit (date correction).

    The UI historically sent the field as ``date``; older/automation clients use
    ``purchase_date``. Both are accepted and normalised so the service always
    receives a concrete value in ``purchase_date``.
    """

    model_config = ConfigDict(extra="forbid")
    purchase_date: date_type | None = None
    date: date_type | None = None
    reason: str = Field(min_length=3)
    version: int | None = None

    @model_validator(mode="after")
    def _normalise_date(self):
        if self.purchase_date is None and self.date is None:
            raise ValueError("purchase_date is required")
        if self.purchase_date is not None and self.date is not None and self.purchase_date != self.date:
            raise ValueError("date and purchase_date must match")
        if self.purchase_date is None:
            self.purchase_date = self.date
        return self


class PurchaseSummaryOut(BaseModel):
    purchase_id: UUID
    purchase_date: date
    reference_no: str | None
    supplier_id: UUID | None
    supplier_name: str | None
    status: str
    line_count: int
    total_quantity: Decimal
    total_cost: Decimal | None
    pending_cost_lines: int
    created_by: str | None
    item_search: str = ''
    items_summary: str = ''
    first_item_code: str | None = None
    serial_numbers: list[str] = Field(default_factory=list)


class PurchaseDetailLineOut(BaseModel):
    purchase_line_id: UUID
    item_id: UUID
    item_code: str
    item_description: str
    quantity: Decimal
    unit_cost: Decimal | None
    line_date: date
    line_total: Decimal | None
    version: int
    tracking_method: str | None = None
    serial_numbers: list[str] = Field(default_factory=list)


class PurchaseDetailOut(BaseModel):
    purchase_id: UUID
    purchase_date: date
    reference_no: str | None
    supplier_id: UUID | None
    supplier_name: str | None
    notes: str | None
    status: str
    version: int
    line_count: int
    total_quantity: Decimal
    total_cost: Decimal | None
    pending_cost_lines: int
    created_by: str | None
    lines: list[PurchaseDetailLineOut]


class PurchaseHistoryLineOut(BaseModel):
    version: int
    purchase_version: int
    purchase_id: UUID
    purchase_line_id: UUID
    purchase_date: date
    line_date: date
    reference_no: str | None
    supplier_id: UUID | None
    supplier_name: str | None
    item_id: UUID
    item_code: str
    item_description: str
    quantity: Decimal
    unit_cost: Decimal | None
    status: str
    tracking_method: str | None = None
    serial_numbers: list[str] = Field(default_factory=list)
