"""Resolve the original cost history for a warranty claim.

Warranty replacements and shop-held damage write-offs must be valued from the
original sale/claim history instead of consuming the shop's sellable FIFO lots.
The helpers here are read-only and shared by the warranty service (replacement
cost pool) and the ledger builder (held-item damage/loss cost).
"""
from __future__ import annotations

from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models.inventory import FifoAllocation, PurchaseLot, SerializedUnit, StockMovement
from app.models.warranty import ProductWarranty, WarrantyClaim

ZERO = Decimal("0")


def resolve_claim_unit_cost(session: Session, claim: WarrantyClaim) -> Decimal:
    """Best original unit cost for a claimed item, tracing the claim history first.

    Order:
      1. The sold serialized unit's purchase lot (IMEI-tracked sale warranty).
      2. The sale line's FIFO consumption allocations (weighted average unit cost).
      3. The latest purchase lot / costed allocation for the same branch + item.
      4. Zero when the item has no cost history yet.
    """
    if claim is None:
        return ZERO

    if claim.product_warranty_id:
        warranty = session.get(ProductWarranty, claim.product_warranty_id)
        if warranty is not None:
            if warranty.serialized_unit_id:
                unit = session.get(SerializedUnit, warranty.serialized_unit_id)
                if unit is not None and unit.purchase_lot_id:
                    lot = session.get(PurchaseLot, unit.purchase_lot_id)
                    if lot is not None and lot.unit_cost is not None:
                        return Decimal(lot.unit_cost)
            if warranty.sale_line_id:
                movement = session.scalar(
                    select(StockMovement)
                    .where(
                        StockMovement.source_type == "SALE",
                        StockMovement.source_id == warranty.sale_line_id,
                    )
                    .order_by(StockMovement.occurred_at.desc(), StockMovement.id.desc())
                    .limit(1)
                )
                if movement is not None:
                    qty_sum, cost_sum = session.execute(
                        select(
                            func.coalesce(func.sum(FifoAllocation.allocated_quantity), 0),
                            func.coalesce(func.sum(
                                FifoAllocation.allocated_quantity * FifoAllocation.allocated_unit_cost
                            ), 0),
                        ).where(
                            FifoAllocation.stock_movement_id == movement.id,
                            FifoAllocation.allocated_unit_cost.is_not(None),
                        )
                    ).one()
                    qty = Decimal(qty_sum or 0)
                    if qty > ZERO:
                        return Decimal(cost_sum or 0) / qty

    latest = session.scalar(
        select(PurchaseLot)
        .where(
            PurchaseLot.branch_id == claim.branch_id,
            PurchaseLot.item_id == claim.item_id,
        )
        .order_by(PurchaseLot.lot_date.desc(), PurchaseLot.created_at.desc(), PurchaseLot.id.desc())
        .limit(1)
    )
    if latest is not None and latest.unit_cost is not None:
        return Decimal(latest.unit_cost)

    alloc = session.scalar(
        select(FifoAllocation)
        .join(StockMovement, StockMovement.id == FifoAllocation.stock_movement_id)
        .where(
            StockMovement.branch_id == claim.branch_id,
            StockMovement.item_id == claim.item_id,
            FifoAllocation.allocated_unit_cost.is_not(None),
        )
        .order_by(FifoAllocation.created_at.desc())
        .limit(1)
    )
    if alloc is not None and alloc.allocated_unit_cost is not None:
        return Decimal(alloc.allocated_unit_cost)
    return ZERO
