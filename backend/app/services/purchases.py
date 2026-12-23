from __future__ import annotations

from datetime import date, datetime, timezone
from decimal import Decimal
import uuid, hashlib, json

from sqlalchemy import select, func
from sqlalchemy.orm import Session
from sqlalchemy.exc import IntegrityError

from app.fifo.engine import FifoEngine
from app.fifo.replay import FifoReplayError, FifoReplayService
from app.models.inventory import FifoAllocation, Purchase, PurchaseLine, PurchaseLot, SerializedUnit, StockMovement
from app.models.master import Category, Item
from app.models.security import AuditLog, IdempotencyKey
from app.services.numbering import NumberingService
from app.services.ledger import build_purchase_movements, post_ledger_entries


class PurchaseService:
    """Atomic purchase entry and private-cost completion workflow."""

    def __init__(self, session: Session):
        self.session = session
        self.fifo = FifoEngine(session)

    def create_purchase(
        self, *, branch_id: uuid.UUID, actor_user_id: uuid.UUID, purchase_date: date,
        lines: list[dict], reference_no: str | None = None, notes: str | None = None,
        supplier_id: uuid.UUID | None = None, admin_side: bool = False,
        can_assign_supplier: bool | None = None, idempotency_key: str | None = None,
    ) -> Purchase:
        if not lines:
            raise ValueError("At least one purchase line is required")
        supplier_allowed = admin_side if can_assign_supplier is None else (admin_side or can_assign_supplier)
        request_payload = {
            "branch_id": str(branch_id), "actor_user_id": str(actor_user_id), "purchase_date": purchase_date.isoformat(),
            "reference_no": reference_no.strip() if reference_no else None, "notes": notes,
            "supplier_id": str(supplier_id) if supplier_id else None, "admin_side": admin_side,
            "lines": [{k: (str(v) if isinstance(v, (Decimal, uuid.UUID, date)) else v) for k, v in sorted(x.items())} for x in lines],
        }
        request_hash = hashlib.sha256(json.dumps(request_payload, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
        if idempotency_key:
            existing = self.session.scalar(select(IdempotencyKey).where(IdempotencyKey.key == idempotency_key).with_for_update())
            if existing:
                if existing.request_hash != request_hash:
                    raise ValueError("Idempotency key was already used for a different purchase")
                if existing.response_json and existing.response_json.get("purchase_id"):
                    existing_purchase = self.session.get(Purchase, uuid.UUID(existing.response_json["purchase_id"]))
                    if existing_purchase is not None:
                        return existing_purchase
                raise ValueError("The same purchase request is currently being completed; retry after transaction finishes")
            row = IdempotencyKey(key=idempotency_key, user_id=actor_user_id, request_hash=request_hash, created_at=datetime.now(timezone.utc))
            try:
                with self.session.begin_nested():
                    self.session.add(row); self.session.flush()
            except IntegrityError:
                existing = self.session.scalar(select(IdempotencyKey).where(IdempotencyKey.key == idempotency_key).with_for_update())
                if existing is None or existing.request_hash != request_hash:
                    raise ValueError("Idempotency key conflict")
                if existing.response_json and existing.response_json.get("purchase_id"):
                    existing_purchase = self.session.get(Purchase, uuid.UUID(existing.response_json["purchase_id"]))
                    if existing_purchase is not None:
                        return existing_purchase
                raise ValueError("The same purchase request is currently being completed; retry after transaction finishes")
        if supplier_id is not None:
            supplier = self.session.scalar(select(__import__('app.models.master', fromlist=['Supplier']).Supplier).where(
                __import__('app.models.master', fromlist=['Supplier']).Supplier.id == supplier_id,
                __import__('app.models.master', fromlist=['Supplier']).Supplier.is_active.is_(True),
            ))
            if supplier is None:
                raise ValueError("Active supplier not found")
            if not supplier_allowed:
                raise ValueError("Supplier assignment requires PURCHASE_SUPPLIER_VIEW permission")
        purchase = Purchase(
            branch_id=branch_id,
            reference_no=reference_no.strip() if reference_no else None,
            supplier_id=supplier_id if supplier_allowed else None,
            purchase_date=purchase_date,
            status="PENDING_COST",
            notes=notes,
        )
        self.session.add(purchase)
        self.session.flush()
        seen_serials: set[str] = set()
        pending_cost = False
        for raw in lines:
            item_id = raw["item_id"]
            quantity = Decimal(raw["quantity"])
            if quantity <= 0:
                raise ValueError("Purchase quantity must be greater than zero")
            # Cashier purchases never carry a buy cost, even if one is posted directly.
            unit_cost = None
            if admin_side and raw.get("unit_cost") is not None:
                unit_cost = Decimal(str(raw["unit_cost"]))
                if unit_cost < 0:
                    raise ValueError("Purchase cost cannot be negative")
            item = self.session.scalar(select(Item).where(Item.id == item_id, Item.is_active.is_(True)).with_for_update())
            if not item:
                raise ValueError("Active item not found")
            serials = self._validate_serials(branch_id, item, quantity, raw.get("serial_numbers"), seen_serials)
            line_date = raw.get("line_date") or purchase_date
            line = PurchaseLine(
                purchase_id=purchase.id, item_id=item.id, quantity=quantity,
                unit_cost=unit_cost, line_date=line_date, notes=raw.get("notes"),
            )
            self.session.add(line)
            self.session.flush()
            # Requirements: stock increases immediately even when cost is unknown.
            # The positive movement has no FIFO lot until Admin completes the cost.
            self.session.add(StockMovement(
                branch_id=branch_id, item_id=item.id, source_type="PURCHASE_PENDING",
                source_id=purchase.id, quantity_delta=quantity,
                occurred_at=datetime.combine(line_date, datetime.min.time(), tzinfo=timezone.utc),
                reason="Purchase entered before cost completion",
            ))
            lot = None
            if unit_cost is not None:
                # Admin entered the buy cost during purchase entry: create the FIFO lot in
                # the same transaction (stock movement already recorded above).
                lot = self.fifo.create_purchase_lot(
                    branch_id=branch_id, purchase_line_id=line.id, item_id=item.id,
                    quantity=quantity, unit_cost=unit_cost, lot_date=line_date,
                    movement_source_id=purchase.id, create_stock_movement=False,
                )
                item.buy_cost = unit_cost
                item.needs_admin_review = False
                self.session.add(AuditLog(
                    branch_id=branch_id, actor_user_id=actor_user_id, action_type="PURCHASE_COST_COMPLETED",
                    entity_type="PURCHASE_LINE", entity_id=line.id,
                    timestamp=datetime.now(timezone.utc), after_json={"unit_cost": str(unit_cost), "lot_id": str(lot.id)},
                    source_transaction_id=purchase.id,
                ))
            else:
                pending_cost = True
                # No known buy cost: Admin must review the item before profit reporting trusts it.
                if item.buy_cost is None:
                    item.needs_admin_review = True
            # Chunk 5 — every IMEI remembers its purchase line, and its lot when the
            # cost is already known. Pending-cost units are attached to the lot in
            # complete_line_cost() once that line's cost is completed.
            for serial in serials:
                self.session.add(SerializedUnit(
                    branch_id=branch_id, item_id=item.id, serial_number=serial,
                    status="IN_STOCK", purchase_line_id=line.id,
                    purchase_lot_id=lot.id if lot is not None else None,
                ))
        purchase.status = "PENDING_COST" if pending_cost else "COMPLETED"
        self.session.add(AuditLog(
            branch_id=branch_id, actor_user_id=actor_user_id, action_type="PURCHASE_CREATED",
            entity_type="PURCHASE", entity_id=purchase.id, timestamp=datetime.now(timezone.utc),
            after_json={"status": purchase.status, "line_count": len(lines)},
            source_transaction_id=purchase.id,
        ))
        self.session.flush()
        post_ledger_entries(self.session, build_purchase_movements(purchase))
        if idempotency_key:
            idem = self.session.scalar(select(IdempotencyKey).where(IdempotencyKey.key == idempotency_key).with_for_update())
            if idem is not None:
                idem.response_json = {"purchase_id": str(purchase.id), "reference_no": purchase.reference_no}
                idem.completed_at = datetime.now(timezone.utc)
        return purchase

    def _generate_unit_codes(self, branch_id, item: Item, quantity: int, seen: set[str]) -> list[str]:
        """Chunk 6b — auto-generate unit codes for INDIVIDUAL_UNIT purchases."""
        category = self.session.get(Category, item.category_id) if item.category_id else None
        prefix = None
        if category is not None:
            prefix = (category.unit_prefix or category.code_prefix or "").strip().upper() or None
        if not prefix:
            alpha = "".join(ch for ch in (item.item_code or "") if ch.isalpha())[:3].upper()
            prefix = alpha or None
        if not prefix:
            raise ValueError("Cannot generate unit codes: set a unit_prefix on the category.")
        codes: list[str] = []
        for _ in range(quantity):
            for _attempt in range(10000):
                code = NumberingService.next_number(
                    self.session, f"UNIT:{prefix}", str(branch_id),
                    label=prefix, sep="", width=5,
                )
                if code in seen:
                    continue
                exists = self.session.scalar(select(SerializedUnit.id).where(
                    SerializedUnit.branch_id == branch_id,
                    SerializedUnit.serial_number == code,
                ))
                if exists is not None:
                    continue
                break
            else:
                raise ValueError("Could not allocate a free unit code")
            seen.add(code)
            codes.append(code)
        return codes

    def _validate_serials(self, branch_id, item: Item, quantity: Decimal, raw_serials, seen: set[str]) -> list[str]:
        """Validate IMEI/serial input according to items.tracking_method (Chunk 6b)."""
        tracking_method = (item.tracking_method or "QUANTITY_FIFO").strip().upper()
        cleaned = [str(x).strip().upper() for x in (raw_serials or []) if str(x).strip()]
        if tracking_method == "QUANTITY_FIFO":
            # Legacy/plain FIFO items ignore serial input; they are not unit tracked.
            return []
        if tracking_method == "INDIVIDUAL_UNIT":
            if cleaned or (raw_serials and any(str(x).strip() for x in raw_serials)):
                raise ValueError("INDIVIDUAL_UNIT items auto-generate unit codes")
            if quantity != quantity.to_integral_value():
                raise ValueError(f"INDIVIDUAL_UNIT item {item.item_code} must be purchased in whole units")
            return self._generate_unit_codes(branch_id, item, int(quantity), seen)
        # IMEI tracking keeps the existing one-IMEI-per-unit workflow.
        if quantity != quantity.to_integral_value():
            raise ValueError(f"Serialized item {item.item_code} must be purchased in whole units")
        if len(cleaned) != int(quantity):
            raise ValueError(f"{item.item_code} needs exactly {int(quantity)} IMEI/serial number(s); {len(cleaned)} entered")
        for serial in cleaned:
            if len(serial) > 100:
                raise ValueError("IMEI/serial number is too long")
            if serial in seen:
                raise ValueError(f"IMEI/serial {serial} is entered more than once")
            seen.add(serial)
        taken = self.session.scalars(select(SerializedUnit.serial_number).where(
            SerializedUnit.branch_id == branch_id, SerializedUnit.serial_number.in_(cleaned))).all()
        if taken:
            raise ValueError(f"IMEI/serial already exists in the system: {', '.join(sorted(taken))}")
        return cleaned

    def _lock_item(self, item_id: uuid.UUID) -> Item:
        """H10 — take the same Item row lock sales take before touching FIFO.

        Lock order matches services/sales.py:_lock_item(): Item first, then
        lot/allocation rows. This serialises cost completion against a
        concurrent sale so NEGATIVE_STOCK reconciliation cannot miss a sale
        allocation that is being created at the same time.
        """
        item = self.session.scalar(select(Item).where(Item.id == item_id).with_for_update())
        if item is None:
            raise ValueError("Item not found for purchase line")
        return item

    def complete_line_cost(self, *, purchase: Purchase, line: PurchaseLine, unit_cost: Decimal, actor_user_id: uuid.UUID | None = None) -> None:
        # H10 — item lock must be held before PurchaseLot creation / negative
        # stock reconciliation. Deterministic order: Item row first.
        item = self._lock_item(line.item_id)
        if purchase.status not in {"PENDING_COST", "COMPLETED"}:
            raise ValueError(f"Purchase cannot receive cost in status {purchase.status}")
        if line.quantity <= 0:
            raise ValueError("Purchase quantity must be greater than zero")
        if unit_cost < 0:
            raise ValueError("Purchase cost cannot be negative")
        if line.unit_cost is not None:
            if line.unit_cost == unit_cost:
                raise ValueError("Purchase cost is already completed for this line")
            raise ValueError("Changing an existing purchase cost requires controlled correction/recalculation")

        line.unit_cost = unit_cost
        # Keep the item master in sync: latest known buy cost clears the review flag.
        item.buy_cost = unit_cost
        item.needs_admin_review = False
        lot = self.fifo.create_purchase_lot(
            branch_id=purchase.branch_id, purchase_line_id=line.id, item_id=line.item_id,
            quantity=line.quantity, unit_cost=unit_cost, lot_date=line.line_date,
            movement_source_id=purchase.id, create_stock_movement=False,
        )
        # Chunk 5 — attach this line's pending-cost IMEI units to the lot that was
        # just created so later sales can use each unit's actual purchase cost.
        units = self.session.scalars(
            select(SerializedUnit)
            .where(
                SerializedUnit.purchase_line_id == line.id,
                SerializedUnit.purchase_lot_id.is_(None),
            )
            .with_for_update()
        ).all()
        for unit in units:
            unit.purchase_lot_id = lot.id
        remaining = self.session.scalar(select(func.count(PurchaseLine.id)).where(
            PurchaseLine.purchase_id == purchase.id, PurchaseLine.unit_cost.is_(None)))
        purchase.status = "COMPLETED" if not remaining else "PENDING_COST"
        self.session.add(AuditLog(
            branch_id=purchase.branch_id, actor_user_id=actor_user_id,
            action_type="PURCHASE_COST_COMPLETED", entity_type="PURCHASE_LINE", entity_id=line.id,
            timestamp=datetime.now(timezone.utc), after_json={"unit_cost": str(unit_cost), "lot_id": str(lot.id)},
            source_transaction_id=purchase.id,
        ))
        self.session.flush()
        post_ledger_entries(self.session, build_purchase_movements(purchase))

    def update_purchase_date(
        self, *, purchase: Purchase, new_date: date, reason: str,
        actor_user_id: uuid.UUID | None = None,
    ) -> date:
        """Correct the purchase document date and keep its FIFO lots aligned.

        ``purchase_date`` is what the history/report UI shows, while ``lot_date``
        drives exact FIFO ordering. A date edit must therefore update both. Lines
        that already carry an individually-corrected date are left untouched so a
        purchase-level edit cannot silently overwrite a line-specific correction.
        """
        if not reason.strip():
            raise ValueError("Correction reason is required")
        old_date = purchase.purchase_date
        if old_date == new_date:
            raise ValueError("Purchase date is already the requested value")

        lines = list(self.session.scalars(
            select(PurchaseLine).where(PurchaseLine.purchase_id == purchase.id).with_for_update()
        ))
        replay_lots: list[PurchaseLot] = []
        updated_line_count = 0
        for line in lines:
            if line.line_date != old_date:
                continue
            updated_line_count += 1
            line.line_date = new_date
            lot = self.session.scalar(
                select(PurchaseLot).where(PurchaseLot.purchase_line_id == line.id).with_for_update()
            )
            if lot is None:
                continue
            lot.lot_date = new_date
            has_allocations = self.session.scalar(
                select(FifoAllocation.id).where(FifoAllocation.purchase_lot_id == lot.id).limit(1)
            ) is not None
            if has_allocations:
                replay_lots.append(lot)

        # Autoflush is disabled for this app; replay must see the new lot_date
        # values in the database when it rebuilds FIFO order.
        self.session.flush()
        # Rebuild FIFO deterministically for every affected item before committing.
        replayed_items: set[tuple[uuid.UUID, uuid.UUID]] = set()
        for lot in replay_lots:
            key = (lot.branch_id, lot.item_id)
            if key in replayed_items:
                continue
            replayed_items.add(key)
            try:
                FifoReplayService(self.session).replay_item(
                    branch_id=lot.branch_id, item_id=lot.item_id, reason=reason,
                )
            except FifoReplayError as exc:
                # The route rolls the whole transaction back, so a blocked replay
                # never leaves a half-updated purchase date behind.
                raise ValueError(f"Purchase date correction could not recalculate FIFO: {exc}") from exc
        # Replay can move allocations between lots; refresh the denormalised
        # sale/repair totals that depend on every affected item's lots.
        from app.services.purchase_correction import recalculate_dependent_costs
        for branch_id, item_id in replayed_items:
            item_lots = list(self.session.scalars(
                select(PurchaseLot).where(
                    PurchaseLot.branch_id == branch_id,
                    PurchaseLot.item_id == item_id,
                )
            ))
            for item_lot in item_lots:
                recalculate_dependent_costs(self.session, item_lot.id, Decimal(item_lot.unit_cost))

        purchase.purchase_date = new_date
        purchase.version += 1
        self.session.add(AuditLog(
            branch_id=purchase.branch_id, actor_user_id=actor_user_id,
            action_type="PURCHASE_DATE_CORRECTED", entity_type="PURCHASE", entity_id=purchase.id,
            timestamp=datetime.now(timezone.utc), reason=reason,
            before_json={"purchase_date": old_date.isoformat()},
            after_json={
                "purchase_date": new_date.isoformat(),
                "updated_line_count": updated_line_count,
                "replayed_items": len(replayed_items),
            },
            source_transaction_id=purchase.id,
        ))
        self.session.flush()
        return old_date
