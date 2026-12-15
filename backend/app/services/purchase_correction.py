from __future__ import annotations

from datetime import date, datetime, timezone
from decimal import Decimal

from sqlalchemy import select, func
from sqlalchemy.orm import Session

from app.models.inventory import Purchase, PurchaseLine, PurchaseLot, FifoAllocation, StockMovement
from app.models.master import Item, ItemType
from app.models.security import AuditLog
from app.models.sales import Payment, Repair, RepairPart, Return, ReturnLine, Sale, SaleLine
from app.fifo.replay import FifoReplayService, FifoReplayError
from app.services.ledger import (
    REPAIR_POSTING_STATUSES,
    adjust_source_amount,
    build_purchase_movements,
    build_repair_delivered_movements,
    build_return_movements,
    build_sale_movements,
    has_source_entries,
)


class PurchaseCorrectionError(ValueError):
    pass


_COST_ALLOCATION_STATUSES = {"ALLOCATED", "RECONCILED", "RETURN_RESTORED", "REPAIR_RETURN", "REPLAYED"}


def recalculate_dependent_costs(session: Session, lot_id, new_cost: Decimal) -> dict:
    """Reprice every persisted FIFO allocation belonging to one purchase lot.

    Quantity lineage is deliberately untouched. Only the cost value flowing from
    the corrected lot is recalculated, then denormalized document totals are
    refreshed so reports remain consistent.
    """
    allocations = list(session.scalars(
        select(FifoAllocation).where(
            FifoAllocation.purchase_lot_id == lot_id,
            FifoAllocation.allocation_status.in_(_COST_ALLOCATION_STATUSES),
        ).with_for_update()
    ))
    affected_sales: set = set()
    affected_sale_lines: set = set()
    affected_parts: set = set()
    affected_repairs: set = set()
    changed_quantity = Decimal("0")
    for allocation in allocations:
        allocation.allocated_unit_cost = Decimal(new_cost)
        changed_quantity += Decimal(allocation.allocated_quantity)
        movement = session.scalar(select(StockMovement).where(StockMovement.id == allocation.stock_movement_id))
        if movement is None:
            continue
        if movement.source_type == "SALE":
            line = session.scalar(select(SaleLine).where(SaleLine.id == movement.source_id))
            if line:
                affected_sales.add(line.sale_id)
                affected_sale_lines.add(line.id)
        elif movement.source_type == "REPAIR_PART":
            # REPAIR_PART movements store the RepairPart id in source_id.
            affected_parts.add(movement.source_id)

    # autoflush is disabled for this app: persist the repriced allocations before re-summing them.
    session.flush()
    # Refresh every affected sale from its actual FIFO allocations.
    for sale_id in affected_sales:
        sale = session.scalar(select(Sale).where(Sale.id == sale_id).with_for_update())
        if not sale:
            continue
        line_ids = list(session.scalars(select(SaleLine.id).where(SaleLine.sale_id == sale.id)))
        movement_ids = list(session.scalars(select(StockMovement.id).where(StockMovement.source_type == "SALE", StockMovement.source_id.in_(line_ids))))
        sale_cost = session.scalar(
            select(func.coalesce(func.sum(FifoAllocation.allocated_quantity * FifoAllocation.allocated_unit_cost), 0))
            .where(FifoAllocation.stock_movement_id.in_(movement_ids), FifoAllocation.allocated_unit_cost.is_not(None))
        ) if movement_ids else Decimal("0")
        sale.total_cost = Decimal(sale_cost or 0).quantize(Decimal("0.01"))

    # RepairPart stores its FIFO cost as a denormalized field for quick display.
    for part_id in affected_parts:
        part = session.scalar(select(RepairPart).where(RepairPart.id == part_id).with_for_update())
        if not part:
            continue
        movement_id = part.stock_movement_id
        total = session.scalar(
            select(func.coalesce(func.sum(FifoAllocation.allocated_quantity * FifoAllocation.allocated_unit_cost), 0))
            .where(FifoAllocation.stock_movement_id == movement_id, FifoAllocation.allocated_unit_cost.is_not(None))
        ) if movement_id else Decimal("0")
        part.fifo_cost = Decimal(total or 0).quantize(Decimal("0.01"))
        affected_repairs.add(part.repair_id)

    affected_returns: set = set()
    if affected_sale_lines:
        affected_returns = set(session.scalars(
            select(ReturnLine.return_id)
            .join(Return, Return.id == ReturnLine.return_id)
            .where(
                ReturnLine.original_sale_line_id.in_(affected_sale_lines),
                Return.status == "COMPLETED",
            )
        ))

    session.flush()
    _post_cost_adjustments(
        session, lot_id, affected_sales,
        affected_repair_ids=affected_repairs,
        affected_return_ids=affected_returns,
    )
    return {
        "allocation_count": len(allocations),
        "quantity": changed_quantity,
        "sale_count": len(affected_sales),
        "repair_part_count": len(affected_parts),
    }


def _adjust_rows(session: Session, rows: list[dict]) -> int:
    """Append ledger adjustments for rows whose underlying amount changed."""
    posted = 0
    for row in rows:
        # Only correct sources that have already been posted. A source that has
        # not posted yet will pick up the new amount through its normal posting
        # path, so adjusting now would double-count it.
        if not has_source_entries(session, row["source_type"], row["source_id"]):
            continue
        posted += adjust_source_amount(
            session,
            branch_id=row["branch_id"],
            source_type=row["source_type"],
            source_id=row["source_id"],
            movement_kind=row["movement_kind"],
            expected_amount=row["amount"],
            payment_method=row["payment_method"],
            is_reversal=row["is_reversal"],
            occurred_at=row["occurred_at"],
            entry_date=row["entry_date"],
            notes=f"Cost correction for {row.get('source_ref') or row['source_id']}",
            created_by=row.get("created_by"),
        )
    return posted


def _post_cost_adjustments(
    session: Session, lot_id, affected_sale_ids=(),
    *, affected_repair_ids=(), affected_return_ids=(),
) -> None:
    """Keep the append-only ledger aligned after a purchase cost correction."""
    lot = session.get(PurchaseLot, lot_id)
    if lot is not None:
        line = session.get(PurchaseLine, lot.purchase_line_id)
        purchase = session.get(Purchase, line.purchase_id) if line is not None else None
        if purchase is not None:
            _adjust_rows(session, build_purchase_movements(purchase))

    for sale_id in affected_sale_ids:
        sale = session.get(Sale, sale_id)
        # A voided sale's original and reversal movements net to zero and are
        # excluded from the reconciliation totals, so they need no adjustment.
        if sale is None or sale.status != "COMPLETED":
            continue
        lines = list(session.scalars(select(SaleLine).where(SaleLine.sale_id == sale.id)))
        payments = list(session.scalars(select(Payment).where(Payment.sale_id == sale.id)))
        _adjust_rows(session, build_sale_movements(sale, lines, payments))

    for repair_id in affected_repair_ids:
        repair = session.get(Repair, repair_id)
        if repair is None or repair.status not in REPAIR_POSTING_STATUSES:
            continue
        parts = list(session.scalars(select(RepairPart).where(RepairPart.repair_id == repair.id)))
        _adjust_rows(session, build_repair_delivered_movements(repair, parts))

    for return_id in affected_return_ids:
        ret = session.get(Return, return_id)
        if ret is None or ret.status != "COMPLETED":
            continue
        lines = list(session.scalars(select(ReturnLine).where(ReturnLine.return_id == ret.id)))
        _adjust_rows(session, build_return_movements(ret, lines))


class PurchaseCorrectionService:
    def __init__(self, session: Session):
        self.session = session

    def change_cost(self, *, purchase_line: PurchaseLine, new_cost: Decimal, reason: str, actor_user_id=None):
        if new_cost < 0:
            raise PurchaseCorrectionError("Purchase cost cannot be negative")
        if not reason.strip():
            raise PurchaseCorrectionError("Correction reason is required")
        lot = self.session.scalar(
            select(PurchaseLot).where(PurchaseLot.purchase_line_id == purchase_line.id).with_for_update()
        )
        if lot is None:
            raise PurchaseCorrectionError("Purchase lot not found")
        old = Decimal(lot.unit_cost)
        if old == Decimal(new_cost):
            raise PurchaseCorrectionError("Purchase cost is already the requested value")
        allocation_exists = self.session.scalar(
            select(FifoAllocation.id).where(
                FifoAllocation.purchase_lot_id == lot.id,
                FifoAllocation.allocation_status.in_(_COST_ALLOCATION_STATUSES),
            ).limit(1)
        ) is not None
        lot.unit_cost = Decimal(new_cost)
        purchase_line.unit_cost = Decimal(new_cost)
        recalculation = recalculate_dependent_costs(self.session, lot.id, Decimal(new_cost)) if allocation_exists else {
            "allocation_count": 0, "quantity": Decimal("0"), "sale_count": 0, "repair_part_count": 0
        }
        # No allocations means recalculate was not called, but the purchase row
        # itself still needs its ledger amount corrected.
        if not allocation_exists:
            _post_cost_adjustments(self.session, lot.id)
        if actor_user_id:
            self.session.add(AuditLog(
                branch_id=lot.branch_id, actor_user_id=actor_user_id,
                action_type="PURCHASE_COST_RECALCULATED" if allocation_exists else "PURCHASE_COST_CORRECTED",
                entity_type="PURCHASE_LINE", entity_id=purchase_line.id,
                timestamp=datetime.now(timezone.utc), reason=reason,
                before_json={"unit_cost": str(old)},
                after_json={"unit_cost": str(new_cost), **{k: str(v) for k, v in recalculation.items() if k == "quantity"}},
                source_transaction_id=purchase_line.id,
            ))
        self.session.flush()
        return old, lot, recalculation


    def change_quantity(self, *, purchase_line: PurchaseLine, new_quantity: Decimal, reason: str, actor_user_id=None):
        if new_quantity <= 0:
            raise PurchaseCorrectionError("Purchase quantity must be greater than zero")
        if not reason.strip():
            raise PurchaseCorrectionError("Correction reason is required")
        line = self.session.scalar(select(PurchaseLine).where(PurchaseLine.id == purchase_line.id).with_for_update())
        lot = self.session.scalar(select(PurchaseLot).where(PurchaseLot.purchase_line_id == purchase_line.id).with_for_update())
        if line is None or lot is None:
            raise PurchaseCorrectionError("Purchase line/lot not found")
        item_type = self.session.scalar(select(ItemType).join(Item, Item.item_type_id == ItemType.id).where(Item.id == line.item_id))
        if item_type is not None and item_type.is_serialized:
            raise PurchaseCorrectionError("Quantity of a serialized (IMEI) purchase line cannot be changed; each unit is tracked by its IMEI/serial")
        old = Decimal(line.quantity); new = Decimal(new_quantity)
        if old == new:
            raise PurchaseCorrectionError("Purchase quantity is already the requested value")
        consumed = old - Decimal(lot.remaining_quantity)
        if new < consumed:
            raise PurchaseCorrectionError("Quantity cannot be reduced below quantity already consumed by FIFO")
        now = datetime.now(timezone.utc)
        delta = new - old
        if delta > 0:
            line.quantity = new; lot.original_quantity = new; lot.remaining_quantity = Decimal(lot.remaining_quantity) + delta
            movement = StockMovement(branch_id=lot.branch_id, item_id=lot.item_id, source_type="PURCHASE_CORRECTION", source_id=line.id, quantity_delta=delta, occurred_at=now, reason=reason)
            self.session.add(movement); self.session.flush()
            # New quantity first reconciles older negative stock before becoming available FIFO.
            self._reconcile_new_purchase_quantity(lot, delta, now)
            recalculate_dependent_costs(self.session, lot.id, lot.unit_cost)
        else:
            reduce_qty = -delta
            line.quantity = new; lot.original_quantity = new
            lot.remaining_quantity = Decimal(lot.remaining_quantity) - reduce_qty
            lot.is_closed = lot.remaining_quantity == 0
            movement = StockMovement(branch_id=lot.branch_id, item_id=lot.item_id, source_type="PURCHASE_CORRECTION", source_id=line.id, quantity_delta=-reduce_qty, occurred_at=now, reason=reason)
            self.session.add(movement); self.session.flush()
            self.session.add(FifoAllocation(stock_movement_id=movement.id, purchase_lot_id=lot.id, allocated_quantity=reduce_qty, allocated_unit_cost=lot.unit_cost, allocation_status="PURCHASE_QUANTITY_CORRECTION", created_at=now))
        # Keep the purchase CASH_OUT ledger aligned with the corrected total
        # (the increase path also refreshes dependent costs above; the second
        # adjustment check is a no-op when already aligned).
        self.session.flush()
        _post_cost_adjustments(self.session, lot.id)
        if actor_user_id:
            self.session.add(AuditLog(branch_id=lot.branch_id, actor_user_id=actor_user_id, action_type="PURCHASE_QUANTITY_CORRECTED", entity_type="PURCHASE_LINE", entity_id=line.id, timestamp=now, reason=reason, before_json={"quantity":str(old)}, after_json={"quantity":str(new)}, source_transaction_id=line.id))
        self.session.flush()
        return old, new, lot

    def _reconcile_new_purchase_quantity(self, lot: PurchaseLot, quantity: Decimal, as_of: datetime):
        # Reuse the same deterministic negative-stock ordering as a normal purchase.
        from app.fifo.engine import FifoEngine
        FifoEngine(self.session)._reconcile_negative_stock(branch_id=lot.branch_id, item_id=lot.item_id, lot=lot, as_of=as_of)

    def change_date(self, *, purchase_line: PurchaseLine, new_date: date, reason: str, actor_user_id=None):
        if not reason.strip():
            raise PurchaseCorrectionError("Correction reason is required")
        lot = self.session.scalar(select(PurchaseLot).where(PurchaseLot.purchase_line_id == purchase_line.id).with_for_update())
        if lot is None:
            raise PurchaseCorrectionError("Purchase lot not found")
        purchase = self.session.get(Purchase, purchase_line.purchase_id)
        allocations = self.session.scalar(
            select(FifoAllocation.id).where(FifoAllocation.purchase_lot_id == lot.id, FifoAllocation.allocation_status.in_(_COST_ALLOCATION_STATUSES)).limit(1)
        )
        old = lot.lot_date
        old_line_date = purchase_line.line_date
        old_purchase_date = purchase.purchase_date if purchase is not None else None
        try:
            if allocations is not None:
                # The correction is safe only when every positive stock movement for
                # this item is purchase-backed. Otherwise replay would lose return /
                # replacement / adjustment lineage and is deliberately rejected.
                if not __import__('app.fifo.replay', fromlist=['can_replay_purchase_fifo']).can_replay_purchase_fifo(self.session, branch_id=lot.branch_id, item_id=lot.item_id):
                    raise PurchaseCorrectionError("Purchase date correction is blocked because non-purchase stock lineage exists for this item")
                lot.lot_date = new_date
                purchase_line.line_date = new_date
                if purchase is not None:
                    purchase.purchase_date = new_date
                    purchase.version += 1
                # Autoflush is disabled for this app; replay must see the new
                # lot_date in the database when it rebuilds the FIFO order.
                self.session.flush()
                FifoReplayService(self.session).replay_item(branch_id=lot.branch_id, item_id=lot.item_id, reason=reason)
                # Replay can move allocations between lots, so refresh the
                # denormalised sale/repair costs for every lot of the item.
                item_lots = list(self.session.scalars(
                    select(PurchaseLot).where(
                        PurchaseLot.branch_id == lot.branch_id,
                        PurchaseLot.item_id == lot.item_id,
                    )
                ))
                for item_lot in item_lots:
                    recalculate_dependent_costs(self.session, item_lot.id, Decimal(item_lot.unit_cost))
            else:
                lot.lot_date = new_date
                purchase_line.line_date = new_date
                if purchase is not None:
                    purchase.purchase_date = new_date
                    purchase.version += 1
        except FifoReplayError as exc:
            lot.lot_date = old
            purchase_line.line_date = old_line_date
            if purchase is not None:
                purchase.purchase_date = old_purchase_date
                purchase.version -= 1
            raise PurchaseCorrectionError(str(exc)) from exc
        if actor_user_id:
            self.session.add(AuditLog(branch_id=lot.branch_id, actor_user_id=actor_user_id, action_type="PURCHASE_DATE_CORRECTED", entity_type="PURCHASE_LINE", entity_id=purchase_line.id, timestamp=datetime.now(timezone.utc), reason=reason, before_json={"line_date": old.isoformat()}, after_json={"line_date": new_date.isoformat()}, source_transaction_id=purchase_line.id))
            if purchase is not None:
                self.session.add(AuditLog(branch_id=lot.branch_id, actor_user_id=actor_user_id, action_type="PURCHASE_DATE_CORRECTED", entity_type="PURCHASE", entity_id=purchase.id, timestamp=datetime.now(timezone.utc), reason=reason, before_json={"purchase_date": old_purchase_date.isoformat()}, after_json={"purchase_date": new_date.isoformat()}, source_transaction_id=purchase.id))
        self.session.flush()
        return old, lot
