from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import datetime, timezone, date
from decimal import Decimal

from sqlalchemy import select, func
from sqlalchemy.orm import Session

from app.core.time import today_local
from app.models.inventory import FifoAllocation, SerializedUnit, StockMovement, WarrantyHolding
from app.models.master import Item, ItemType
from app.models.sales import SaleLine
from app.models.security import AuditLog, DocumentEvent
from app.models.warranty import (
    ManualWarrantyDocument,
    ProductWarranty,
    WarrantyClaim,
    WarrantyDocumentEvent,
)
from app.services.numbering import NumberingService
from app.services.stock_control import StockControlService
from app.services.warranty_calculator import warranty_status
from app.services.warranty_cost import resolve_claim_unit_cost
from app.fifo.engine import FifoEngine

ZERO = Decimal("0")

class WarrantyValidationError(ValueError):
    pass

@dataclass(frozen=True)
class WarrantyClaimRequest:
    branch_id: uuid.UUID
    created_by: uuid.UUID
    item_id: uuid.UUID
    product_warranty_id: uuid.UUID | None = None
    quantity: Decimal = Decimal("1")
    notes: str | None = None
    manual_document_id: uuid.UUID | None = None
    manual_reference_no: str | None = None

class WarrantyService:
    def __init__(self, session: Session):
        self.session = session
        self.fifo = FifoEngine(session)

    # ------------------------------------------------------------------
    # Warranty claim creation / validation (W-01)
    # ------------------------------------------------------------------
    def _validate_warranty_item(self, warranty: ProductWarranty, item_id: uuid.UUID) -> None:
        """Verify a warranty record belongs to the item being claimed.

        Sale-backed warranties are tied to a SaleLine and/or SerializedUnit;
        the claimed item must match that lineage.  Manual registrations have no
        sale line/unit, so they must be backed by a valid manual_registration
        document event for the same branch.
        """
        linked_item_ids: set[uuid.UUID] = set()
        if warranty.serialized_unit_id:
            unit = self.session.get(SerializedUnit, warranty.serialized_unit_id)
            if unit is None or unit.branch_id != warranty.branch_id:
                raise WarrantyValidationError("Warranty serialized unit not found in this branch")
            if unit.item_id != item_id:
                raise WarrantyValidationError("Warranty serialized unit does not match the claimed item")
            linked_item_ids.add(unit.item_id)
        if warranty.sale_line_id:
            line = self.session.get(SaleLine, warranty.sale_line_id)
            if line is None:
                raise WarrantyValidationError("Warranty sale line not found")
            if line.item_id != item_id:
                raise WarrantyValidationError("Warranty sale line does not match the claimed item")
            linked_item_ids.add(line.item_id)
        if not linked_item_ids:
            if warranty.source != "MANUAL_EXCEPTION":
                raise WarrantyValidationError("Warranty record is not linked to an item")
            event = self.session.scalar(
                select(WarrantyDocumentEvent)
                .where(
                    WarrantyDocumentEvent.warranty_id == warranty.id,
                    WarrantyDocumentEvent.manual_document_id.is_not(None),
                )
                .order_by(WarrantyDocumentEvent.created_at.desc())
                .limit(1)
            )
            if event is None:
                raise WarrantyValidationError("Valid manual warranty registration record not found")
            doc = self.session.get(ManualWarrantyDocument, event.manual_document_id)
            if doc is None or doc.branch_id != warranty.branch_id:
                raise WarrantyValidationError("Valid manual warranty registration record not found")

    def _ensure_no_open_claim(self, warranty_id: uuid.UUID) -> None:
        existing = self.session.scalar(
            select(WarrantyClaim.id)
            .where(
                WarrantyClaim.product_warranty_id == warranty_id,
                WarrantyClaim.replacement_outcome.is_(None),
                WarrantyClaim.admin_decision.in_(("PENDING_ADMIN", "SUPPLIER_WARRANTY_CLAIM")),
            )
            .limit(1)
        )
        if existing is not None:
            raise WarrantyValidationError("An open warranty claim already exists for this warranty")

    def _resolve_manual_warranty(self, req: WarrantyClaimRequest) -> ProductWarranty | None:
        doc = None
        if req.manual_document_id:
            doc = self.session.scalar(
                select(ManualWarrantyDocument)
                .where(
                    ManualWarrantyDocument.id == req.manual_document_id,
                    ManualWarrantyDocument.branch_id == req.branch_id,
                )
                .with_for_update()
            )
        elif req.manual_reference_no and req.manual_reference_no.strip():
            doc = self.session.scalar(
                select(ManualWarrantyDocument)
                .where(
                    ManualWarrantyDocument.branch_id == req.branch_id,
                    ManualWarrantyDocument.reference_no == req.manual_reference_no.strip(),
                )
                .with_for_update()
            )
        if doc is None:
            raise WarrantyValidationError("Manual warranty registration record not found")
        warranty = self.session.scalar(
            select(ProductWarranty)
            .join(WarrantyDocumentEvent, WarrantyDocumentEvent.warranty_id == ProductWarranty.id)
            .where(
                WarrantyDocumentEvent.manual_document_id == doc.id,
                ProductWarranty.branch_id == req.branch_id,
            )
            .order_by(ProductWarranty.created_at.desc())
            .with_for_update()
        )
        if warranty is None:
            raise WarrantyValidationError("Manual warranty registration has no linked warranty record")
        return warranty

    def create_claim(self, req: WarrantyClaimRequest) -> WarrantyClaim:
        if req.quantity <= ZERO: raise WarrantyValidationError("Claim quantity must be greater than zero")
        now = datetime.now(timezone.utc)
        item = self.session.get(Item, req.item_id)
        if item is None:
            raise WarrantyValidationError("Item not found")
        warranty: ProductWarranty | None = None
        if req.product_warranty_id:
            warranty = self.session.scalar(
                select(ProductWarranty)
                .where(
                    ProductWarranty.id == req.product_warranty_id,
                    ProductWarranty.branch_id == req.branch_id,
                )
                .with_for_update()
            )
            if warranty is None:
                raise WarrantyValidationError("Warranty record not found")
            if req.manual_document_id or (req.manual_reference_no and req.manual_reference_no.strip()):
                manual = self._resolve_manual_warranty(req)
                if manual.id != warranty.id:
                    raise WarrantyValidationError("Manual warranty registration does not match the warranty record")
        elif req.manual_document_id or (req.manual_reference_no and req.manual_reference_no.strip()):
            warranty = self._resolve_manual_warranty(req)
        if warranty is not None:
            self._validate_warranty_item(warranty, req.item_id)
            current = warranty_status(warranty.start_date, warranty.expiry_date, today_local(), warranty_type=warranty.warranty_type)
            if current == 'NONE':
                raise WarrantyValidationError('No warranty applies to this item')
            if current != 'ACTIVE':
                if current == 'EXPIRED':
                    warranty.status = 'EXPIRED'
                raise WarrantyValidationError(f'Warranty is {current.lower().replace("_", " " )}')
            self._ensure_no_open_claim(warranty.id)
        product_warranty_id = warranty.id if warranty is not None else req.product_warranty_id
        claim = WarrantyClaim(branch_id=req.branch_id, claim_no=NumberingService.next_number(self.session, "WCL", str(req.branch_id)), product_warranty_id=product_warranty_id, item_id=req.item_id, created_by=req.created_by, admin_decision="PENDING_ADMIN", holding_quantity=req.quantity, notes=req.notes)
        self.session.add(claim); self.session.flush()
        self.session.add(WarrantyHolding(branch_id=req.branch_id, item_id=req.item_id, warranty_claim_id=claim.id, quantity=req.quantity, status="HELD"))
        self.session.add(AuditLog(branch_id=req.branch_id, actor_user_id=req.created_by, action_type="WARRANTY_CLAIM_CREATED", entity_type="WARRANTY_CLAIM", entity_id=claim.id, timestamp=now, after_json={"claim_no": claim.claim_no, "quantity": str(req.quantity)}, source_transaction_id=claim.id))
        return claim

    def decide_supplier_claim(self, claim_id: uuid.UUID, branch_id: uuid.UUID, admin_user_id: uuid.UUID, *, version: int | None = None, supplier_process: str = "SUPPLIER_WARRANTY_CLAIM", notes: str | None = None) -> WarrantyClaim:
        claim = self._lock_claim(claim_id, branch_id)
        if version is not None and claim.version != version: raise WarrantyValidationError("Warranty claim changed; reload before editing")
        if claim.admin_decision != "PENDING_ADMIN": raise WarrantyValidationError("Warranty claim already decided")
        claim.admin_decision = "SUPPLIER_WARRANTY_CLAIM"; claim.version += 1; claim.supplier_process = supplier_process; claim.notes = notes or claim.notes
        self._set_holding(claim.id, "SUPPLIER_PENDING")
        self._audit(branch_id, admin_user_id, "WARRANTY_CLAIM_APPROVED_SUPPLIER", claim, {"decision": claim.admin_decision})
        return claim

    def decide_damage(self, claim_id: uuid.UUID, branch_id: uuid.UUID, admin_user_id: uuid.UUID, *, version: int | None = None, reason: str = "Warranty damage/loss") -> WarrantyClaim:
        claim = self._lock_claim(claim_id, branch_id)
        if version is not None and claim.version != version: raise WarrantyValidationError("Warranty claim changed; reload before editing")
        if claim.admin_decision != "PENDING_ADMIN": raise WarrantyValidationError("Warranty claim already decided")
        qty = Decimal(claim.holding_quantity or 0)
        if qty <= ZERO: raise WarrantyValidationError("Warranty claim has no quantity to write off")
        claim.admin_decision = "DAMAGE_LOSS"; claim.version += 1; claim.supplier_process = None; claim.notes = reason
        # Release the physical unit from Warranty Holding, then write it off
        # through the one audited damage/loss path.  StockControlService
        # consumes FIFO stock (a single negative StockMovement) and posts the
        # LOSS ledger entry at that FIFO cost.  Doing the write-off only here
        # keeps the record, stock and ledger exactly-once and transactional.
        self._release_holding(claim.id, qty, "DAMAGE_LOSS")
        StockControlService(self.session).damage_loss(
            branch_id=branch_id,
            item_id=claim.item_id,
            quantity=qty,
            reason=reason,
            user_id=admin_user_id,
            source_type="WARRANTY_CLAIM",
            source_id=claim.id,
            loss_type="DAMAGE",
        )
        self._audit(branch_id, admin_user_id, "WARRANTY_CLAIM_DAMAGE_LOSS", claim, {"quantity": str(qty)})
        return claim

    # ------------------------------------------------------------------
    # Supplier outcome / replacement lifecycle (W-02, W-03, W-04)
    # ------------------------------------------------------------------
    def record_supplier_outcome(self, claim_id: uuid.UUID, branch_id: uuid.UUID, admin_user_id: uuid.UUID, *, version: int | None = None, outcome: str, quantity: Decimal | None = None, notes: str | None = None, serial_number: str | None = None, serial_numbers: list[str] | None = None, imei: str | None = None) -> WarrantyClaim:
        claim=self._lock_claim(claim_id,branch_id)
        if version is not None and claim.version != version: raise WarrantyValidationError("Warranty claim changed; reload before editing")
        if claim.admin_decision != "SUPPLIER_WARRANTY_CLAIM":
            raise WarrantyValidationError("Claim is not awaiting supplier outcome")
        if claim.replacement_outcome is not None:
            raise WarrantyValidationError("Supplier outcome has already been recorded")
        if outcome not in {"REPLACEMENT","SHOP_HELD_DAMAGE","CUSTOMER_KEEPS_ITEM"}:
            raise WarrantyValidationError("Invalid supplier outcome")
        qty=Decimal(quantity if quantity is not None else self._remaining_holding(claim.id))
        self._validate_outcome_quantity(claim, qty)
        now=datetime.now(timezone.utc)
        if outcome == "REPLACEMENT":
            serials = self._merge_serials(serial_number, serial_numbers, imei)
            unit_cost, _movement = self._post_replacement(claim, branch_id, qty, now, serials)
            claim.replacement_outcome="WARRANTY_REPLACEMENT"
            self._release_holding(claim.id, qty, "REPLACED")
        elif outcome == "SHOP_HELD_DAMAGE":
            reason = notes or "Supplier rejected; shop-held item damaged/lost"
            self._release_holding(claim.id, qty, "DAMAGE_LOSS")
            # W-03: a customer item held for warranty is separate from shop
            # sellable stock. Write off the held item only; never FIFO-consume
            # the shop's sellable lots.
            unit_cost = resolve_claim_unit_cost(self.session, claim)
            StockControlService(self.session).write_off_held_item(
                branch_id=branch_id,
                item_id=claim.item_id,
                quantity=qty,
                reason=reason,
                user_id=admin_user_id,
                source_type="WARRANTY_CLAIM",
                source_id=claim.id,
                occurred_at=now,
                loss_type="DAMAGE",
                unit_cost=unit_cost,
            )
            claim.replacement_outcome="SHOP_HELD_DAMAGE"
        else:
            self._release_holding(claim.id, qty, "CUSTOMER_KEEPS_ITEM")
            claim.replacement_outcome="CUSTOMER_KEEPS_ITEM"
        claim.notes=notes or claim.notes
        claim.version += 1
        self._audit(branch_id,admin_user_id,"WARRANTY_SUPPLIER_OUTCOME",claim,{"outcome":outcome,"quantity":str(qty)})
        self.session.flush(); return claim

    def record_supplier_replacement(self, claim_id: uuid.UUID, branch_id: uuid.UUID, admin_user_id: uuid.UUID, *, version: int | None = None, quantity: Decimal | None = None, serial_number: str | None = None, serial_numbers: list[str] | None = None, imei: str | None = None) -> WarrantyClaim:
        claim = self._lock_claim(claim_id, branch_id)
        if version is not None and claim.version != version: raise WarrantyValidationError("Warranty claim changed; reload before editing")
        if claim.admin_decision != "SUPPLIER_WARRANTY_CLAIM": raise WarrantyValidationError("Claim is not approved for supplier replacement")
        if claim.replacement_outcome is not None: raise WarrantyValidationError("Supplier replacement has already been recorded")
        qty = Decimal(quantity if quantity is not None else self._remaining_holding(claim.id))
        self._validate_outcome_quantity(claim, qty)
        now = datetime.now(timezone.utc)
        serials = self._merge_serials(serial_number, serial_numbers, imei)
        unit_cost, _movement = self._post_replacement(claim, branch_id, qty, now, serials)
        claim.replacement_outcome = "WARRANTY_REPLACEMENT"
        claim.version += 1
        self._release_holding(claim.id, qty, "REPLACED")
        self._audit(branch_id, admin_user_id, "WARRANTY_REPLACEMENT_RECEIVED", claim, {"quantity": str(qty), "source_type": "WARRANTY_REPLACEMENT", "unit_cost": str(unit_cost)})
        self.session.add(DocumentEvent(document_type="WARRANTY_CLAIM", document_id=claim.id, event_type="ORIGINAL", actor_user_id=admin_user_id, occurred_at=now, reason="Supplier replacement recorded"))
        self.session.flush(); return claim

    def _merge_serials(self, serial_number, serial_numbers, imei=None) -> list[str]:
        values: list[str] = []
        for candidate in (serial_number, imei):
            if candidate and str(candidate).strip():
                values.append(str(candidate).strip().upper())
        if serial_numbers:
            values.extend(str(x).strip().upper() for x in serial_numbers if str(x).strip())
        return list(dict.fromkeys(values))

    def _post_replacement(self, claim: WarrantyClaim, branch_id: uuid.UUID, qty: Decimal, now: datetime, serials: list[str]) -> tuple[Decimal, StockMovement]:
        existing = self.session.scalar(
            select(StockMovement.id)
            .where(
                StockMovement.source_type == "WARRANTY_REPLACEMENT",
                StockMovement.source_id == claim.id,
            )
            .limit(1)
        )
        if existing is not None:
            raise WarrantyValidationError("Supplier replacement has already been recorded")
        unit_cost = resolve_claim_unit_cost(self.session, claim)
        item = self.session.get(Item, claim.item_id)
        serialized = bool(item is not None and (item.tracking_method or "QUANTITY_FIFO").strip().upper() in ("IMEI", "INDIVIDUAL_UNIT"))
        if serialized:
            if qty != qty.to_integral_value():
                raise WarrantyValidationError("Serialized warranty replacement quantity must be a whole number")
            count = int(qty)
            if serials:
                if len(serials) != count:
                    raise WarrantyValidationError(f"Select exactly {count} replacement IMEI/serial number(s)")
                taken = self.session.scalars(
                    select(SerializedUnit.serial_number).where(
                        SerializedUnit.branch_id == branch_id,
                        SerializedUnit.serial_number.in_(serials),
                    )
                ).all()
                if taken:
                    raise WarrantyValidationError(f"IMEI/serial already exists in the system: {', '.join(sorted(taken))}")
            else:
                serials = [f"WR-{claim.claim_no}-{i + 1}" for i in range(count)]
        movement = StockMovement(
            branch_id=branch_id,
            item_id=claim.item_id,
            source_type="WARRANTY_REPLACEMENT",
            source_id=claim.id,
            quantity_delta=qty,
            occurred_at=now,
            reason=f"Warranty replacement {claim.claim_no} (original claim cost {unit_cost})",
        )
        self.session.add(movement)
        self.session.flush()
        self.session.add(FifoAllocation(
            stock_movement_id=movement.id,
            purchase_lot_id=None,
            allocated_quantity=qty,
            allocated_unit_cost=unit_cost,
            allocation_status="WARRANTY_REPLACEMENT_POOL",
            created_at=now,
        ))
        if serialized:
            for serial in serials:
                self.session.add(SerializedUnit(
                    branch_id=branch_id,
                    item_id=claim.item_id,
                    serial_number=serial,
                    status="IN_STOCK",
                    purchase_lot_id=None,
                ))
        return unit_cost, movement

    def _remaining_holding(self, claim_id) -> Decimal:
        rows = list(self.session.scalars(select(WarrantyHolding).where(WarrantyHolding.warranty_claim_id == claim_id).with_for_update()))
        return sum((Decimal(row.quantity or 0) for row in rows), ZERO)

    def _validate_outcome_quantity(self, claim: WarrantyClaim, qty: Decimal) -> None:
        if qty <= ZERO:
            raise WarrantyValidationError("Outcome quantity must be greater than zero")
        remaining = self._remaining_holding(claim.id)
        if remaining <= ZERO:
            raise WarrantyValidationError("Warranty claim has no remaining held quantity")
        if qty > remaining:
            raise WarrantyValidationError(f"Outcome quantity {qty} exceeds remaining held quantity {remaining}")
        if qty != remaining:
            raise WarrantyValidationError(f"Partial outcomes are not supported; outcome quantity must equal remaining held quantity {remaining}")

    def _lock_claim(self, claim_id, branch_id):
        claim = self.session.scalar(select(WarrantyClaim).where(WarrantyClaim.id == claim_id, WarrantyClaim.branch_id == branch_id).with_for_update())
        if claim is None: raise WarrantyValidationError("Warranty claim not found")
        return claim

    def _set_holding(self, claim_id, status):
        rows = list(self.session.scalars(select(WarrantyHolding).where(WarrantyHolding.warranty_claim_id == claim_id).with_for_update()))
        for row in rows: row.status = status

    def _release_holding(self, claim_id, quantity: Decimal, status: str):
        """Deduct a released quantity from the claim's warranty holding."""
        quantity = Decimal(quantity or 0)
        if quantity <= ZERO:
            raise WarrantyValidationError("Holding release quantity must be greater than zero")
        rows = list(self.session.scalars(select(WarrantyHolding).where(WarrantyHolding.warranty_claim_id == claim_id).with_for_update()))
        available = sum((Decimal(row.quantity or 0) for row in rows), ZERO)
        if quantity > available:
            raise WarrantyValidationError(f"Release quantity {quantity} exceeds remaining held quantity {available}")
        remaining = quantity
        for row in rows:
            held = Decimal(row.quantity or 0)
            if remaining > ZERO and held > ZERO:
                take = min(remaining, held)
                row.quantity = held - take
                remaining -= take
            row.status = status

    def _audit(self, branch_id, actor, action, claim, after):
        self.session.add(AuditLog(branch_id=branch_id, actor_user_id=actor, action_type=action, entity_type="WARRANTY_CLAIM", entity_id=claim.id, timestamp=datetime.now(timezone.utc), after_json=after, source_transaction_id=claim.id))
