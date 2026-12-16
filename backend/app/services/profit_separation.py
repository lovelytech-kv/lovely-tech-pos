"""Chunk 8b — Profit Separation report (read-only).

Boss Excel management table:

* Accessories  = POS sales of non-IMEI items (revenue - FIFO cost)
* Phones       = POS sales of IMEI-tracked items (revenue - actual IMEI cost)
* Repair       = DELIVERED repairs (charge - parts FIFO cost - consumables FIFO cost)
* Consumables  = informational breakdown of the consumables cost already included in Repair
* Damage/Loss  = stock write-off losses (ledger DAMAGE_LOSS / damaged-return LOSS,
                 net of audited damage restocks)

Design notes
------------
Sales revenue and FIFO cost are classified per sale line (so a mixed phone +
accessory sale splits cleanly).  Returns are attributed to the original sale
line's section; good AND damaged returns reverse the returned cost, while a
damaged return's LOSS is booked to Damage/Loss (matching the append-only ledger
build_return_movements semantics).  Voided sales are excluded entirely.

Repair income/parts/consumables are computed from delivered repairs whose
effective delivery date (hand_over_date, falling back to shop-local date_in) is
inside the requested range.  Damage/Loss uses ledger entries in shop-local
``entry_date`` boundaries.  This service never writes or commits.

Repair profit (used by the boss Excel layout and future reports):
    repair.revenue - repair.parts_cost - repair.consumables_cost
Total business profit:
    accessories.profit + phones.profit + repair.profit - damage_loss.cost
which equals total.revenue - total.cost.
"""
from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import date
from decimal import Decimal, ROUND_HALF_UP

from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session

from app.core.time import local_date_range_bounds, local_date
from app.models.inventory import FifoAllocation, StockMovement
from app.models.ledger import LedgerEntry
from app.models.master import Item
from app.models.sales import (
    Repair,
    RepairConsumable,
    RepairPart,
    Return,
    ReturnLine,
    Sale,
    SaleLine,
)
from app.schemas.profit_separation import (
    ProfitConsumablesOut,
    ProfitDamageLossOut,
    ProfitRepairOut,
    ProfitSectionOut,
    ProfitSeparationOut,
    ProfitTotalOut,
)

CENT = Decimal("0.01")
ZERO = Decimal("0")


def money(value) -> Decimal:
    result = Decimal(value or 0).quantize(CENT, rounding=ROUND_HALF_UP)
    return Decimal("0.00") if result == ZERO else result


def _fmt(value: Decimal) -> str:
    return str(money(value))


def _section_for_item(item: Item | None) -> str | None:
    """Accessories vs Phones classification for a POS sale line."""
    if item is None:
        return None
    kind = (item.item_kind or "POS").strip().upper()
    if kind != "POS":
        return None
    tracking = (item.tracking_method or "QUANTITY_FIFO").strip().upper()
    return "phones" if tracking == "IMEI" else "accessories"


@dataclass
class _SectionAccumulator:
    revenue: Decimal = ZERO
    cost: Decimal = ZERO
    line_count: int = 0


@dataclass
class _RepairAccumulator:
    revenue: Decimal = ZERO
    parts_cost: Decimal = ZERO
    consumables_cost: Decimal = ZERO
    repair_count: int = 0
    attach_count: int = 0


class ProfitSeparationService:
    def __init__(self, session: Session):
        self.session = session
        self._line_cost_cache: dict[uuid.UUID, Decimal] = {}

    def _line_fifo_cost(self, line_id: uuid.UUID) -> Decimal:
        cached = self._line_cost_cache.get(line_id)
        if cached is not None:
            return cached
        value = self.session.scalar(
            select(func.coalesce(
                func.sum(FifoAllocation.allocated_quantity * FifoAllocation.allocated_unit_cost),
                0,
            ))
            .join(StockMovement, StockMovement.id == FifoAllocation.stock_movement_id)
            .where(
                StockMovement.source_type == "SALE",
                StockMovement.source_id == line_id,
                FifoAllocation.allocated_unit_cost.is_not(None),
            )
        )
        cost = money(value)
        self._line_cost_cache[line_id] = cost
        return cost

    def _sales_sections(self, *, branch_id, date_from: date, date_to: date) -> tuple[dict[str, _SectionAccumulator], list[SaleLine]]:
        accumulators = {
            "accessories": _SectionAccumulator(),
            "phones": _SectionAccumulator(),
        }
        bound_start, bound_end = local_date_range_bounds(date_from, date_to)
        sale_rows = self.session.execute(
            select(SaleLine, Item)
            .join(Sale, Sale.id == SaleLine.sale_id)
            .join(Item, Item.id == SaleLine.item_id)
            .where(
                Sale.branch_id == branch_id,
                Sale.status == "COMPLETED",
                Sale.sale_datetime >= bound_start,
                Sale.sale_datetime < bound_end,
            )
        ).all()
        sales_lines: list[SaleLine] = []
        for line, item in sale_rows:
            section = _section_for_item(item)
            if section is None:
                continue
            acc = accumulators[section]
            acc.revenue += money(line.final_total)
            acc.cost += self._line_fifo_cost(line.id)
            acc.line_count += 1
            sales_lines.append(line)
        return accumulators, sales_lines

    def _apply_returns(self, accumulators: dict[str, _SectionAccumulator], *, branch_id, date_from: date, date_to: date) -> None:
        bound_start, bound_end = local_date_range_bounds(date_from, date_to)
        returns = self.session.scalars(
            select(Return).where(
                Return.branch_id == branch_id,
                Return.status == "COMPLETED",
                Return.return_datetime >= bound_start,
                Return.return_datetime < bound_end,
            )
        ).all()
        if not returns:
            return
        return_ids = [ret.id for ret in returns]
        rows = self.session.execute(
            select(ReturnLine, SaleLine, Item)
            .join(SaleLine, SaleLine.id == ReturnLine.original_sale_line_id)
            .join(Item, Item.id == SaleLine.item_id)
            .where(ReturnLine.return_id.in_(return_ids))
            .order_by(ReturnLine.created_at.asc(), ReturnLine.id.asc())
        ).all()
        by_return: dict[uuid.UUID, list[tuple[ReturnLine, SaleLine, Item]]] = {}
        for ret_line, sale_line, item in rows:
            by_return.setdefault(ret_line.return_id, []).append((ret_line, sale_line, item))

        for ret in returns:
            lines = by_return.get(ret.id, [])
            if not lines:
                continue
            refund_weights: dict[str, Decimal] = {}
            for ret_line, sale_line, item in lines:
                section = _section_for_item(item)
                if section is None:
                    continue
                acc = accumulators[section]
                refund = money(ret_line.refund_amount)
                acc.revenue -= refund
                refund_weights[section] = refund_weights.get(section, ZERO) + refund

                line_qty = Decimal(sale_line.quantity or 0)
                if line_qty > ZERO:
                    returned_cost = money(
                        self._line_fifo_cost(sale_line.id)
                        * Decimal(ret_line.quantity or 0)
                        / line_qty
                    )
                    acc.cost -= returned_cost

            charge = money(ret.return_charge)
            if charge <= ZERO:
                continue
            total_weight = sum(refund_weights.values(), ZERO)
            if total_weight > ZERO:
                sections = sorted(refund_weights)
                allocated = ZERO
                for index, section in enumerate(sections):
                    if index == len(sections) - 1:
                        share = charge - allocated
                    else:
                        share = money(charge * refund_weights[section] / total_weight)
                        allocated += share
                    accumulators[section].revenue += share

    def _repairs(self, *, branch_id, date_from: date, date_to: date) -> _RepairAccumulator:
        acc = _RepairAccumulator()
        delivered = self.session.scalars(
            select(Repair).where(Repair.branch_id == branch_id, Repair.status == "DELIVERED")
        ).all()
        repairs = []
        for repair in delivered:
            effective = repair.hand_over_date or local_date(repair.date_in)
            if date_from <= effective <= date_to:
                repairs.append(repair)
        if not repairs:
            return acc
        repair_ids = [repair.id for repair in repairs]
        acc.repair_count = len(repairs)
        for repair in repairs:
            revenue = repair.final_amount if repair.final_amount is not None else repair.total_amount
            acc.revenue += money(revenue)

        parts = self.session.scalars(
            select(RepairPart).where(RepairPart.repair_id.in_(repair_ids))
        ).all()
        for part in parts:
            if (part.status or "USED").strip().upper() == "USED":
                acc.parts_cost += money(part.fifo_cost)

        consumables = self.session.scalars(
            select(RepairConsumable).where(RepairConsumable.repair_id.in_(repair_ids))
        ).all()
        for consumable in consumables:
            acc.consumables_cost += money(consumable.fifo_cost)
            acc.attach_count += 1
        return acc

    def _damage_loss(self, *, branch_id, date_from: date, date_to: date) -> tuple[Decimal, int]:
        rows = self.session.execute(
            select(
                LedgerEntry.source_type,
                LedgerEntry.source_id,
                LedgerEntry.movement_kind,
                LedgerEntry.direction,
                LedgerEntry.amount,
            ).where(
                LedgerEntry.branch_id == branch_id,
                LedgerEntry.entry_date.between(date_from, date_to),
                or_(
                    and_(
                        LedgerEntry.source_type.in_(("DAMAGE_LOSS", "RETURN")),
                        LedgerEntry.movement_kind == "LOSS",
                    ),
                    and_(
                        LedgerEntry.source_type == "DAMAGE_RESTOCK",
                        LedgerEntry.movement_kind == "EXPENSE_REVERSAL",
                    ),
                ),
            )
        ).all()
        signed = ZERO
        loss_sources: set[tuple[str, str]] = set()
        for source_type, source_id, movement_kind, direction, amount in rows:
            value = money(amount)
            signed += value if direction == "IN" else -value
            if movement_kind == "LOSS":
                loss_sources.add((source_type, str(source_id)))
        return money(-signed), len(loss_sources)

    def build(self, *, branch_id, date_from: date, date_to: date) -> ProfitSeparationOut:
        sections, _ = self._sales_sections(
            branch_id=branch_id, date_from=date_from, date_to=date_to
        )
        self._apply_returns(
            sections, branch_id=branch_id, date_from=date_from, date_to=date_to
        )
        repair_acc = self._repairs(
            branch_id=branch_id, date_from=date_from, date_to=date_to
        )
        damage_cost, damage_count = self._damage_loss(
            branch_id=branch_id, date_from=date_from, date_to=date_to
        )

        accessories_revenue = money(sections["accessories"].revenue)
        accessories_cost = money(sections["accessories"].cost)
        accessories_profit = money(accessories_revenue - accessories_cost)
        phones_revenue = money(sections["phones"].revenue)
        phones_cost = money(sections["phones"].cost)
        phones_profit = money(phones_revenue - phones_cost)

        repair_revenue = money(repair_acc.revenue)
        repair_parts = money(repair_acc.parts_cost)
        repair_consumables = money(repair_acc.consumables_cost)
        repair_profit = money(repair_revenue - repair_parts - repair_consumables)

        damage_cost = money(damage_cost)

        total_revenue = money(accessories_revenue + phones_revenue + repair_revenue)
        total_cost = money(
            accessories_cost + phones_cost + repair_parts + repair_consumables + damage_cost
        )
        total_profit = money(
            accessories_profit + phones_profit + repair_profit - damage_cost
        )

        return ProfitSeparationOut(
            date_from=date_from,
            date_to=date_to,
            accessories=ProfitSectionOut(
                revenue=_fmt(accessories_revenue),
                cost=_fmt(accessories_cost),
                profit=_fmt(accessories_profit),
                line_count=sections["accessories"].line_count,
            ),
            phones=ProfitSectionOut(
                revenue=_fmt(phones_revenue),
                cost=_fmt(phones_cost),
                profit=_fmt(phones_profit),
                line_count=sections["phones"].line_count,
            ),
            repair=ProfitRepairOut(
                revenue=_fmt(repair_revenue),
                parts_cost=_fmt(repair_parts),
                consumables_cost=_fmt(repair_consumables),
                profit=_fmt(repair_profit),
                repair_count=repair_acc.repair_count,
            ),
            consumables=ProfitConsumablesOut(
                cost=_fmt(repair_consumables),
                attach_count=repair_acc.attach_count,
            ),
            damage_loss=ProfitDamageLossOut(
                cost=_fmt(damage_cost),
                record_count=damage_count,
            ),
            total=ProfitTotalOut(
                revenue=_fmt(total_revenue),
                cost=_fmt(total_cost),
                profit=_fmt(total_profit),
            ),
        )
