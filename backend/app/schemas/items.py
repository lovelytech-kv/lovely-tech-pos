from datetime import datetime
from decimal import Decimal
from typing import Literal
from uuid import UUID
from pydantic import BaseModel, Field, ConfigDict

class CompatibilityPairIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    brand_id: UUID | None = None
    model_id: UUID | None = None
    is_primary: bool = False


class ItemCreateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    item_code: str | None = Field(default=None, max_length=30)
    description: str = Field(min_length=1, max_length=255)
    quality_description: str | None = Field(default=None, max_length=500)
    # Chunk 42 — Category is mandatory; the Item Type is an optional refinement.
    category_id: UUID
    item_type_id: UUID | None = None
    item_kind: Literal['POS', 'REPAIR', 'CONSUMABLE'] = 'POS'
    tracking_method: str | None = Field(default=None, max_length=30)
    brand: str | None = Field(default=None, max_length=100)
    model: str | None = Field(default=None, max_length=100)
    compatible_models: str | None = Field(default=None, max_length=1000)   # other models this part fits, comma separated
    # Chunk 6a — structured compatibility (repair items only; NULL = legacy).
    compatibility_mode: str | None = Field(default=None, max_length=30)
    brand_id: UUID | None = None
    model_id: UUID | None = None
    item_compatibility: list[CompatibilityPairIn] | None = None
    master_sale_price: Decimal | None = Field(default=None, ge=0)
    barcode: str | None = Field(default=None, max_length=100)
    low_stock_threshold: int = Field(default=5, ge=0, le=1000000)

class ItemUpdateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    description: str = Field(min_length=1, max_length=255)
    quality_description: str | None = Field(default=None, max_length=500)
    category_id: UUID
    item_type_id: UUID | None = None
    item_kind: Literal['POS', 'REPAIR', 'CONSUMABLE'] | None = None
    tracking_method: str | None = Field(default=None, max_length=30)
    admin_override: bool = False
    override_reason: str | None = Field(default=None, max_length=500)
    reason: str | None = Field(default=None, max_length=500)
    brand: str | None = Field(default=None, max_length=100)
    model: str | None = Field(default=None, max_length=100)
    compatible_models: str | None = Field(default=None, max_length=1000)   # other models this part fits, comma separated
    compatibility_mode: str | None = Field(default=None, max_length=30)
    brand_id: UUID | None = None
    model_id: UUID | None = None
    item_compatibility: list[CompatibilityPairIn] | None = None
    master_sale_price: Decimal | None = Field(default=None, ge=0)
    low_stock_threshold: int = Field(default=5, ge=0, le=1000000)
    version: int = Field(ge=1)

class ItemReviewIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    buy_cost: Decimal = Field(ge=0)


class PendingReviewItemOut(BaseModel):
    item_id: UUID
    item_code: str
    description: str
    category_name: str | None
    created_by: str | None
    created_at: datetime
    buy_cost: Decimal | None
    low_stock_threshold: int


class BarcodeIn(BaseModel):
    barcode: str = Field(min_length=1, max_length=100)
    is_primary: bool = False


class WarrantyDefaultIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    warranty_type: str
    duration_value: int | None = Field(default=None, ge=1)
    custom_rule: str | None = None
