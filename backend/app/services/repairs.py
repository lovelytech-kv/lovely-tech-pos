from __future__ import annotations

import hashlib
import json
import re
import uuid
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal, ROUND_HALF_UP

from sqlalchemy import select, func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.phone import normalize_phone
from app.core.time import today_local
from app.fifo.engine import FifoEngine
from app.models.inventory import DamageLossRecord, FifoAllocation, PurchaseLot, SerializedUnit, StockMovement
from app.models.master import Item, User
from app.models.sales import Repair, RepairConsumable, RepairPart, RepairPayment, RepairServiceItem, RepairWarranty, RepairWarrantyClaim
from app.models.security import AuditLog, DocumentEvent, IdempotencyKey
from app.services.numbering import NumberingService
from app.services.unit_tracking import fifo_next_lot_id
from app.services.ledger import (
    build_damage_loss_movements,
    build_repair_cancel_movements,
    build_repair_consumable_loss_movements,
    build_repair_consumable_reversal_movements,
    build_repair_delivered_movements,
    build_repair_payment_movements,
    post_ledger_entries,
)
from app.services.warranty_calculator import calculate_expiry, WarrantyCalculationError, CHECKING_ONLY_DAYS

CENT = Decimal("0.01")
ZERO = Decimal("0")

class RepairValidationError(ValueError):
    pass

@dataclass(frozen=True)
class RepairCreateRequest:
    branch_id: uuid.UUID
    actor_user_id: uuid.UUID
    device_brand: str | None = None
    model: str | None = None
    device_imei: str | None = None
    given_accessories: str | None = None
    special_note: str | None = None
    customer_id: uuid.UUID | None = None
    customer_name: str | None = None
    contact_no: str | None = None
    reported_fault: str | None = None
    estimated_amount: Decimal | None = None
    warranty_period: str | None = None
    repair_invoice_ref: str | None = None
    date_in: datetime | None = None
    idempotency_key: str | None = None

@dataclass(frozen=True)
class RepairCreateResult:
    repair_id: uuid.UUID
    repair_no: str
    status: str
    replayed: bool = False

@dataclass(frozen=True)
class RepairPartInput:
    item_id: uuid.UUID
    quantity: Decimal
    charge_amount: Decimal = ZERO
    notes: str | None = None
    serialized_unit_id: uuid.UUID | None = None
    admin_override: bool = False
    override_reason: str | None = None

@dataclass(frozen=True)
class RepairConsumableInput:
    item_id: uuid.UUID
    quantity: Decimal
    notes: str | None = None

@dataclass(frozen=True)
class RepairPaymentInput:
    method: str
    amount: Decimal
    reference: str | None = None
    payment_type: str = "RECEIPT"

class RepairService:
    STATUSES = {"RECEIVED","CHECKING","WAITING FOR CUSTOMER","WAITING FOR PART","REPAIRING","READY","DELIVERED","RETURNED TO CUSTOMER","CANCELLED"}
    ALLOWED_TRANSITIONS = {
        "RECEIVED": {"CHECKING", "WAITING FOR CUSTOMER", "WAITING FOR PART", "REPAIRING", "READY", "RETURNED TO CUSTOMER", "CANCELLED"},
        "CHECKING": {"WAITING FOR CUSTOMER", "WAITING FOR PART", "REPAIRING", "READY", "RETURNED TO CUSTOMER", "CANCELLED"},
        "WAITING FOR CUSTOMER": {"CHECKING", "WAITING FOR PART", "REPAIRING", "READY", "RETURNED TO CUSTOMER", "CANCELLED"},
        "WAITING FOR PART": {"CHECKING", "WAITING FOR CUSTOMER", "REPAIRING", "READY", "RETURNED TO CUSTOMER", "CANCELLED"},
        "REPAIRING": {"WAITING FOR CUSTOMER", "WAITING FOR PART", "READY", "RETURNED TO CUSTOMER", "CANCELLED"},
        "READY": {"DELIVERED", "RETURNED TO CUSTOMER", "CANCELLED"},
        "DELIVERED": set(),
        "RETURNED TO CUSTOMER": set(),
        "CANCELLED": set(),
    }
    # Parts and amounts may only change before the repair is delivered/cancelled.
    ACTIVE_STATUSES = {"RECEIVED", "CHECKING", "WAITING FOR CUSTOMER", "WAITING FOR PART", "REPAIRING", "READY"}
    PAYMENT_METHODS = {"CASH","CARD","ONLINE"}

    def __init__(self, session: Session):
        self.session = session
        self.fifo = FifoEngine(session)

    @staticmethod
    def money(v: Decimal) -> Decimal:
        return Decimal(v).quantize(CENT, rounding=ROUND_HALF_UP)

    @staticmethod
    def canonical_request_hash(request: RepairCreateRequest) -> str:
        payload = {
            "branch_id": str(request.branch_id),
            "actor_user_id": str(request.actor_user_id),
            "device_brand": request.device_brand,
            "model": request.model,
            "device_imei": request.device_imei,
            "given_accessories": request.given_accessories,
            "special_note": request.special_note,
            "customer_id": str(request.customer_id) if request.customer_id else None,
            "customer_name": request.customer_name,
            "contact_no": request.contact_no,
            "reported_fault": request.reported_fault,
            "estimated_amount": str(request.estimated_amount) if request.estimated_amount is not None else None,
            "warranty_period": request.warranty_period,
            "repair_invoice_ref": (request.repair_invoice_ref or "").strip() or None,
            "date_in": request.date_in.isoformat() if request.date_in else None,
        }
        raw = json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()
        return hashlib.sha256(raw).hexdigest()

    def _get_idempotent_replay(self, request: RepairCreateRequest, request_hash: str) -> RepairCreateResult | None:
        if not request.idempotency_key:
            return None
        key = self.session.scalar(
            select(IdempotencyKey).where(IdempotencyKey.key == request.idempotency_key).with_for_update()
        )
        if key is None:
            return None
        if key.request_hash != request_hash:
            raise RepairValidationError("Idempotency key was already used for a different request")
        if not key.completed_at or not key.response_json:
            raise RepairValidationError("The same request is currently being completed; retry after transaction finishes")
        response = key.response_json
        return RepairCreateResult(
            repair_id=uuid.UUID(response["repair_id"]),
            repair_no=response["repair_no"],
            status=response["status"],
            replayed=True,
        )

    def _reserve_idempotency(self, request: RepairCreateRequest, request_hash: str, result: RepairCreateResult) -> None:
        if not request.idempotency_key:
            return
        response = {
            "repair_id": str(result.repair_id),
            "repair_no": result.repair_no,
            "status": result.status,
        }
        row = IdempotencyKey(
            key=request.idempotency_key,
            user_id=request.actor_user_id,
            request_hash=request_hash,
            created_at=datetime.now(timezone.utc),
            response_json=response,
            completed_at=datetime.now(timezone.utc),
        )
        try:
            with self.session.begin_nested():
                self.session.add(row)
                self.session.flush()
        except IntegrityError:
            existing = self.session.scalar(
                select(IdempotencyKey).where(IdempotencyKey.key == request.idempotency_key).with_for_update()
            )
            if existing is None or existing.request_hash != request_hash:
                raise RepairValidationError("Idempotency key conflict")
            raise RepairValidationError("Idempotency request has already completed")

    def _clean_invoice_ref(self, value: str | None) -> str | None:
        cleaned = (value or "").strip()
        return cleaned or None

    def _check_invoice_ref_unique(self, branch_id: uuid.UUID, repair_invoice_ref: str | None, *, exclude_repair_id: uuid.UUID | None = None) -> str | None:
        cleaned = self._clean_invoice_ref(repair_invoice_ref)
        if not cleaned:
            return None
        stmt = select(Repair).where(
            Repair.branch_id == branch_id,
            Repair.repair_invoice_ref.is_not(None),
            func.lower(func.btrim(Repair.repair_invoice_ref)) == cleaned.lower(),
        )
        if exclude_repair_id is not None:
            stmt = stmt.where(Repair.id != exclude_repair_id)
        existing = self.session.scalar(stmt.limit(1))
        if existing is not None:
            raise RepairValidationError(f"Manual invoice ref '{cleaned}' is already used by repair {existing.repair_no}")
        return cleaned

    def create(self, req: RepairCreateRequest) -> RepairCreateResult:
        request_hash = self.canonical_request_hash(req)
        replay = self._get_idempotent_replay(req, request_hash)
        if replay is not None:
            return replay
        cleaned_ref = self._check_invoice_ref_unique(req.branch_id, req.repair_invoice_ref)
        now = req.date_in or datetime.now(timezone.utc)
        repair = Repair(
            branch_id=req.branch_id,
            repair_no=NumberingService.next_number(self.session, "REP", str(req.branch_id)),
            status="RECEIVED",
            device_brand=req.device_brand, model=req.model,
            device_imei=req.device_imei,
            given_accessories=req.given_accessories, special_note=req.special_note,
            customer_id=req.customer_id, customer_name=req.customer_name, contact_no=req.contact_no,
            date_in=now, reported_fault=req.reported_fault,
            estimated_amount=self.money(req.estimated_amount) if req.estimated_amount is not None else None,
            warranty_period=req.warranty_period,
            repair_invoice_ref=cleaned_ref,
        )
        self.session.add(repair); self.session.flush()
        self._audit(req.branch_id, req.actor_user_id, "REPAIR_CREATED", repair, now, {"repair_no": repair.repair_no})
        self.session.add(DocumentEvent(document_type="REPAIR", document_id=repair.id, event_type="ORIGINAL", actor_user_id=req.actor_user_id, occurred_at=now, reason="Repair created"))
        self.session.flush()
        result = RepairCreateResult(repair.id, repair.repair_no, repair.status)
        self._reserve_idempotency(req, request_hash, result)
        return result

    def set_status(self, repair_id: uuid.UUID, branch_id: uuid.UUID, actor_user_id: uuid.UUID, status: str, *, version: int | None = None, authorized_by: uuid.UUID | None = None) -> Repair:
        if status not in self.STATUSES:
            raise RepairValidationError("Invalid repair status")
        repair = self.session.scalar(select(Repair).where(Repair.id == repair_id, Repair.branch_id == branch_id).with_for_update())
        if repair is None: raise RepairValidationError("Repair not found")
        if version is not None and repair.version != version: raise RepairValidationError("Repair changed; reload before editing")
        if repair.status == "CANCELLED": raise RepairValidationError("Cancelled repair cannot change status")
        if status != repair.status and status not in self.ALLOWED_TRANSITIONS.get(repair.status, set()):
            raise RepairValidationError(f"Invalid repair status transition: {repair.status} -> {status}")
        repair.status = status
        repair.version += 1
        if authorized_by: repair.authorized_by = authorized_by
        self.session.add(AuditLog(branch_id=branch_id, actor_user_id=actor_user_id, action_type="REPAIR_STATUS_CHANGED", entity_type="REPAIR", entity_id=repair.id, timestamp=datetime.now(timezone.utc), after_json={"status": status}, source_transaction_id=repair.id))
        self.session.flush(); return repair

    def detail(self, repair_id: uuid.UUID, branch_id: uuid.UUID, *, include_costs: bool = True) -> dict:
        repair = self.session.scalar(select(Repair).where(Repair.id == repair_id, Repair.branch_id == branch_id))
        if repair is None:
            raise RepairValidationError("Repair not found")
        parts = self.session.scalars(select(RepairPart).where(RepairPart.repair_id == repair.id).order_by(RepairPart.created_at.asc())).all()
        consumables = self.session.scalars(select(RepairConsumable).where(RepairConsumable.repair_id == repair.id).order_by(RepairConsumable.created_at.asc())).all()
        payments = self.session.scalars(select(RepairPayment).where(RepairPayment.repair_id == repair.id).order_by(RepairPayment.payment_datetime.asc())).all()
        part_item_ids = {x.item_id for x in parts} | {x.item_id for x in consumables}
        part_items = {i.id: i for i in self.session.scalars(select(Item).where(Item.id.in_(part_item_ids))).all()} if part_item_ids else {}
        unit_ids = {x.serialized_unit_id for x in parts if x.serialized_unit_id}
        part_units = {u.id: u for u in self.session.scalars(select(SerializedUnit).where(SerializedUnit.id.in_(unit_ids))).all()} if unit_ids else {}
        return {
            "repair_id": str(repair.id), "repair_no": repair.repair_no, "status": repair.status, "version": repair.version,
            "device_brand": repair.device_brand, "model": repair.model, "device_imei": repair.device_imei, "given_accessories": repair.given_accessories,
            "special_note": repair.special_note,
            "customer_id": str(repair.customer_id) if repair.customer_id else None,
            "customer_name": repair.customer_name, "contact_no": repair.contact_no,
            "contact_no_normalized": normalize_phone(repair.contact_no),
            "date_in": repair.date_in, "hand_over_date": repair.hand_over_date, "reported_fault": repair.reported_fault,
            "estimated_amount": repair.estimated_amount, "final_amount": repair.final_amount, "total_amount": repair.total_amount,
            "labour_amount": repair.labour_amount, "discount_amount": getattr(repair, "discount_amount", ZERO) or ZERO, "warranty_period": repair.warranty_period,
            "repair_invoice_ref": repair.repair_invoice_ref, "description_amount": repair.description_amount,
            "customer_notified_at": repair.customer_notified_at,
            "return_reason": repair.return_reason,
            "is_quick_repair": bool(getattr(repair, "is_quick_repair", False)),
            "quick_service_name": getattr(repair, "quick_service_name", None),
            "quick_service_type": getattr(repair, "quick_service_type", None),
            "advance_paid": self.advance_paid_net(repair.id, branch_id),
            "outstanding": self.outstanding(repair.id, branch_id),
            "parts": [{"id": str(x.id), "item_id": str(x.item_id), "item_code": part_items[x.item_id].item_code if x.item_id in part_items else None, "description": part_items[x.item_id].description if x.item_id in part_items else None, "quantity": x.quantity, "charge_amount": x.charge_amount, "fifo_cost": x.fifo_cost if include_costs else None, "status": x.status, "notes": x.notes, "serialized_unit_id": str(x.serialized_unit_id) if x.serialized_unit_id else None, "serial_number": part_units[x.serialized_unit_id].serial_number if x.serialized_unit_id and x.serialized_unit_id in part_units else None} for x in parts],
            "consumables": [{"id": str(x.id), "item_id": str(x.item_id), "item_code": part_items[x.item_id].item_code if x.item_id in part_items else None, "description": part_items[x.item_id].description if x.item_id in part_items else None, "quantity": x.quantity, "fifo_cost": x.fifo_cost if include_costs else None, "notes": x.notes, "created_by": str(x.created_by), "created_at": x.created_at} for x in consumables],
            "payments": [{"id": str(x.id), "method": x.payment_method, "amount": x.amount, "payment_datetime": x.payment_datetime, "reference": x.reference, "proof_no": x.proof_no, "payment_type": x.payment_type, "reversal_of_id": str(x.reversal_of_id) if x.reversal_of_id else None} for x in payments],
        }

    def add_part(self, repair_id: uuid.UUID, branch_id: uuid.UUID, actor_user_id: uuid.UUID, inp: RepairPartInput) -> RepairPart:
        if inp.quantity <= ZERO: raise RepairValidationError("Part quantity must be greater than zero")
        if inp.charge_amount < ZERO: raise RepairValidationError("Part charge cannot be negative")
        repair = self.session.scalar(select(Repair).where(Repair.id == repair_id, Repair.branch_id == branch_id).with_for_update())
        if repair is None or repair.status not in self.ACTIVE_STATUSES:
            raise RepairValidationError(f"Repair parts cannot be added while repair is {repair.status if repair else 'missing'}")
        item = self.session.scalar(select(Item).where(Item.id == inp.item_id).with_for_update())
        if item is None:
            raise RepairValidationError("Item not found")
        tracking_method = (item.tracking_method or "QUANTITY_FIFO").strip().upper()
        selected_unit = None
        unit_override = False
        override_reason = (inp.override_reason or "").strip()
        if tracking_method == "IMEI":
            raise RepairValidationError("IMEI-tracked items cannot be used as repair parts")
        if tracking_method == "INDIVIDUAL_UNIT":
            if inp.serialized_unit_id is None:
                raise RepairValidationError("A serialized unit is required for INDIVIDUAL_UNIT repair parts")
            if inp.quantity != Decimal("1"):
                raise RepairValidationError("INDIVIDUAL_UNIT repair parts must have quantity 1")
            selected_unit = self.session.scalar(
                select(SerializedUnit).where(SerializedUnit.id == inp.serialized_unit_id).with_for_update()
            )
            if selected_unit is None or selected_unit.branch_id != branch_id or selected_unit.item_id != item.id:
                raise RepairValidationError("Serialized unit not found for this item in this branch")
            if selected_unit.status != "IN_STOCK":
                raise RepairValidationError(
                    f"Serialized unit {selected_unit.serial_number} is {selected_unit.status}; only IN_STOCK units can be attached"
                )
            oldest_lot_id = fifo_next_lot_id(self.session, branch_id=branch_id, item_id=item.id)
            if selected_unit.purchase_lot_id != oldest_lot_id:
                if not inp.admin_override:
                    raise RepairValidationError("Selected unit is not the FIFO-next unit; admin_override and a reason are required")
                if not override_reason:
                    raise RepairValidationError("Override reason is required to attach a non-FIFO unit")
                actor = self.session.get(User, actor_user_id)
                role_code = getattr(getattr(actor, "role", None), "code", "") if actor is not None else ""
                if str(role_code).upper() != "ADMIN":
                    raise RepairValidationError("Admin override is required to attach a non-FIFO unit")
                unit_override = True
        elif tracking_method == "QUANTITY_FIFO":
            if inp.serialized_unit_id is not None:
                raise RepairValidationError("QUANTITY_FIFO items cannot be attached with a serialized_unit_id")
        else:
            raise RepairValidationError("Unsupported tracking_method")
        part_id = uuid.uuid4()
        allocation = self.fifo.consume(
            branch_id=branch_id, item_id=inp.item_id, quantity=inp.quantity,
            source_type="REPAIR_PART", source_id=part_id, occurred_at=datetime.now(timezone.utc),
            reason=f"Repair {repair.repair_no}",
            preferred_lot_id=selected_unit.purchase_lot_id if selected_unit is not None else None,
        )
        if selected_unit is not None:
            selected_unit.status = "ATTACHED_TO_REPAIR"
        # stock_movement_id must reference the StockMovement row the FIFO engine actually created
        # (allocation.movement_id); a random uuid violated repair_parts_stock_movement_id_fkey (HTTP 500).
        part = RepairPart(id=part_id, repair_id=repair.id, item_id=inp.item_id, quantity=inp.quantity, charge_amount=self.money(inp.charge_amount), fifo_cost=self.money(allocation.total_cost), status="USED", stock_movement_id=allocation.movement_id, serialized_unit_id=selected_unit.id if selected_unit is not None else None, notes=inp.notes)
        self.session.add(part); self.session.flush()
        self._audit(branch_id, actor_user_id, "REPAIR_PART_USED", repair, datetime.now(timezone.utc), {"item_id": str(inp.item_id), "quantity": str(inp.quantity), "fifo_cost": str(part.fifo_cost), "serialized_unit_id": str(selected_unit.id) if selected_unit is not None else None})
        if unit_override and selected_unit is not None:
            self.session.add(AuditLog(
                branch_id=branch_id, actor_user_id=actor_user_id,
                action_type="REPAIR_PART_UNIT_OVERRIDE", entity_type="REPAIR", entity_id=repair.id,
                timestamp=datetime.now(timezone.utc), reason=override_reason,
                after_json={"part_id": str(part.id), "item_id": str(inp.item_id), "serialized_unit_id": str(selected_unit.id), "serial_number": selected_unit.serial_number, "purchase_lot_id": str(selected_unit.purchase_lot_id) if selected_unit.purchase_lot_id else None, "reason": override_reason},
                source_transaction_id=repair.id,
            ))
        return part


    def add_consumable(self, repair_id: uuid.UUID, branch_id: uuid.UUID, actor_user_id: uuid.UUID, inp: RepairConsumableInput) -> RepairConsumable:
        if inp.quantity <= ZERO:
            raise RepairValidationError("Consumable quantity must be greater than zero")
        repair = self.session.scalar(select(Repair).where(Repair.id == repair_id, Repair.branch_id == branch_id).with_for_update())
        if repair is None:
            raise RepairValidationError("Repair not found")
        if repair.status not in self.ACTIVE_STATUSES:
            raise RepairValidationError(f"Repair consumables cannot be added while repair is {repair.status}")
        item = self.session.scalar(select(Item).where(Item.id == inp.item_id).with_for_update())
        if item is None:
            raise RepairValidationError("Item not found")
        if not item.is_active:
            raise RepairValidationError("Item is inactive")
        if (item.item_kind or "POS").strip().upper() != "CONSUMABLE":
            raise RepairValidationError("Only CONSUMABLE items can be attached as repair consumables")
        tracking_method = (item.tracking_method or "QUANTITY_FIFO").strip().upper()
        if tracking_method != "QUANTITY_FIFO":
            raise RepairValidationError("Consumables must use QUANTITY_FIFO tracking")
        now = datetime.now(timezone.utc)
        consumable_id = uuid.uuid4()
        allocation = self.fifo.consume(
            branch_id=branch_id, item_id=inp.item_id, quantity=inp.quantity,
            source_type="REPAIR_CONSUMABLE", source_id=consumable_id,
            occurred_at=now, reason=f"Repair {repair.repair_no}",
        )
        row = RepairConsumable(
            id=consumable_id, repair_id=repair.id, item_id=inp.item_id,
            quantity=inp.quantity, fifo_cost=self.money(allocation.total_cost),
            stock_movement_id=allocation.movement_id, notes=inp.notes,
            created_by=actor_user_id, created_at=now,
        )
        self.session.add(row); self.session.flush()
        self._audit(branch_id, actor_user_id, "REPAIR_CONSUMABLE_ADDED", repair, now, {
            "consumable_id": str(row.id), "item_id": str(inp.item_id),
            "quantity": str(inp.quantity), "fifo_cost": str(row.fifo_cost),
        })
        post_ledger_entries(self.session, build_repair_consumable_loss_movements(row, repair, occurred_at=now))
        return row

    def remove_consumable(self, repair_id: uuid.UUID, consumable_id: uuid.UUID, branch_id: uuid.UUID, actor_user_id: uuid.UUID, *, reason: str) -> RepairConsumable:
        reason = (reason or "").strip()
        if not reason:
            raise RepairValidationError("Removal reason is required")
        repair = self.session.scalar(select(Repair).where(Repair.id == repair_id, Repair.branch_id == branch_id).with_for_update())
        consumable = self.session.scalar(select(RepairConsumable).where(RepairConsumable.id == consumable_id, RepairConsumable.repair_id == repair_id).with_for_update())
        if repair is None or consumable is None:
            raise RepairValidationError("Repair consumable not found")
        if repair.status not in self.ACTIVE_STATUSES:
            raise RepairValidationError(f"Repair consumables cannot be removed while repair is {repair.status}")
        now = datetime.now(timezone.utc)
        movement = self.session.scalar(select(StockMovement).where(StockMovement.id == consumable.stock_movement_id).with_for_update()) if consumable.stock_movement_id else None
        if movement is not None:
            allocations = list(self.session.scalars(
                select(FifoAllocation)
                .where(FifoAllocation.stock_movement_id == movement.id, FifoAllocation.purchase_lot_id.is_not(None))
                .order_by(FifoAllocation.created_at.desc(), FifoAllocation.id.desc())
                .with_for_update()
            ))
            remaining = Decimal(consumable.quantity)
            reverse = StockMovement(
                branch_id=branch_id, item_id=consumable.item_id,
                source_type="REPAIR_CONSUMABLE_RETURN", source_id=repair_id,
                quantity_delta=consumable.quantity, occurred_at=now,
                reason=f"Repair consumable removed: {reason}",
            )
            self.session.add(reverse); self.session.flush()
            for alloc in allocations:
                if remaining <= ZERO:
                    break
                take = min(remaining, Decimal(alloc.allocated_quantity))
                lot = self.session.scalar(select(PurchaseLot).where(PurchaseLot.id == alloc.purchase_lot_id).with_for_update())
                if lot:
                    lot.remaining_quantity = Decimal(lot.remaining_quantity) + take
                    lot.is_closed = False
                    self.session.add(FifoAllocation(
                        stock_movement_id=reverse.id, purchase_lot_id=lot.id,
                        allocated_quantity=take, allocated_unit_cost=lot.unit_cost,
                        allocation_status="REPAIR_CONSUMABLE_RETURN", created_at=now,
                    ))
                    remaining -= take
            if remaining > ZERO:
                self.session.add(FifoAllocation(
                    stock_movement_id=reverse.id, purchase_lot_id=None,
                    allocated_quantity=remaining, allocated_unit_cost=None,
                    allocation_status="UNRESOLVED_REPAIR_CONSUMABLE_RETURN", created_at=now,
                ))
        post_ledger_entries(self.session, build_repair_consumable_reversal_movements(consumable, repair, reason=reason, created_by=actor_user_id, occurred_at=now))
        self._audit(branch_id, actor_user_id, "REPAIR_CONSUMABLE_REMOVED", repair, now, {
            "consumable_id": str(consumable.id), "item_id": str(consumable.item_id),
            "quantity": str(consumable.quantity), "fifo_cost": str(consumable.fifo_cost), "reason": reason,
        })
        self.session.delete(consumable)
        self.session.flush()
        return consumable

    def remove_part(self, repair_id: uuid.UUID, part_id: uuid.UUID, branch_id: uuid.UUID, actor_user_id: uuid.UUID, *, condition: str, reason: str) -> RepairPart:
        if condition not in {"GOOD", "DAMAGED"}:
            raise RepairValidationError("Condition must be GOOD or DAMAGED")
        if not reason.strip():
            raise RepairValidationError("Removal reason is required")
        repair = self.session.scalar(select(Repair).where(Repair.id==repair_id, Repair.branch_id==branch_id).with_for_update())
        part = self.session.scalar(select(RepairPart).where(RepairPart.id==part_id, RepairPart.repair_id==repair_id).with_for_update())
        if repair is None or part is None:
            raise RepairValidationError("Repair part not found")
        if repair.status not in self.ACTIVE_STATUSES:
            raise RepairValidationError(f"Repair parts cannot be removed while repair is {repair.status}")
        if part.status != "USED":
            raise RepairValidationError("Only currently used parts can be removed")
        now=datetime.now(timezone.utc)
        part_unit = self.session.scalar(select(SerializedUnit).where(SerializedUnit.id==part.serialized_unit_id).with_for_update()) if part.serialized_unit_id else None
        if part_unit is not None and part_unit.status != "ATTACHED_TO_REPAIR":
            raise RepairValidationError(f"Serialized unit {part_unit.serial_number} is {part_unit.status}; only ATTACHED_TO_REPAIR units can be removed")
        if condition == "GOOD":
            self._restore_part_if_good(part, branch_id, repair.id, now, actor_user_id)
        else:
            # The part has already been consumed from stock. Mark its loss for Admin review
            # without consuming stock a second time.
            movement = self.session.scalar(select(StockMovement).where(StockMovement.id==part.stock_movement_id).with_for_update()) if part.stock_movement_id else None
            loss=DamageLossRecord(branch_id=branch_id,item_id=part.item_id,quantity=part.quantity,reason=reason,source_type="REPAIR_PART_REMOVAL",source_id=part.id,approved_by=None,review_status="PENDING_ADMIN")
            self.session.add(loss)
            part.status="DAMAGED_REVIEW"
            if part_unit is not None:
                part_unit.status = "DAMAGED"
        self._audit(branch_id, actor_user_id, "REPAIR_PART_REMOVED", repair, now, {"part_id":str(part.id),"condition":condition,"reason":reason,"status":part.status,"serialized_unit_id":str(part.serialized_unit_id) if part.serialized_unit_id else None})
        self.session.flush(); return part

    def review_damaged_part(self, part_id: uuid.UUID, branch_id: uuid.UUID, admin_user_id: uuid.UUID, *, approve_loss: bool, reason: str, version: int | None = None) -> dict:
        part=self.session.scalar(select(RepairPart).join(Repair).where(RepairPart.id==part_id,Repair.branch_id==branch_id).with_for_update())
        if not part or part.status != "DAMAGED_REVIEW": raise RepairValidationError("Damage review is not pending")
        loss=self.session.scalar(select(DamageLossRecord).where(DamageLossRecord.source_type=="REPAIR_PART_REMOVAL",DamageLossRecord.source_id==part.id,DamageLossRecord.review_status=="PENDING_ADMIN").with_for_update())
        if not loss: raise RepairValidationError("Damage review record not found")
        if version is None: raise RepairValidationError("Damage loss record version is required; reload before editing")
        if loss.version != version: raise RepairValidationError("Damage loss record changed; reload before editing")
        part_unit = self.session.scalar(select(SerializedUnit).where(SerializedUnit.id==part.serialized_unit_id).with_for_update()) if part.serialized_unit_id else None
        if approve_loss:
            loss.review_status="APPROVED"; loss.approved_by=admin_user_id; part.status="DAMAGED"
            if part_unit is not None: part_unit.status = "DAMAGED"
        else:
            loss.review_status="REJECTED"; part.status="USED"
            if part_unit is not None: part_unit.status = "ATTACHED_TO_REPAIR"
        loss.version += 1
        self._audit(branch_id,admin_user_id,"REPAIR_PART_DAMAGE_REVIEWED",self.session.get(Repair,part.repair_id),datetime.now(timezone.utc),{"part_id":str(part.id),"approved":approve_loss,"reason":reason,"version":loss.version})
        self.session.flush()
        if approve_loss:
            post_ledger_entries(self.session, build_damage_loss_movements(loss))
        return {"part_id":str(part.id),"status":part.status,"review_status":loss.review_status,"version":loss.version}

    def add_payment(self, repair_id: uuid.UUID, branch_id: uuid.UUID, actor_user_id: uuid.UUID, inp: RepairPaymentInput, idempotency_key: str | None = None) -> RepairPayment:
        method = inp.method.upper()
        if method not in self.PAYMENT_METHODS: raise RepairValidationError("Unsupported payment method")
        if inp.amount <= ZERO: raise RepairValidationError("Payment amount must be greater than zero")
        if idempotency_key:
            existing = self.session.scalar(select(RepairPayment).where(RepairPayment.idempotency_key == idempotency_key).with_for_update())
            if existing is not None:
                if existing.repair_id != repair_id or existing.payment_method != inp.method.upper() or self.money(existing.amount) != self.money(inp.amount) or existing.reference != inp.reference or existing.payment_type != inp.payment_type:
                    raise RepairValidationError("Idempotency key was already used for a different repair payment")
                return existing
        repair = self.session.scalar(select(Repair).where(Repair.id == repair_id, Repair.branch_id == branch_id).with_for_update())
        if repair is None: raise RepairValidationError("Repair not found")
        if repair.status == "CANCELLED": raise RepairValidationError("Cannot add a payment to a cancelled repair")
        payment = RepairPayment(repair_id=repair.id, payment_method=method, amount=self.money(inp.amount), payment_datetime=datetime.now(timezone.utc), reference=inp.reference, proof_reference=inp.reference, proof_no=NumberingService.next_number(self.session, "REC", str(branch_id)), payment_type=inp.payment_type, idempotency_key=idempotency_key)
        self.session.add(payment); self.session.flush()
        self._audit(branch_id, actor_user_id, "REPAIR_PAYMENT_ADDED", repair, payment.payment_datetime, {"amount": str(payment.amount), "method": method})
        post_ledger_entries(self.session, build_repair_payment_movements(payment))
        return payment

    def reverse_payment(self, repair_id: uuid.UUID, payment_id: uuid.UUID, branch_id: uuid.UUID, actor_user_id: uuid.UUID, *, reason: str) -> RepairPayment:
        """Explicit, audited refund/reversal of a repair payment (Requirements 09): history is never deleted.

        The reversal is a new negative payment dated now (a cash outflow today), linked to the original."""
        if not (reason or "").strip(): raise RepairValidationError("Reversal reason is required")
        repair = self.session.scalar(select(Repair).where(Repair.id == repair_id, Repair.branch_id == branch_id).with_for_update())
        if repair is None: raise RepairValidationError("Repair not found")
        original = self.session.scalar(select(RepairPayment).where(RepairPayment.id == payment_id, RepairPayment.repair_id == repair.id).with_for_update())
        if original is None or original.payment_type != "RECEIPT": raise RepairValidationError("Only a received payment can be reversed")
        if self.session.scalar(select(RepairPayment.id).where(RepairPayment.reversal_of_id == original.id)) is not None:
            raise RepairValidationError("This payment was already reversed")
        now = datetime.now(timezone.utc)
        rev = RepairPayment(repair_id=repair.id, payment_method=original.payment_method, amount=-self.money(original.amount), payment_datetime=now,
                            reference=f"Reversal of {original.proof_no or original.id}", payment_type="REVERSAL", reversal_of_id=original.id)
        self.session.add(rev); self.session.flush()
        repair.version += 1
        self._audit(branch_id, actor_user_id, "REPAIR_PAYMENT_REVERSED", repair, now,
                    {"reason": reason.strip(), "reversal_of": str(original.id), "amount": str(original.amount), "method": original.payment_method})
        post_ledger_entries(self.session, build_repair_payment_movements(rev))
        return rev

    def import_historical(self, *, branch_id: uuid.UUID, actor_user_id: uuid.UUID, done_on: date, device_brand: str | None, model: str | None,
                          description: str | None, final_amount: Decimal, parts_cost: Decimal, history_ref: str, cost_item_id: uuid.UUID | None,
                          notes: str | None = None) -> tuple[Repair, bool]:
        """Admin back-fill of a completed, paid, delivered repair from the old spreadsheets (dated in the past).

        Idempotent on `history_ref` (stored as repair_invoice_ref). Parts cost has no stock item, so it is recorded as the
        part's fifo_cost without touching stock; repair profit = final amount - that cost, like any other repair."""
        existing = self.session.scalar(select(Repair).where(Repair.repair_invoice_ref == history_ref, Repair.branch_id == branch_id))
        if existing is not None:
            return existing, True
        final_amount, parts_cost = self.money(final_amount), self.money(parts_cost)
        if final_amount < ZERO or parts_cost < ZERO:
            raise RepairValidationError("Amounts cannot be negative")
        if parts_cost > ZERO and cost_item_id is None:
            raise RepairValidationError("A cost item is required to record historical parts cost")
        when = datetime(done_on.year, done_on.month, done_on.day, 12, 0, tzinfo=timezone.utc)
        repair = Repair(
            branch_id=branch_id, repair_no=NumberingService.next_number(self.session, "REP", str(branch_id)), status="DELIVERED",
            device_brand=device_brand, model=model, date_in=when, hand_over_date=done_on, description_amount=description,
            repair_invoice_ref=history_ref, advance_payment=ZERO, total_amount=final_amount, labour_amount=final_amount - parts_cost if final_amount >= parts_cost else final_amount,
            reported_fault=description, final_amount=final_amount, notes=notes or "Imported from old spreadsheet records",
        )
        self.session.add(repair); self.session.flush()
        imported_payment = None
        imported_parts: list[RepairPart] = []
        if final_amount > ZERO:
            imported_payment = RepairPayment(repair_id=repair.id, payment_method="CASH", amount=final_amount, payment_datetime=when,
                                             reference=history_ref, proof_reference=history_ref, payment_type="RECEIPT",
                                             proof_no=NumberingService.next_number(self.session, "REC", str(branch_id)), idempotency_key=f"{history_ref}:payment")
            self.session.add(imported_payment)
        if parts_cost > ZERO:
            imported_part = RepairPart(repair_id=repair.id, item_id=cost_item_id, quantity=Decimal("1"), charge_amount=ZERO, fifo_cost=parts_cost,
                                       status="USED", stock_movement_id=None, notes="Historical parts cost (no stock item)")
            self.session.add(imported_part)
            imported_parts.append(imported_part)
        self._audit(branch_id, actor_user_id, "REPAIR_HISTORY_IMPORTED", repair, when, {"repair_no": repair.repair_no, "final_amount": str(final_amount), "parts_cost": str(parts_cost), "ref": history_ref})
        self.session.flush()
        if imported_payment is not None:
            post_ledger_entries(self.session, build_repair_payment_movements(imported_payment))
        post_ledger_entries(self.session, build_repair_delivered_movements(repair, imported_parts))
        return repair, False

    def advance_paid_net(self, repair_id: uuid.UUID, branch_id: uuid.UUID) -> Decimal:
        repair = self.session.scalar(select(Repair).where(Repair.id == repair_id, Repair.branch_id == branch_id))
        if repair is None: raise RepairValidationError("Repair not found")
        paid = self.session.scalar(select(func.coalesce(func.sum(RepairPayment.amount), 0)).where(RepairPayment.repair_id == repair_id, RepairPayment.payment_type == "RECEIPT")) or 0
        reversed_amount = self.session.scalar(select(func.coalesce(func.sum(RepairPayment.amount), 0)).where(RepairPayment.repair_id == repair_id, RepairPayment.payment_type == "REVERSAL")) or 0
        net = self.money(Decimal(paid) + Decimal(reversed_amount))  # reversals are negative
        return net if net > ZERO else ZERO

    def outstanding(self, repair_id: uuid.UUID, branch_id: uuid.UUID) -> Decimal:
        repair = self.session.scalar(select(Repair).where(Repair.id == repair_id, Repair.branch_id == branch_id))
        if repair is None: raise RepairValidationError("Repair not found")
        paid = self.session.scalar(select(func.coalesce(func.sum(RepairPayment.amount), 0)).where(RepairPayment.repair_id == repair_id, RepairPayment.payment_type == "RECEIPT")) or 0
        reversed_amount = self.session.scalar(select(func.coalesce(func.sum(RepairPayment.amount), 0)).where(RepairPayment.repair_id == repair_id, RepairPayment.payment_type == "REVERSAL")) or 0
        return self.money(Decimal(repair.total_amount) - Decimal(paid) - Decimal(reversed_amount))   # reversals are negative amounts

    def finalize_amounts(self, repair_id: uuid.UUID, branch_id: uuid.UUID, actor_user_id: uuid.UUID, *, version: int | None = None, final_amount: Decimal, labour_amount: Decimal, discount_amount: Decimal = ZERO, repair_invoice_ref: str | None = None, description_amount: str | None = None, hand_over_date: date | None = None) -> Repair:
        if final_amount < ZERO or labour_amount < ZERO or discount_amount < ZERO: raise RepairValidationError("Amounts cannot be negative")
        repair = self.session.scalar(select(Repair).where(Repair.id == repair_id, Repair.branch_id == branch_id).with_for_update())
        if repair is None: raise RepairValidationError("Repair not found")
        if version is not None and repair.version != version: raise RepairValidationError("Repair changed; reload before editing")
        if repair.status not in self.ACTIVE_STATUSES:
            raise RepairValidationError(f"Repair amounts cannot be finalized while repair is {repair.status}")
        cleaned_ref = self._check_invoice_ref_unique(branch_id, repair_invoice_ref, exclude_repair_id=repair.id) if repair_invoice_ref is not None else repair.repair_invoice_ref
        repair.final_amount = self.money(final_amount); repair.total_amount = self.money(final_amount); repair.labour_amount = self.money(labour_amount)
        repair.discount_amount = self.money(discount_amount)
        repair.repair_invoice_ref = cleaned_ref; repair.description_amount = description_amount; repair.hand_over_date = hand_over_date
        # Chunk 16l: RepairWarranty creation moved from finalize_amounts to handover (deliver).
        repair.version += 1
        self._audit(branch_id, actor_user_id, "REPAIR_FINALIZED", repair, datetime.now(timezone.utc), {"final_amount": str(repair.final_amount), "labour_amount": str(repair.labour_amount), "discount_amount": str(repair.discount_amount)})
        self.session.flush(); return repair

    def _apply_handover_warranty(self, repair: Repair, start: date, warranty_period: str | None) -> None:
        raw_period = warranty_period if warranty_period is not None else repair.warranty_period
        period = (raw_period or "").strip()
        if not period or period.upper() in {"NONE", "NO WARRANTY"}:
            if warranty_period is not None:
                repair.warranty_period = "NONE"
            return
        if period.upper() in {"CHECKING ONLY", "CHECKING"}:
            repair.warranty_period = "CHECKING ONLY"
            expiry = start + timedelta(days=CHECKING_ONLY_DAYS)
        else:
            m = re.fullmatch(r"(\d+)\s*(DAY|DAYS|MONTH|MONTHS|YEAR|YEARS)", period, re.I)
            if not m:
                raise RepairValidationError("Unsupported repair warranty period")
            try:
                expiry = calculate_expiry(start, m.group(2), int(m.group(1)))
            except WarrantyCalculationError as exc:
                raise RepairValidationError(str(exc))
            repair.warranty_period = period.upper()
        existing = self.session.scalar(select(RepairWarranty).where(RepairWarranty.repair_id == repair.id).with_for_update())
        if existing is None:
            self.session.add(RepairWarranty(repair_id=repair.id, start_date=start, expiry_date=expiry, warranty_period=repair.warranty_period, status="ACTIVE"))
        else:
            existing.start_date = start
            existing.expiry_date = expiry
            existing.warranty_period = repair.warranty_period
            existing.status = "ACTIVE"

    def deliver(self, repair_id: uuid.UUID, branch_id: uuid.UUID, actor_user_id: uuid.UUID, *, version: int | None = None, admin_override: bool = False, hand_over_date: date | None = None, warranty_period: str | None = None) -> Repair:
        repair = self.session.scalar(select(Repair).where(Repair.id == repair_id, Repair.branch_id == branch_id).with_for_update())
        if repair is None:
            raise RepairValidationError("Repair not found")
        if version is not None and repair.version != version:
            raise RepairValidationError("Repair changed; reload before editing")
        if repair.status != "READY":
            raise RepairValidationError("Only READY repairs can be delivered")
        outstanding = self.outstanding(repair.id, branch_id)
        if outstanding > ZERO and not admin_override:
            raise RepairValidationError("Outstanding repair balance requires Admin approval before delivery")
        repair.status = "DELIVERED"
        repair.version += 1
        repair.hand_over_date = hand_over_date or repair.hand_over_date or today_local()
        self._apply_handover_warranty(repair, repair.hand_over_date, warranty_period)
        if admin_override:
            repair.authorized_by = actor_user_id
        self._audit(branch_id, actor_user_id, "REPAIR_DELIVERED", repair, datetime.now(timezone.utc), {
            "outstanding": str(outstanding), "admin_override": admin_override,
            "hand_over_date": repair.hand_over_date.isoformat() if repair.hand_over_date else None,
            "warranty_period": repair.warranty_period,
        })
        self.session.flush()
        parts = list(self.session.scalars(select(RepairPart).where(RepairPart.repair_id == repair.id)))
        post_ledger_entries(self.session, build_repair_delivered_movements(repair, parts))
        return repair

    def handover_returned(
        self,
        repair_id: uuid.UUID,
        branch_id: uuid.UUID,
        actor_user_id: uuid.UUID,
        *,
        version: int | None = None,
        hand_over_date: date | None = None,
        refund_amount: Decimal | None = None,
        refund_method: str | None = None,
        refund_reference: str | None = None,
    ) -> Repair:
        """Complete handover of a RETURNED TO CUSTOMER (unrepairable) device.

        Records hand_over_date and optional advance refund (partial or full).
        CASH refund posts CASH_OUT + DRAWER_OUT (reduces expected drawer cash).
        CARD/ONLINE refund posts NON_CASH_OUT only.
        """
        repair = self.session.scalar(select(Repair).where(Repair.id == repair_id, Repair.branch_id == branch_id).with_for_update())
        if repair is None:
            raise RepairValidationError("Repair not found")
        if version is not None and repair.version != version:
            raise RepairValidationError("Repair changed; reload before editing")
        if repair.status != "RETURNED TO CUSTOMER":
            raise RepairValidationError("Only RETURNED TO CUSTOMER repairs can use returned handover")
        now = datetime.now(timezone.utc)
        net_advance = self.advance_paid_net(repair.id, branch_id)
        refund_val = self.money(refund_amount) if refund_amount is not None else ZERO
        if refund_val < ZERO:
            raise RepairValidationError("Refund amount cannot be negative")
        refund_payment = None
        if refund_val > ZERO:
            if refund_val > net_advance:
                raise RepairValidationError(
                    f"Refund amount Rs. {refund_val} cannot exceed advance paid Rs. {net_advance}"
                )
            method = (refund_method or "CASH").strip().upper()
            if method not in self.PAYMENT_METHODS:
                raise RepairValidationError("Unsupported refund payment method")
            clean_ref = (refund_reference or "").strip() or f"Advance refund ({repair.repair_no})"
            refund_payment = RepairPayment(
                repair_id=repair.id,
                payment_method=method,
                amount=-refund_val,
                payment_datetime=now,
                reference=clean_ref,
                proof_reference=clean_ref,
                proof_no=NumberingService.next_number(self.session, "REC", str(branch_id)),
                payment_type="REVERSAL",
                reversal_of_id=None,
            )
            self.session.add(refund_payment)
            self.session.flush()
            post_ledger_entries(self.session, build_repair_payment_movements(refund_payment))
            self._audit(branch_id, actor_user_id, "REPAIR_ADVANCE_REFUNDED", repair, now, {
                "refund_amount": str(refund_val),
                "refund_method": method,
                "refund_reference": clean_ref,
                "proof_no": refund_payment.proof_no,
                "advance_before": str(net_advance),
                "advance_remaining": str(self.money(net_advance - refund_val)),
            })

        repair.hand_over_date = hand_over_date or repair.hand_over_date or today_local()
        repair.warranty_period = "NONE"
        repair.version += 1
        self._audit(branch_id, actor_user_id, "REPAIR_RETURN_HANDOVER", repair, now, {
            "hand_over_date": repair.hand_over_date.isoformat() if repair.hand_over_date else None,
            "warranty_period": "NONE",
            "refund_amount": str(refund_val) if refund_val > ZERO else "0.00",
            "refund_method": refund_payment.payment_method if refund_payment else None,
        })
        self.session.flush()
        return repair

    def create_quick_repair(
        self,
        *,
        branch_id: uuid.UUID,
        actor_user_id: uuid.UUID,
        service_date: date | None = None,
        device: str | None = None,
        service_id: uuid.UUID | None = None,
        service_name: str | None = None,
        service_type: str,
        amount: Decimal,
        payment_method: str = "CASH",
        notes: str | None = None,
        idempotency_key: str | None = None,
    ) -> Repair:
        """Chunk 16o Fix 8 — create and immediately complete a Quick Repair."""
        stype = (service_type or "").strip().upper()
        if stype not in {"SOFTWARE", "HARDWARE"}:
            raise RepairValidationError("Service type must be SOFTWARE or HARDWARE")
        method = (payment_method or "CASH").strip().upper()
        if method not in self.PAYMENT_METHODS:
            raise RepairValidationError("Unsupported payment method")
        amt = self.money(amount)
        if amt <= ZERO:
            raise RepairValidationError("Amount must be greater than zero")

        if idempotency_key:
            existing_pay = self.session.scalar(
                select(RepairPayment).where(RepairPayment.idempotency_key == idempotency_key)
            )
            if existing_pay is not None:
                existing_repair = self.session.get(Repair, existing_pay.repair_id)
                if existing_repair is not None:
                    return existing_repair

        svc = None
        final_service_name = (service_name or "").strip()
        if service_id is not None:
            svc = self.session.scalar(
                select(RepairServiceItem).where(
                    RepairServiceItem.id == service_id,
                    RepairServiceItem.branch_id == branch_id,
                )
            )
            if svc is None:
                raise RepairValidationError("Selected quick repair service not found")
            if not final_service_name:
                final_service_name = svc.name
        if not final_service_name:
            raise RepairValidationError("Repair or Service name is required")

        # Auto-add new service name into catalog if it doesn't exist yet.
        if svc is None:
            svc = self.session.scalar(
                select(RepairServiceItem).where(
                    RepairServiceItem.branch_id == branch_id,
                    func.lower(RepairServiceItem.name) == final_service_name.lower(),
                )
            )
            if svc is None:
                svc = RepairServiceItem(
                    branch_id=branch_id,
                    name=final_service_name,
                    service_type=stype,
                    default_amount=amt,
                    is_active=True,
                )
                self.session.add(svc)
                self.session.flush()

        svc_date = service_date or today_local()
        now_utc = datetime.now(timezone.utc)
        # If dated today, keep actual current timestamp so day bounds match; otherwise noon UTC on svc_date.
        when = now_utc if svc_date == today_local() else datetime(svc_date.year, svc_date.month, svc_date.day, 12, 0, tzinfo=timezone.utc)
        device_text = (device or "").strip() or None
        repair = Repair(
            branch_id=branch_id,
            repair_no=NumberingService.next_number(self.session, "REP", str(branch_id)),
            status="DELIVERED",
            model=device_text,
            date_in=when,
            hand_over_date=svc_date,
            reported_fault=f"[{stype}] {final_service_name}",
            description_amount=final_service_name,
            advance_payment=ZERO,
            total_amount=amt,
            labour_amount=amt,
            final_amount=amt,
            warranty_period="NONE",
            notes=(notes or "").strip() or None,
            is_quick_repair=True,
            quick_service_id=svc.id,
            quick_service_name=final_service_name,
            quick_service_type=stype,
        )
        self.session.add(repair)
        self.session.flush()

        pay = RepairPayment(
            repair_id=repair.id,
            payment_method=method,
            amount=amt,
            payment_datetime=when,
            reference=f"Quick repair: {final_service_name}",
            proof_reference=repair.repair_no,
            proof_no=NumberingService.next_number(self.session, "REC", str(branch_id)),
            payment_type="RECEIPT",
            idempotency_key=idempotency_key,
        )
        self.session.add(pay)
        self.session.flush()

        self._audit(branch_id, actor_user_id, "REPAIR_QUICK_CREATED", repair, when, {
            "repair_no": repair.repair_no,
            "service_name": final_service_name,
            "service_type": stype,
            "device": device_text,
            "amount": str(amt),
            "payment_method": method,
            "service_date": svc_date.isoformat(),
        })
        post_ledger_entries(self.session, build_repair_payment_movements(pay))
        post_ledger_entries(self.session, build_repair_delivered_movements(repair, []))
        self.session.flush()
        return repair

    def void_quick_repair(
        self,
        *,
        repair_id: uuid.UUID,
        branch_id: uuid.UUID,
        admin_user_id: uuid.UUID,
        reason: str,
        version: int | None = None,
    ) -> Repair:
        """Chunk 16o Fix 8 — Admin-only void of a Quick Repair with payment reversal."""
        cleaned = (reason or "").strip()
        if not cleaned:
            raise RepairValidationError("Void reason is required")
        repair = self.session.scalar(
            select(Repair).where(Repair.id == repair_id, Repair.branch_id == branch_id).with_for_update()
        )
        if repair is None:
            raise RepairValidationError("Repair not found")
        if not getattr(repair, "is_quick_repair", False):
            raise RepairValidationError("Only quick repairs can be voided with this action")
        if version is not None and repair.version != version:
            raise RepairValidationError("Repair changed; reload before editing")
        if repair.status == "CANCELLED":
            raise RepairValidationError("Quick repair is already voided")

        now = datetime.now(timezone.utc)
        receipts = list(
            self.session.scalars(
                select(RepairPayment)
                .where(RepairPayment.repair_id == repair.id, RepairPayment.payment_type == "RECEIPT")
                .with_for_update()
            ).all()
        )
        for orig in receipts:
            already_rev = self.session.scalar(
                select(RepairPayment.id).where(RepairPayment.reversal_of_id == orig.id)
            )
            if already_rev is None:
                rev = RepairPayment(
                    repair_id=repair.id,
                    payment_method=orig.payment_method,
                    amount=-self.money(orig.amount),
                    payment_datetime=now,
                    reference=f"Void quick repair {repair.repair_no}: {cleaned}",
                    proof_reference=orig.proof_no,
                    proof_no=NumberingService.next_number(self.session, "REC", str(branch_id)),
                    payment_type="REVERSAL",
                    reversal_of_id=orig.id,
                )
                self.session.add(rev)
                self.session.flush()
                post_ledger_entries(self.session, build_repair_payment_movements(rev))

        post_ledger_entries(
            self.session,
            build_repair_cancel_movements(repair, [], was_delivered=True, created_by=admin_user_id, occurred_at=now),
        )
        repair.status = "CANCELLED"
        repair.notes = (f"{repair.notes}\n" if repair.notes else "") + f"Voided: {cleaned}"
        repair.version += 1
        self._audit(branch_id, admin_user_id, "REPAIR_QUICK_VOIDED", repair, now, {
            "reason": cleaned,
            "repair_no": repair.repair_no,
            "amount_reversed": str(self.money(repair.final_amount or repair.total_amount)),
        })
        self.session.flush()
        return repair

    def cancel(self, repair_id: uuid.UUID, branch_id: uuid.UUID, actor_user_id: uuid.UUID, *, version: int | None = None, reason: str) -> Repair:
        repair = self.session.scalar(select(Repair).where(Repair.id == repair_id, Repair.branch_id == branch_id).with_for_update())
        if repair is None: raise RepairValidationError("Repair not found")
        if version is not None and repair.version != version: raise RepairValidationError("Repair changed; reload before editing")
        if repair.status == "CANCELLED": raise RepairValidationError("Repair already cancelled")
        parts = list(self.session.scalars(select(RepairPart).where(RepairPart.repair_id == repair.id).with_for_update()))
        now = datetime.now(timezone.utc)
        was_delivered = repair.status == "DELIVERED"
        # Build before _restore_part_if_good mutates the part statuses, so the
        # reversal uses exactly the parts that were expensed at delivery.
        cancel_movements = build_repair_cancel_movements(
            repair, [p for p in parts if (p.status or "").upper() == "USED"],
            was_delivered=was_delivered, created_by=actor_user_id,
        )
        for part in parts:
            if part.status == "USED":
                # Cancellation restores good/unused parts. A damaged part remains lost
                # and is explicitly recorded for Admin review; payment history is untouched.
                self._restore_part_if_good(part, branch_id, repair.id, now, actor_user_id)
        repair.status = "CANCELLED"; repair.version += 1; repair.notes = (repair.notes + "\n" if repair.notes else "") + f"Cancelled: {reason}"
        self._audit(branch_id, actor_user_id, "REPAIR_CANCELLED", repair, now, {"reason": reason})
        post_ledger_entries(self.session, cancel_movements)
        self.session.flush(); return repair

    def mark_notified(self, repair_id: uuid.UUID, branch_id: uuid.UUID, actor_user_id: uuid.UUID, *, version: int | None = None) -> Repair:
        repair = self.session.scalar(select(Repair).where(Repair.id == repair_id, Repair.branch_id == branch_id).with_for_update())
        if repair is None:
            raise RepairValidationError("Repair not found")
        if version is not None and repair.version != version:
            raise RepairValidationError("Repair changed; reload before editing")
        now = datetime.now(timezone.utc)
        repair.customer_notified_at = now
        repair.version += 1
        self._audit(branch_id, actor_user_id, "REPAIR_CUSTOMER_NOTIFIED", repair, now, {"customer_notified_at": now.isoformat()})
        self.session.flush()
        return repair

    def mark_unrepairable(self, repair_id: uuid.UUID, branch_id: uuid.UUID, actor_user_id: uuid.UUID, *, version: int | None = None, reason: str) -> Repair:
        cleaned_reason = (reason or "").strip()
        if not cleaned_reason:
            raise RepairValidationError("Return reason is required")
        repair = self.session.scalar(select(Repair).where(Repair.id == repair_id, Repair.branch_id == branch_id).with_for_update())
        if repair is None:
            raise RepairValidationError("Repair not found")
        if version is not None and repair.version != version:
            raise RepairValidationError("Repair changed; reload before editing")
        if repair.status in {"DELIVERED", "RETURNED TO CUSTOMER", "CANCELLED"}:
            raise RepairValidationError(f"Repair cannot be marked unrepairable while status is {repair.status}")
        now = datetime.now(timezone.utc)
        parts = list(self.session.scalars(select(RepairPart).where(RepairPart.repair_id == repair.id).with_for_update()))
        for part in parts:
            if part.status == "USED":
                self._restore_part_if_good(part, branch_id, repair.id, now, actor_user_id)
        repair.status = "RETURNED TO CUSTOMER"
        repair.return_reason = cleaned_reason
        repair.hand_over_date = today_local()
        repair.final_amount = ZERO
        repair.total_amount = ZERO
        repair.labour_amount = ZERO
        repair.discount_amount = ZERO
        repair.version += 1
        repair.notes = (repair.notes + "\n" if repair.notes else "") + f"Returned (unrepairable): {cleaned_reason}"
        self._audit(branch_id, actor_user_id, "REPAIR_RETURNED_UNREPAIRABLE", repair, now, {"reason": cleaned_reason})
        self.session.flush()
        return repair

    def timeline(self, repair_id: uuid.UUID, branch_id: uuid.UUID) -> list[dict]:
        repair = self.session.scalar(select(Repair).where(Repair.id == repair_id, Repair.branch_id == branch_id))
        if repair is None:
            raise RepairValidationError("Repair not found")
        events: list[dict] = []
        if repair.date_in:
            events.append({
                "type": "RECEIVED",
                "timestamp": repair.date_in.isoformat(),
                "title": "Device received",
                "detail": repair.reported_fault or "Repair job created",
            })
        audit_rows = self.session.scalars(
            select(AuditLog)
            .where(AuditLog.entity_type == "REPAIR", AuditLog.entity_id == repair.id)
            .order_by(AuditLog.timestamp.asc())
        ).all()
        for row in audit_rows:
            after = row.after_json or {}
            action = row.action_type or "EVENT"
            if action == "REPAIR_CREATED":
                continue
            elif action == "REPAIR_STATUS_CHANGED":
                title = f"Status → {after.get('status', 'Updated')}"
                detail = None
            elif action == "REPAIR_CUSTOMER_NOTIFIED":
                title = "Customer notified to collect"
                detail = "Phone call recorded"
            elif action == "REPAIR_RETURNED_UNREPAIRABLE":
                title = "Returned — Unrepairable"
                detail = after.get("reason")
            elif action == "REPAIR_DELIVERED":
                title = "Collected & Delivered"
                detail = "Handed over to customer"
                if after.get("warranty_period") and str(after.get("warranty_period")).upper() != "NONE":
                    detail += f" · Warranty: {after.get('warranty_period')}"
            elif action == "REPAIR_RETURN_HANDOVER":
                title = "Returned device handed over"
                detail = f"Hand-over date: {after.get('hand_over_date') or 'recorded'}"
                if after.get("refund_amount") and Decimal(str(after.get("refund_amount"))) > ZERO:
                    detail += f" · Refund: Rs. {after.get('refund_amount')} ({after.get('refund_method') or 'CASH'})"
            elif action == "REPAIR_ADVANCE_REFUNDED":
                title = "Advance refunded"
                detail = f"Rs. {after.get('refund_amount', '0')} via {after.get('refund_method', 'CASH')}"
                if after.get("refund_reference"):
                    detail += f" · {after.get('refund_reference')}"
            elif action == "REPAIR_QUICK_CREATED":
                title = "Quick repair completed"
                detail = f"{after.get('service_type', '')} · {after.get('service_name', '')} · Rs. {after.get('amount', '0')} ({after.get('payment_method', '')})"
            elif action == "REPAIR_QUICK_VOIDED":
                title = "Quick repair voided"
                detail = after.get("reason")
            elif action == "REPAIR_WARRANTY_CLAIM_CREATED":
                title = f"Warranty claim created ({after.get('claim_no', '')})"
                detail = after.get("reported_issue")
            elif action == "REPAIR_WARRANTY_CLAIM_REPLACED":
                title = f"Warranty claim replaced from stock ({after.get('claim_no', '')})"
                detail = f"{after.get('item_code', '')} × {after.get('quantity', '1')}"
                if after.get("replacement_charge") and Decimal(str(after.get("replacement_charge"))) > ZERO:
                    detail += f" · Charge Rs. {after.get('replacement_charge')}"
            elif action == "REPAIR_WARRANTY_CLAIM_DAMAGE_LOSS":
                title = f"Warranty claim written off as shop loss ({after.get('claim_no', '')})"
                detail = row.reason
            elif action == "REPAIR_WARRANTY_CLAIM_SENT_TO_SUPPLIER":
                title = f"Warranty claim sent to supplier ({after.get('claim_no', '')})"
                detail = " · ".join(str(x) for x in (after.get("supplier_name"), after.get("supplier_ref")) if x) or row.reason
            elif action == "REPAIR_WARRANTY_CLAIM_SUPPLIER_RETURNED":
                title = f"Supplier returned replacement ({after.get('claim_no', '')})"
                detail = f"{after.get('item_code', '')} × {after.get('quantity', '1')}"
            elif action == "REPAIR_WARRANTY_CLAIM_REJECTED":
                title = f"Warranty claim rejected ({after.get('claim_no', '')})"
                detail = after.get("reason") or row.reason
            elif action == "REPAIR_FINALIZED":
                title = "Final amounts updated"
                disc_val = Decimal(str(after.get('discount_amount', '0') or '0'))
                if disc_val > ZERO:
                    detail = f"Final: Rs. {after.get('final_amount', '0')} (Labour: Rs. {after.get('labour_amount', '0')}, Discount: Rs. {self.money(disc_val)})"
                else:
                    detail = f"Final: Rs. {after.get('final_amount', '0')} (Labour: Rs. {after.get('labour_amount', '0')})"
            elif action == "REPAIR_CANCELLED":
                title = "Repair cancelled"
                detail = after.get("reason")
            else:
                title = action.replace("REPAIR_", "").replace("_", " ").title()
                detail = row.reason
            events.append({
                "type": action,
                "timestamp": row.timestamp.isoformat(),
                "title": title,
                "detail": detail,
            })
        payments = self.session.scalars(
            select(RepairPayment)
            .where(RepairPayment.repair_id == repair.id)
            .order_by(RepairPayment.payment_datetime.asc())
        ).all()
        for pay in payments:
            is_rev = pay.payment_type == "REVERSAL"
            events.append({
                "type": "PAYMENT_REVERSED" if is_rev else "PAYMENT",
                "timestamp": pay.payment_datetime.isoformat(),
                "title": f"Payment {'reversed' if is_rev else 'received'} · {pay.payment_method}",
                "detail": f"Rs. {self.money(Decimal(pay.amount))}" + (f" · {pay.proof_no}" if pay.proof_no else ""),
            })
        events.sort(key=lambda e: e["timestamp"])
        return events

    def _restore_part_if_good(self, part: RepairPart, branch_id: uuid.UUID, repair_id: uuid.UUID, now: datetime, actor_user_id: uuid.UUID) -> None:
        if part.serialized_unit_id:
            unit = self.session.scalar(select(SerializedUnit).where(SerializedUnit.id == part.serialized_unit_id).with_for_update())
            if unit is not None and unit.status == "ATTACHED_TO_REPAIR":
                unit.status = "IN_STOCK"
        movement = self.session.scalar(select(StockMovement).where(StockMovement.id == part.stock_movement_id).with_for_update()) if part.stock_movement_id else None
        if movement is None: return
        allocations = list(self.session.scalars(select(FifoAllocation).where(FifoAllocation.stock_movement_id == movement.id, FifoAllocation.purchase_lot_id.is_not(None)).order_by(FifoAllocation.created_at.desc(), FifoAllocation.id.desc()).with_for_update()))
        remaining = Decimal(part.quantity)
        reverse = StockMovement(branch_id=branch_id, item_id=part.item_id, source_type="REPAIR_PART_RETURN", source_id=repair_id, quantity_delta=part.quantity, occurred_at=now, reason="Repair cancellation")
        self.session.add(reverse); self.session.flush()
        for alloc in allocations:
            if remaining <= ZERO: break
            take = min(remaining, Decimal(alloc.allocated_quantity))
            lot = self.session.scalar(select(PurchaseLot).where(PurchaseLot.id == alloc.purchase_lot_id).with_for_update())
            if lot:
                lot.remaining_quantity = Decimal(lot.remaining_quantity) + take; lot.is_closed = False
                self.session.add(FifoAllocation(stock_movement_id=reverse.id, purchase_lot_id=lot.id, allocated_quantity=take, allocated_unit_cost=lot.unit_cost, allocation_status="REPAIR_RETURN", created_at=now))
                remaining -= take
        if remaining > ZERO:
            self.session.add(FifoAllocation(stock_movement_id=reverse.id, purchase_lot_id=None, allocated_quantity=remaining, allocated_unit_cost=None, allocation_status="UNRESOLVED_REPAIR_RETURN", created_at=now))
        part.status = "RETURNED"

    def _audit(self, branch_id, actor_user_id, action, repair, timestamp, after):
        self.session.add(AuditLog(branch_id=branch_id, actor_user_id=actor_user_id, action_type=action, entity_type="REPAIR", entity_id=repair.id, timestamp=timestamp, after_json=after, source_transaction_id=repair.id))
