"""Chunk 16o Fix 4 — Repair Warranty Claims service.

Uses existing shop stock (FIFO / SerializedUnit / StockMovement / FifoAllocation),
existing DamageLossRecord flow, and existing RepairPayment / LedgerEntry rules.
There is NO separate replacement pool.
"""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal, ROUND_HALF_UP

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.core.phone import normalize_phone
from app.core.time import today_local
from app.fifo.engine import FifoEngine
from app.models.inventory import (
    DamageLossRecord,
    FifoAllocation,
    PurchaseLot,
    SerializedUnit,
    StockMovement,
)
from app.models.master import Item
from app.models.sales import (
    Repair,
    RepairPart,
    RepairPayment,
    RepairWarranty,
    RepairWarrantyClaim,
)
from app.models.security import AuditLog
from app.services.ledger import (
    _movement,
    build_damage_loss_movements,
    build_repair_payment_movements,
    post_ledger_entries,
)
from app.services.numbering import NumberingService
from app.services.warranty_calculator import CHECKING_ONLY_DAYS, warranty_status

CENT = Decimal("0.01")
ZERO = Decimal("0")


class RepairWarrantyClaimError(ValueError):
    pass


class RepairWarrantyClaimService:
    def __init__(self, session: Session):
        self.session = session
        self.fifo = FifoEngine(session)

    @staticmethod
    def money(v: Decimal | None) -> Decimal:
        return Decimal(v or 0).quantize(CENT, rounding=ROUND_HALF_UP)

    def _effective_expiry(self, rw: RepairWarranty):
        if rw.expiry_date is not None:
            return rw.expiry_date
        period = (rw.warranty_period or "").strip().upper()
        if period in {"CHECKING ONLY", "CHECKING"}:
            return rw.start_date + timedelta(days=CHECKING_ONLY_DAYS)
        return None

    def _audit(
        self,
        *,
        branch_id: uuid.UUID,
        actor_user_id: uuid.UUID,
        action_type: str,
        claim: RepairWarrantyClaim,
        after_json: dict,
        reason: str | None = None,
        now: datetime | None = None,
    ) -> None:
        ts = now or datetime.now(timezone.utc)
        self.session.add(
            AuditLog(
                branch_id=branch_id,
                actor_user_id=actor_user_id,
                action_type=action_type,
                entity_type="REPAIR_WARRANTY_CLAIM",
                entity_id=claim.id,
                timestamp=ts,
                reason=reason,
                after_json=after_json,
                source_transaction_id=claim.id,
            )
        )
        # Mirror onto the repair timeline so staff see claims in repair history.
        self.session.add(
            AuditLog(
                branch_id=branch_id,
                actor_user_id=actor_user_id,
                action_type=action_type,
                entity_type="REPAIR",
                entity_id=claim.repair_id,
                timestamp=ts,
                reason=reason,
                after_json={**after_json, "claim_id": str(claim.id), "claim_no": claim.claim_no},
                source_transaction_id=claim.id,
            )
        )

    def create_claim(
        self,
        *,
        repair_warranty_id: uuid.UUID,
        branch_id: uuid.UUID,
        actor_user_id: uuid.UUID,
        reported_issue: str,
        repair_part_id: uuid.UUID | None = None,
        defective_item_id: uuid.UUID | None = None,
    ) -> RepairWarrantyClaim:
        issue = (reported_issue or "").strip()
        if len(issue) < 2:
            raise RepairWarrantyClaimError("Reported issue is required")

        row = self.session.execute(
            select(RepairWarranty, Repair)
            .join(Repair, Repair.id == RepairWarranty.repair_id)
            .where(RepairWarranty.id == repair_warranty_id, Repair.branch_id == branch_id)
            .with_for_update()
        ).first()
        if row is None:
            raise RepairWarrantyClaimError("Repair warranty not found")
        rw, repair = row

        eff_expiry = self._effective_expiry(rw)
        current_status = warranty_status(
            rw.start_date, eff_expiry, today_local(), warranty_type=rw.warranty_period
        )
        if current_status != "ACTIVE":
            if current_status == "EXPIRED":
                rw.status = "EXPIRED"
            raise RepairWarrantyClaimError(
                f"Repair warranty is not active (status: {current_status})"
            )

        linked_part = None
        if repair_part_id is not None:
            linked_part = self.session.scalar(
                select(RepairPart).where(
                    RepairPart.id == repair_part_id,
                    RepairPart.repair_id == repair.id,
                )
            )
            if linked_part is None:
                raise RepairWarrantyClaimError("Selected repair part does not belong to this repair")
            if defective_item_id is None:
                defective_item_id = linked_part.item_id

        if defective_item_id is not None:
            item = self.session.get(Item, defective_item_id)
            if item is None:
                raise RepairWarrantyClaimError("Defective item not found")

        now = datetime.now(timezone.utc)
        claim = RepairWarrantyClaim(
            branch_id=branch_id,
            claim_no=NumberingService.next_number(self.session, "RWC", str(branch_id)),
            repair_warranty_id=rw.id,
            repair_id=repair.id,
            repair_part_id=linked_part.id if linked_part else None,
            defective_item_id=defective_item_id,
            reported_issue=issue,
            status="PENDING",
            created_by=actor_user_id,
        )
        self.session.add(claim)
        self.session.flush()
        self._audit(
            branch_id=branch_id,
            actor_user_id=actor_user_id,
            action_type="REPAIR_WARRANTY_CLAIM_CREATED",
            claim=claim,
            after_json={"claim_no": claim.claim_no, "reported_issue": issue},
            now=now,
        )
        self.session.flush()
        return claim

    def _lock_claim(self, claim_id: uuid.UUID, branch_id: uuid.UUID, version: int | None) -> RepairWarrantyClaim:
        claim = self.session.scalar(
            select(RepairWarrantyClaim)
            .where(RepairWarrantyClaim.id == claim_id, RepairWarrantyClaim.branch_id == branch_id)
            .with_for_update()
        )
        if claim is None:
            raise RepairWarrantyClaimError("Repair warranty claim not found")
        if version is not None and claim.version != version:
            raise RepairWarrantyClaimError("Claim changed; reload before editing")
        return claim

    def reject(
        self,
        *,
        claim_id: uuid.UUID,
        branch_id: uuid.UUID,
        admin_user_id: uuid.UUID,
        reason: str,
        version: int | None = None,
    ) -> RepairWarrantyClaim:
        cleaned = (reason or "").strip()
        if not cleaned:
            raise RepairWarrantyClaimError("Rejection reason is required")
        claim = self._lock_claim(claim_id, branch_id, version)
        if claim.status != "PENDING":
            raise RepairWarrantyClaimError(f"Only PENDING claims can be rejected (status: {claim.status})")
        now = datetime.now(timezone.utc)
        claim.status = "REJECTED"
        claim.rejection_reason = cleaned
        claim.decided_by = admin_user_id
        claim.decided_at = now
        claim.resolved_by = admin_user_id
        claim.resolved_at = now
        claim.version += 1
        self._audit(
            branch_id=branch_id,
            actor_user_id=admin_user_id,
            action_type="REPAIR_WARRANTY_CLAIM_REJECTED",
            claim=claim,
            reason=cleaned,
            after_json={"status": "REJECTED", "reason": cleaned},
            now=now,
        )
        self.session.flush()
        return claim

    def resolve(
        self,
        *,
        claim_id: uuid.UUID,
        branch_id: uuid.UUID,
        admin_user_id: uuid.UUID,
        resolution_type: str,
        version: int | None = None,
        notes: str | None = None,
        replacement_item_id: uuid.UUID | None = None,
        replacement_quantity: Decimal | None = Decimal("1"),
        replacement_serialized_unit_id: uuid.UUID | None = None,
        replacement_charge: Decimal = ZERO,
        payment_method: str | None = "CASH",
        defective_item_id: uuid.UUID | None = None,
        quantity: Decimal | None = None,
        supplier_name: str | None = None,
        supplier_ref: str | None = None,
    ) -> RepairWarrantyClaim:
        claim = self._lock_claim(claim_id, branch_id, version)
        if claim.status != "PENDING":
            raise RepairWarrantyClaimError(f"Only PENDING claims can be resolved (status: {claim.status})")
        res_type = (resolution_type or "").strip().upper()
        now = datetime.now(timezone.utc)
        repair = self.session.get(Repair, claim.repair_id)

        if res_type == "REPLACE_FROM_STOCK":
            if replacement_item_id is None:
                raise RepairWarrantyClaimError("Replacement item is required for Replace from stock")
            qty = Decimal(replacement_quantity or 0)
            if qty <= ZERO:
                raise RepairWarrantyClaimError("Replacement quantity must be greater than zero")
            item = self.session.scalar(select(Item).where(Item.id == replacement_item_id).with_for_update())
            if item is None:
                raise RepairWarrantyClaimError("Replacement item not found")
            tm = (item.tracking_method or "QUANTITY_FIFO").strip().upper()
            selected_unit = None
            if tm in {"IMEI", "INDIVIDUAL_UNIT"}:
                if replacement_serialized_unit_id is None:
                    raise RepairWarrantyClaimError("Select a specific unit/IMEI for this serialized replacement item")
                if qty != Decimal("1"):
                    raise RepairWarrantyClaimError("Serialized replacement must have quantity 1")
                selected_unit = self.session.scalar(
                    select(SerializedUnit)
                    .where(
                        SerializedUnit.id == replacement_serialized_unit_id,
                        SerializedUnit.branch_id == branch_id,
                        SerializedUnit.item_id == item.id,
                    )
                    .with_for_update()
                )
                if selected_unit is None:
                    raise RepairWarrantyClaimError("Selected serialized unit not found for this item")
                if selected_unit.status != "IN_STOCK":
                    raise RepairWarrantyClaimError(f"Unit {selected_unit.serial_number} is {selected_unit.status}; only IN_STOCK units can be used")

            charge = self.money(replacement_charge)
            if charge < ZERO:
                raise RepairWarrantyClaimError("Replacement charge cannot be negative")

            # Consume directly from existing shop stock (FIFO / serialized unit lot)
            allocation = self.fifo.consume(
                branch_id=branch_id,
                item_id=item.id,
                quantity=qty,
                source_type="REPAIR_WARRANTY_CLAIM",
                source_id=claim.id,
                occurred_at=now,
                reason=f"Repair warranty claim {claim.claim_no} replacement",
                preferred_lot_id=selected_unit.purchase_lot_id if selected_unit is not None else None,
            )
            if selected_unit is not None:
                selected_unit.status = "ATTACHED_TO_REPAIR"

            claim.replacement_item_id = item.id
            claim.replacement_quantity = qty
            claim.replacement_serialized_unit_id = selected_unit.id if selected_unit else None
            claim.replacement_stock_movement_id = allocation.movement_id
            claim.replacement_charge = charge

            # Post FIFO cost as warranty replacement LOSS (shop bears cost unless charged)
            ledger_rows: list[dict] = []
            loss_row = _movement(
                occurred_at=now,
                branch_id=branch_id,
                source_type="REPAIR_WARRANTY_CLAIM",
                source_id=claim.id,
                source_ref=claim.claim_no,
                movement_kind="LOSS",
                amount=self.money(allocation.total_cost),
                notes=f"Warranty replacement cost for {claim.claim_no} ({repair.repair_no if repair else ''})",
                created_by=admin_user_id,
            )
            if loss_row:
                ledger_rows.append(loss_row)

            # Optional customer charge (default 0)
            if charge > ZERO:
                method = (payment_method or "CASH").strip().upper()
                if method not in {"CASH", "CARD", "ONLINE"}:
                    raise RepairWarrantyClaimError("Unsupported payment method for replacement charge")
                pay = RepairPayment(
                    repair_id=claim.repair_id,
                    payment_method=method,
                    amount=charge,
                    payment_datetime=now,
                    reference=f"Warranty claim {claim.claim_no} replacement charge",
                    proof_reference=claim.claim_no,
                    proof_no=NumberingService.next_number(self.session, "REC", str(branch_id)),
                    payment_type="RECEIPT",
                )
                self.session.add(pay)
                self.session.flush()
                claim.replacement_payment_id = pay.id
                rev_row = _movement(
                    occurred_at=now,
                    branch_id=branch_id,
                    source_type="REPAIR_WARRANTY_CLAIM",
                    source_id=claim.id,
                    source_ref=claim.claim_no,
                    movement_kind="REVENUE",
                    amount=charge,
                    notes=f"Warranty replacement charge for {claim.claim_no}",
                    created_by=admin_user_id,
                )
                if rev_row:
                    ledger_rows.append(rev_row)
                ledger_rows.extend(build_repair_payment_movements(pay))

            if ledger_rows:
                post_ledger_entries(self.session, ledger_rows)

            claim.status = "RESOLVED"
            claim.resolution_type = "REPLACE_FROM_STOCK"
            claim.resolution_notes = (notes or "").strip() or None
            claim.decided_by = admin_user_id
            claim.decided_at = now
            claim.resolved_by = admin_user_id
            claim.resolved_at = now
            claim.version += 1
            self._audit(
                branch_id=branch_id,
                actor_user_id=admin_user_id,
                action_type="REPAIR_WARRANTY_CLAIM_REPLACED",
                claim=claim,
                reason=claim.resolution_notes,
                after_json={
                    "resolution_type": "REPLACE_FROM_STOCK",
                    "item_id": str(item.id),
                    "item_code": item.item_code,
                    "quantity": str(qty),
                    "fifo_cost": str(self.money(allocation.total_cost)),
                    "replacement_charge": str(charge),
                    "serialized_unit_id": str(selected_unit.id) if selected_unit else None,
                },
                now=now,
            )

        elif res_type == "DAMAGED_SHOP_LOSS":
            target_item_id = defective_item_id or claim.defective_item_id
            linked_part = self.session.get(RepairPart, claim.repair_part_id) if claim.repair_part_id else None
            if target_item_id is None and linked_part is not None:
                target_item_id = linked_part.item_id
            if target_item_id is None:
                raise RepairWarrantyClaimError("Select the defective item to record as shop damage/loss")
            loss_qty = Decimal(quantity if quantity is not None else (linked_part.quantity if linked_part else 1))
            if loss_qty <= ZERO:
                raise RepairWarrantyClaimError("Quantity must be greater than zero")
            reason_text = (notes or "").strip() or f"Repair warranty claim {claim.claim_no}: damaged (shop loss)"

            # Defective part was already consumed during the original repair, so we
            # record DamageLossRecord + LOSS ledger without double-consuming stock.
            dmg = DamageLossRecord(
                branch_id=branch_id,
                item_id=target_item_id,
                quantity=loss_qty,
                reason=reason_text,
                source_type="REPAIR_WARRANTY_CLAIM",
                source_id=claim.id,
                approved_by=admin_user_id,
                review_status="APPROVED",
                loss_type="DAMAGE",
            )
            self.session.add(dmg)
            self.session.flush()
            if linked_part is not None and linked_part.serialized_unit_id is not None:
                part_unit = self.session.get(SerializedUnit, linked_part.serialized_unit_id)
                if part_unit is not None and part_unit.status == "ATTACHED_TO_REPAIR":
                    part_unit.status = "DAMAGED"
            post_ledger_entries(self.session, build_damage_loss_movements(dmg, occurred_at=now))

            claim.defective_item_id = target_item_id
            claim.damage_loss_record_id = dmg.id
            claim.status = "RESOLVED"
            claim.resolution_type = "DAMAGED_SHOP_LOSS"
            claim.resolution_notes = reason_text
            claim.decided_by = admin_user_id
            claim.decided_at = now
            claim.resolved_by = admin_user_id
            claim.resolved_at = now
            claim.version += 1
            self._audit(
                branch_id=branch_id,
                actor_user_id=admin_user_id,
                action_type="REPAIR_WARRANTY_CLAIM_DAMAGE_LOSS",
                claim=claim,
                reason=reason_text,
                after_json={
                    "resolution_type": "DAMAGED_SHOP_LOSS",
                    "damage_loss_record_id": str(dmg.id),
                    "item_id": str(target_item_id),
                    "quantity": str(loss_qty),
                },
                now=now,
            )

        elif res_type == "RETURN_TO_SUPPLIER":
            claim.status = "SENT_TO_SUPPLIER"
            claim.resolution_type = "RETURN_TO_SUPPLIER"
            claim.supplier_name = (supplier_name or "").strip() or None
            claim.supplier_ref = (supplier_ref or "").strip() or None
            claim.sent_to_supplier_at = now
            claim.resolution_notes = (notes or "").strip() or None
            claim.decided_by = admin_user_id
            claim.decided_at = now
            claim.version += 1
            self._audit(
                branch_id=branch_id,
                actor_user_id=admin_user_id,
                action_type="REPAIR_WARRANTY_CLAIM_SENT_TO_SUPPLIER",
                claim=claim,
                reason=claim.resolution_notes,
                after_json={
                    "resolution_type": "RETURN_TO_SUPPLIER",
                    "supplier_name": claim.supplier_name,
                    "supplier_ref": claim.supplier_ref,
                },
                now=now,
            )
        else:
            raise RepairWarrantyClaimError("Unsupported resolution type")

        self.session.flush()
        return claim

    def mark_supplier_returned(
        self,
        *,
        claim_id: uuid.UUID,
        branch_id: uuid.UUID,
        admin_user_id: uuid.UUID,
        version: int | None = None,
        item_id: uuid.UUID | None = None,
        quantity: Decimal | None = None,
        serial_number: str | None = None,
        notes: str | None = None,
    ) -> RepairWarrantyClaim:
        claim = self._lock_claim(claim_id, branch_id, version)
        if claim.status != "SENT_TO_SUPPLIER":
            raise RepairWarrantyClaimError(
                f"Only SENT_TO_SUPPLIER claims can be marked returned (status: {claim.status})"
            )
        linked_part = self.session.get(RepairPart, claim.repair_part_id) if claim.repair_part_id else None
        target_item_id = item_id or claim.defective_item_id or (linked_part.item_id if linked_part else None)
        if target_item_id is None:
            raise RepairWarrantyClaimError("Select the item being returned into stock by the supplier")
        item = self.session.scalar(select(Item).where(Item.id == target_item_id).with_for_update())
        if item is None:
            raise RepairWarrantyClaimError("Item not found")
        qty = Decimal(quantity if quantity is not None else (linked_part.quantity if linked_part else 1))
        if qty <= ZERO:
            raise RepairWarrantyClaimError("Return quantity must be greater than zero")

        now = datetime.now(timezone.utc)
        # Cost reference from linked part or latest purchase lot (mirrors existing warranty replacement pattern).
        unit_cost = ZERO
        if linked_part is not None and Decimal(linked_part.quantity or 0) > ZERO and self.money(linked_part.fifo_cost) > ZERO:
            unit_cost = (Decimal(linked_part.fifo_cost) / Decimal(linked_part.quantity)).quantize(Decimal("0.01"))
        else:
            latest_lot = self.session.scalar(
                select(PurchaseLot)
                .where(PurchaseLot.branch_id == branch_id, PurchaseLot.item_id == item.id)
                .order_by(PurchaseLot.lot_date.desc(), PurchaseLot.created_at.desc())
                .limit(1)
            )
            if latest_lot is not None:
                unit_cost = self.money(latest_lot.unit_cost)
            elif item.buy_cost is not None:
                unit_cost = self.money(item.buy_cost)

        # Replenish stock using existing StockMovement + FifoAllocation pattern
        mv = StockMovement(
            branch_id=branch_id,
            item_id=item.id,
            source_type="SUPPLIER_WARRANTY_RETURN",
            source_id=claim.id,
            quantity_delta=qty,
            occurred_at=now,
            reason=f"Supplier returned replacement for {claim.claim_no}",
        )
        self.session.add(mv)
        self.session.flush()
        self.session.add(
            FifoAllocation(
                stock_movement_id=mv.id,
                purchase_lot_id=None,
                allocated_quantity=qty,
                allocated_unit_cost=unit_cost,
                allocation_status="WARRANTY_REPLACEMENT_POOL",
                created_at=now,
            )
        )

        new_unit = None
        tm = (item.tracking_method or "QUANTITY_FIFO").strip().upper()
        if tm in {"IMEI", "INDIVIDUAL_UNIT"}:
            sn = (serial_number or "").strip().upper() or f"WR-{claim.claim_no}-1"
            exists = self.session.scalar(
                select(SerializedUnit.id).where(
                    SerializedUnit.branch_id == branch_id,
                    SerializedUnit.serial_number == sn,
                )
            )
            if exists is not None:
                raise RepairWarrantyClaimError(f"Serial/IMEI '{sn}' already exists in stock")
            new_unit = SerializedUnit(
                branch_id=branch_id,
                item_id=item.id,
                serial_number=sn,
                status="IN_STOCK",
                purchase_lot_id=None,
            )
            self.session.add(new_unit)
            self.session.flush()

        claim.supplier_returned_at = now
        claim.supplier_return_movement_id = mv.id
        claim.supplier_return_quantity = qty
        claim.supplier_return_serialized_unit_id = new_unit.id if new_unit else None
        claim.status = "RESOLVED"
        claim.resolved_by = admin_user_id
        claim.resolved_at = now
        if notes and notes.strip():
            claim.resolution_notes = (
                f"{claim.resolution_notes}\n{notes.strip()}" if claim.resolution_notes else notes.strip()
            )
        claim.version += 1
        self._audit(
            branch_id=branch_id,
            actor_user_id=admin_user_id,
            action_type="REPAIR_WARRANTY_CLAIM_SUPPLIER_RETURNED",
            claim=claim,
            reason=(notes or "").strip() or None,
            after_json={
                "status": "RESOLVED",
                "item_id": str(item.id),
                "item_code": item.item_code,
                "quantity": str(qty),
                "unit_cost": str(unit_cost),
                "serial_number": new_unit.serial_number if new_unit else None,
            },
            now=now,
        )
        self.session.flush()
        return claim

    def list_claims(
        self,
        *,
        branch_id: uuid.UUID,
        q: str = "",
        status: str | None = None,
        repair_id: uuid.UUID | None = None,
        repair_warranty_id: uuid.UUID | None = None,
        limit: int = 200,
    ) -> list[dict]:
        stmt = (
            select(RepairWarrantyClaim, Repair, RepairWarranty)
            .join(Repair, Repair.id == RepairWarrantyClaim.repair_id)
            .join(RepairWarranty, RepairWarranty.id == RepairWarrantyClaim.repair_warranty_id)
            .where(RepairWarrantyClaim.branch_id == branch_id)
        )
        if status and status.strip().upper() != "ALL":
            stmt = stmt.where(RepairWarrantyClaim.status == status.strip().upper())
        if repair_id is not None:
            stmt = stmt.where(RepairWarrantyClaim.repair_id == repair_id)
        if repair_warranty_id is not None:
            stmt = stmt.where(RepairWarrantyClaim.repair_warranty_id == repair_warranty_id)

        rows = self.session.execute(
            stmt.order_by(RepairWarrantyClaim.created_at.desc()).limit(max(1, min(int(limit), 500)))
        ).all()
        if not rows:
            return []

        item_ids = set()
        for c, _, _ in rows:
            if c.defective_item_id:
                item_ids.add(c.defective_item_id)
            if c.replacement_item_id:
                item_ids.add(c.replacement_item_id)
        items_map = {
            i.id: i
            for i in self.session.scalars(select(Item).where(Item.id.in_(item_ids))).all()
        } if item_ids else {}

        term = (q or "").strip().lower()
        term_norm = normalize_phone(q)
        out = []
        for c, rep, rw in rows:
            def_item = items_map.get(c.defective_item_id) if c.defective_item_id else None
            repl_item = items_map.get(c.replacement_item_id) if c.replacement_item_id else None
            norm_phone = normalize_phone(rep.contact_no)
            if term:
                haystack = " ".join(
                    str(v)
                    for v in (
                        c.claim_no,
                        rep.repair_no,
                        rep.repair_invoice_ref,
                        rep.customer_name,
                        rep.contact_no,
                        norm_phone,
                        rep.device_brand,
                        rep.model,
                        c.reported_issue,
                        c.supplier_name,
                        c.supplier_ref,
                        def_item.item_code if def_item else None,
                        def_item.description if def_item else None,
                        repl_item.item_code if repl_item else None,
                        repl_item.description if repl_item else None,
                        c.status,
                        c.resolution_type,
                    )
                    if v
                ).lower()
                matches = term in haystack or (term_norm and norm_phone and term_norm.lower() in norm_phone.lower())
                if not matches:
                    continue
            out.append({
                "claim_id": str(c.id),
                "claim_no": c.claim_no,
                "version": c.version,
                "repair_warranty_id": str(c.repair_warranty_id),
                "repair_id": str(c.repair_id),
                "repair_no": rep.repair_no,
                "customer_name": rep.customer_name,
                "contact_no": rep.contact_no,
                "device_brand": rep.device_brand,
                "model": rep.model,
                "warranty_period": rw.warranty_period,
                "repair_part_id": str(c.repair_part_id) if c.repair_part_id else None,
                "defective_item_id": str(c.defective_item_id) if c.defective_item_id else None,
                "defective_item_code": def_item.item_code if def_item else None,
                "defective_item_description": def_item.description if def_item else None,
                "reported_issue": c.reported_issue,
                "status": c.status,
                "resolution_type": c.resolution_type,
                "resolution_notes": c.resolution_notes,
                "rejection_reason": c.rejection_reason,
                "replacement_item_id": str(c.replacement_item_id) if c.replacement_item_id else None,
                "replacement_item_code": repl_item.item_code if repl_item else None,
                "replacement_item_description": repl_item.description if repl_item else None,
                "replacement_quantity": c.replacement_quantity,
                "replacement_charge": c.replacement_charge,
                "damage_loss_record_id": str(c.damage_loss_record_id) if c.damage_loss_record_id else None,
                "supplier_name": c.supplier_name,
                "supplier_ref": c.supplier_ref,
                "sent_to_supplier_at": c.sent_to_supplier_at,
                "supplier_returned_at": c.supplier_returned_at,
                "supplier_return_quantity": c.supplier_return_quantity,
                "created_at": c.created_at,
                "resolved_at": c.resolved_at,
            })
        return out
