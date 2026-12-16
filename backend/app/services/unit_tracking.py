"""Chunk 6b — shared unit-tracking helpers.

``items.tracking_method`` is the single runtime source of truth for whether an
item is tracked as individual units.  These helpers keep the FIFO-next rule
identical in the available-units endpoint and in repair part attachment.
"""
from __future__ import annotations

import uuid

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.inventory import PurchaseLot
from app.models.master import Item

TRACKING_METHODS = ("QUANTITY_FIFO", "INDIVIDUAL_UNIT", "IMEI")
UNIT_TRACKED_METHODS = ("INDIVIDUAL_UNIT", "IMEI")


def tracking_method_of(item: Item | None) -> str:
    if item is None:
        return "QUANTITY_FIFO"
    return (getattr(item, "tracking_method", None) or "QUANTITY_FIFO").strip().upper()


def is_unit_tracked(item: Item | None) -> bool:
    return tracking_method_of(item) in UNIT_TRACKED_METHODS


def fifo_next_lot_id(db: Session, *, branch_id: uuid.UUID, item_id: uuid.UUID) -> uuid.UUID | None:
    """Oldest open purchase lot for an item in a branch (FIFO order)."""
    return db.scalar(
        select(PurchaseLot.id)
        .where(
            PurchaseLot.branch_id == branch_id,
            PurchaseLot.item_id == item_id,
            PurchaseLot.remaining_quantity > 0,
        )
        .order_by(
            PurchaseLot.lot_date.asc().nulls_last(),
            PurchaseLot.created_at.asc(),
            PurchaseLot.id.asc(),
        )
        .limit(1)
    )
