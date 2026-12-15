"""Chunk 2 regression tests: repair lifecycle guards + FIFO/purchase correction ledger reconciliation."""
from __future__ import annotations

import uuid
from datetime import date, timedelta
from decimal import Decimal as D

import pytest
from sqlalchemy import func, select

from app.core.time import today_local
from app.db.session import get_session_factory
from app.models.inventory import PurchaseLot, StockMovement
from app.models.ledger import LedgerEntry
from app.models.sales import RepairPart, Return
from app.services.ledger import effective_source_amount
from app.services.ledger_reports import build_summary as build_ledger_summary
from app.services.purchase_correction import recalculate_dependent_costs
from tests.test_e2e_requirements import (
    PASSWORD_ADMIN,
    _db_available,
    _ensure_day,
    _new_item,
    _sale,
    ctx,  # noqa: F401
)

pytestmark = pytest.mark.skipif(not _db_available(), reason="PostgreSQL is not reachable")
API = "/api/v1"


def _session():
    return get_session_factory()()


def _purchase_admin(ctx, item_id, qty, cost, purchase_date: date | None = None):
    day = purchase_date or today_local()
    ref = f"CH2-{uuid.uuid4().hex[:8]}"
    r = ctx["c"].post(
        f"{API}/purchases",
        headers=ctx["A"],
        json={
            "purchase_date": day.isoformat(),
            "reference_no": ref,
            "idempotency_key": uuid.uuid4().hex,
            "lines": [{"item_id": item_id, "quantity": str(qty), "unit_cost": str(cost)}],
        },
    )
    assert r.status_code == 200, r.text
    purchase_id = r.json()["purchase_id"]
    detail = ctx["c"].get(f"{API}/purchases/{purchase_id}", headers=ctx["A"])
    assert detail.status_code == 200, detail.text
    line = detail.json()["lines"][0]
    return {"purchase_id": purchase_id, "line_id": line["purchase_line_id"], "version": line["version"]}


def _line_version(ctx, purchase_id, line_id):
    detail = ctx["c"].get(f"{API}/purchases/{purchase_id}", headers=ctx["A"]).json()
    line = next(x for x in detail["lines"] if x["purchase_line_id"] == line_id)
    return line["version"]


def _repair(ctx):
    r = ctx["c"].post(
        f"{API}/repairs",
        headers=ctx["A"],
        json={
            "device_brand": "Chunk2",
            "model": "Repair",
            "customer_name": "Repair Customer",
            "contact_no": "0771234567",
            "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert r.status_code == 200, r.text
    return r.json()["repair_id"]


def _repair_detail(ctx, rid):
    r = ctx["c"].get(f"{API}/repairs/{rid}", headers=ctx["A"])
    assert r.status_code == 200, r.text
    return r.json()


def _set_status(ctx, rid, target):
    detail = _repair_detail(ctx, rid)
    r = ctx["c"].post(
        f"{API}/repairs/{rid}/status",
        headers=ctx["A"],
        json={"status": target, "version": detail["version"]},
    )
    assert r.status_code == 200, r.text
    return r.json()


def _make_ready(ctx, rid):
    status = _repair_detail(ctx, rid)["status"]
    if status == "RECEIVED":
        _set_status(ctx, rid, "CHECKING")
        status = "CHECKING"
    if status == "CHECKING":
        _set_status(ctx, rid, "REPAIRING")
        status = "REPAIRING"
    if status in {"WAITING FOR CUSTOMER", "WAITING FOR PART"}:
        _set_status(ctx, rid, "REPAIRING")
        status = "REPAIRING"
    if status == "REPAIRING":
        _set_status(ctx, rid, "READY")


def _finalize(ctx, rid, amount="1000"):
    detail = _repair_detail(ctx, rid)
    r = ctx["c"].post(
        f"{API}/repairs/{rid}/finalize",
        headers=ctx["A"],
        json={"version": detail["version"], "final_amount": str(amount), "labour_amount": str(amount)},
    )
    assert r.status_code == 200, r.text
    return r.json()


def _deliver(ctx, rid):
    detail = _repair_detail(ctx, rid)
    r = ctx["c"].post(f"{API}/repairs/{rid}/deliver", headers=ctx["A"], params={"version": detail["version"]})
    assert r.status_code == 200, r.text
    return r.json()


def _add_part(ctx, rid, item_id, qty="1", charge="1000"):
    r = ctx["c"].post(
        f"{API}/repairs/{rid}/part",
        headers=ctx["A"],
        json={"item_id": item_id, "quantity": qty, "charge_amount": charge},
    )
    assert r.status_code == 200, r.text
    return r.json()


def _remove_part(ctx, rid, part_id, condition="GOOD", reason="wrong part"):
    return ctx["c"].post(
        f"{API}/repairs/{rid}/part/{part_id}/remove",
        headers=ctx["A"],
        json={"condition": condition, "reason": reason},
    )


def _stock(ctx, item_id):
    with _session() as db:
        value = db.scalar(
            select(func.coalesce(func.sum(StockMovement.quantity_delta), 0)).where(
                StockMovement.item_id == uuid.UUID(str(item_id))
            )
        )
        return D(str(value or 0))


def _lot(ctx, purchase_line_id):
    with _session() as db:
        return db.scalar(select(PurchaseLot).where(PurchaseLot.purchase_line_id == uuid.UUID(str(purchase_line_id))))


def _part(ctx, part_id):
    with _session() as db:
        return db.get(RepairPart, uuid.UUID(str(part_id)))


def _ledger_entries(ctx, source_type, source_id):
    with _session() as db:
        return db.scalars(
            select(LedgerEntry).where(
                LedgerEntry.source_type == source_type,
                LedgerEntry.source_id == uuid.UUID(str(source_id)),
            )
        ).all()


def _adjustment_entries_for_ref(ctx, ref):
    with _session() as db:
        return db.scalars(
            select(LedgerEntry).where(
                LedgerEntry.source_type == "LEDGER_ADJUSTMENT",
                LedgerEntry.source_ref == ref,
            )
        ).all()


def _effective(ctx, source_type, source_id, movement_kind, payment_method=None):
    with _session() as db:
        return effective_source_amount(
            db,
            source_type=source_type,
            source_id=uuid.UUID(str(source_id)),
            movement_kind=movement_kind,
            payment_method=payment_method,
        )


def _correct_cost(ctx, purchase_id, line_id, new_cost, reason="supplier invoice correction"):
    version = _line_version(ctx, purchase_id, line_id)
    return ctx["c"].post(
        f"{API}/purchases/correct-cost",
        headers=ctx["A"],
        params={"admin_password": PASSWORD_ADMIN},
        json={"purchase_line_id": line_id, "version": version, "unit_cost": str(new_cost), "reason": reason},
    )


def _correct_quantity(ctx, purchase_id, line_id, new_quantity, reason="stock count correction"):
    version = _line_version(ctx, purchase_id, line_id)
    return ctx["c"].post(
        f"{API}/purchases/correct-quantity",
        headers=ctx["A"],
        params={"admin_password": PASSWORD_ADMIN},
        json={"purchase_line_id": line_id, "version": version, "quantity": str(new_quantity), "reason": reason},
    )


def _correct_date(ctx, purchase_id, line_id, new_date, reason="invoice date correction"):
    version = _line_version(ctx, purchase_id, line_id)
    return ctx["c"].post(
        f"{API}/purchases/correct-date",
        headers=ctx["A"],
        params={"admin_password": PASSWORD_ADMIN},
        json={"purchase_line_id": line_id, "version": version, "line_date": new_date.isoformat(), "reason": reason},
    )


def _delivered_repair_with_part(ctx, item_id, qty="1", amount="1000"):
    rid = _repair(ctx)
    part = _add_part(ctx, rid, item_id, qty=qty)
    _finalize(ctx, rid, amount=amount)
    _make_ready(ctx, rid)
    _deliver(ctx, rid)
    return rid, part["part_id"]


# ---------------------------------------------------------------------------
# R-01: repair part lifecycle guards
# ---------------------------------------------------------------------------
def test_r01_delivered_repair_part_mutations_are_blocked_without_side_effects(ctx):
    item = _new_item(ctx)
    _purchase_admin(ctx, item["item_id"], 5, 100)
    rid, part_id = _delivered_repair_with_part(ctx, item["item_id"])

    stock_before = _stock(ctx, item["item_id"])
    movements_before = None
    ledger_before = _ledger_entries(ctx, "REPAIR", rid)
    with _session() as db:
        movements_before = db.scalar(select(func.count(StockMovement.id)).where(StockMovement.item_id == uuid.UUID(item["item_id"])))
        movements_before = int(movements_before or 0)

    add = ctx["c"].post(
        f"{API}/repairs/{rid}/part",
        headers=ctx["A"],
        json={"item_id": item["item_id"], "quantity": "1", "charge_amount": "1000"},
    )
    assert add.status_code in (400, 409), add.text
    assert "delivered" in add.text.lower() or "cannot" in add.text.lower()

    remove = _remove_part(ctx, rid, part_id)
    assert remove.status_code in (400, 409), remove.text

    assert _stock(ctx, item["item_id"]) == stock_before
    with _session() as db:
        movements_after = int(db.scalar(select(func.count(StockMovement.id)).where(StockMovement.item_id == uuid.UUID(item["item_id"]))) or 0)
    assert movements_after == movements_before
    assert len(_ledger_entries(ctx, "REPAIR", rid)) == len(ledger_before)


def test_r01_returned_to_customer_and_cancelled_repair_part_add_are_blocked(ctx):
    item = _new_item(ctx)
    _purchase_admin(ctx, item["item_id"], 5, 100)

    rid = _repair(ctx)
    _make_ready(ctx, rid)
    returned = ctx["c"].post(
        f"{API}/repairs/{rid}/status",
        headers=ctx["A"],
        json={"status": "RETURNED TO CUSTOMER", "version": _repair_detail(ctx, rid)["version"]},
    )
    assert returned.status_code == 200, returned.text
    assert ctx["c"].post(
        f"{API}/repairs/{rid}/part",
        headers=ctx["A"],
        json={"item_id": item["item_id"], "quantity": "1", "charge_amount": "1000"},
    ).status_code in (400, 409)

    cancelled = _repair(ctx)
    cancel = ctx["c"].post(
        f"{API}/repairs/{cancelled}/cancel",
        headers=ctx["A"],
        json={"reason": "customer left", "version": _repair_detail(ctx, cancelled)["version"]},
    )
    assert cancel.status_code == 200, cancel.text
    assert ctx["c"].post(
        f"{API}/repairs/{cancelled}/part",
        headers=ctx["A"],
        json={"item_id": item["item_id"], "quantity": "1", "charge_amount": "1000"},
    ).status_code in (400, 409)


def test_r01_active_repair_add_remove_restores_fifo_stock_and_delivery_cogs(ctx):
    item = _new_item(ctx)
    purchase = _purchase_admin(ctx, item["item_id"], 2, 100)
    rid = _repair(ctx)
    _set_status(ctx, rid, "CHECKING")
    _set_status(ctx, rid, "REPAIRING")
    part = _add_part(ctx, rid, item["item_id"], qty="1")
    assert _stock(ctx, item["item_id"]) == D("1")
    assert D(str(_lot(ctx, purchase["line_id"]).remaining_quantity)) == D("1")

    removed = _remove_part(ctx, rid, part["part_id"], condition="GOOD")
    assert removed.status_code == 200, removed.text
    assert removed.json()["status"] == "RETURNED"
    assert _stock(ctx, item["item_id"]) == D("2")
    assert D(str(_lot(ctx, purchase["line_id"]).remaining_quantity)) == D("2")
    # No repair COGS ledger row is created before delivery; the removed part
    # must not contribute cost when the remaining repair is delivered.
    assert _ledger_entries(ctx, "REPAIR", rid) == []
    _finalize(ctx, rid, amount="500")
    _make_ready(ctx, rid)
    _deliver(ctx, rid)
    assert _effective(ctx, "REPAIR", rid, "COGS") == D("0")


# ---------------------------------------------------------------------------
# R-02: cancelled repair payment/finalization guards
# ---------------------------------------------------------------------------
def test_r02_cancelled_repair_blocks_new_payment_and_finalize_but_allows_reversal(ctx):
    c = ctx["c"]
    rid = _repair(ctx)
    pay = c.post(
        f"{API}/repairs/{rid}/payment",
        headers=ctx["A"],
        json={"method": "CASH", "amount": "1500", "idempotency_key": uuid.uuid4().hex},
    )
    assert pay.status_code == 200, pay.text
    payment_id = pay.json()["payment_id"]
    cancel = c.post(
        f"{API}/repairs/{rid}/cancel",
        headers=ctx["A"],
        json={"reason": "customer left", "version": _repair_detail(ctx, rid)["version"]},
    )
    assert cancel.status_code == 200, cancel.text

    blocked_pay = c.post(
        f"{API}/repairs/{rid}/payment",
        headers=ctx["A"],
        json={"method": "CASH", "amount": "100", "idempotency_key": uuid.uuid4().hex},
    )
    assert blocked_pay.status_code in (400, 409), blocked_pay.text
    blocked_finalize = c.post(
        f"{API}/repairs/{rid}/finalize",
        headers=ctx["A"],
        json={"version": _repair_detail(ctx, rid)["version"], "final_amount": "1000", "labour_amount": "1000"},
    )
    assert blocked_finalize.status_code in (400, 409), blocked_finalize.text

    reversed_payment = c.post(
        f"{API}/repairs/{rid}/payments/{payment_id}/reverse",
        headers=ctx["A"],
        params={"reason": "refund advance", "admin_password": PASSWORD_ADMIN},
    )
    assert reversed_payment.status_code == 200, reversed_payment.text
    assert D(str(reversed_payment.json()["amount"])) == D("-1500")
    assert reversed_payment.json()["payment_type"] == "REVERSAL"
    detail = _repair_detail(ctx, rid)
    assert sorted(p["payment_type"] for p in detail["payments"]) == ["RECEIPT", "REVERSAL"]


def test_r02_delivered_repair_blocks_finalize_but_active_finalize_and_audit_work(ctx):
    c = ctx["c"]
    rid = _repair(ctx)
    _finalize(ctx, rid, amount="1200")
    _make_ready(ctx, rid)
    _deliver(ctx, rid)
    blocked = c.post(
        f"{API}/repairs/{rid}/finalize",
        headers=ctx["A"],
        json={"version": _repair_detail(ctx, rid)["version"], "final_amount": "1300", "labour_amount": "1300"},
    )
    assert blocked.status_code in (400, 409), blocked.text
    with _session() as db:
        audit_types = set(db.scalars(
            select(__import__("app.models.security", fromlist=["AuditLog"]).AuditLog.action_type).where(
                __import__("app.models.security", fromlist=["AuditLog"]).AuditLog.entity_id == uuid.UUID(rid)
            )
        ).all())
    assert {"REPAIR_FINALIZED", "REPAIR_DELIVERED"} <= audit_types


# ---------------------------------------------------------------------------
# F-01 / F-02: repair FIFO cost + delivered repair COGS adjustments
# ---------------------------------------------------------------------------
def test_f01_f02_cost_correction_updates_delivered_repair_part_cost_and_cogs_ledger(ctx):
    item = _new_item(ctx)
    purchase = _purchase_admin(ctx, item["item_id"], 3, 100)
    rid, part_id = _delivered_repair_with_part(ctx, item["item_id"])
    assert D(str(_part(ctx, part_id).fifo_cost)) == D("100")
    assert _effective(ctx, "REPAIR", rid, "COGS") == D("100")
    original_cogs = [row for row in _ledger_entries(ctx, "REPAIR", rid) if row.movement_kind == "COGS"]
    assert len(original_cogs) == 1 and D(str(original_cogs[0].amount)) == D("100")

    before_profit = None
    with _session() as db:
        before_profit = build_ledger_summary(db, branch_id=original_cogs[0].branch_id, date_from=today_local(), date_to=today_local()).profit.amount

    first = _correct_cost(ctx, purchase["purchase_id"], purchase["line_id"], 150)
    assert first.status_code == 200, first.text
    assert D(str(_part(ctx, part_id).fifo_cost)) == D("150")
    assert _effective(ctx, "REPAIR", rid, "COGS") == D("150")
    # Original ledger row stays intact; an append-only adjustment is added.
    assert [row for row in _ledger_entries(ctx, "REPAIR", rid) if row.movement_kind == "COGS"][0].amount == original_cogs[0].amount
    repair_adj = _adjustment_entries_for_ref(ctx, f"REPAIR:{rid}")
    assert [(r.movement_kind, D(str(r.amount))) for r in repair_adj] == [("COGS", D("50"))]
    with _session() as db:
        after_profit = build_ledger_summary(db, branch_id=original_cogs[0].branch_id, date_from=today_local(), date_to=today_local()).profit.amount
    assert before_profit - after_profit == D("50")

    # Repeating the same correction creates no duplicate ledger row.
    repeated = _correct_cost(ctx, purchase["purchase_id"], purchase["line_id"], 150)
    assert repeated.status_code == 400
    assert len(_adjustment_entries_for_ref(ctx, f"REPAIR:{rid}")) == len(repair_adj)

    second = _correct_cost(ctx, purchase["purchase_id"], purchase["line_id"], 200, reason="second supplier invoice")
    assert second.status_code == 200, second.text
    assert D(str(_part(ctx, part_id).fifo_cost)) == D("200")
    assert _effective(ctx, "REPAIR", rid, "COGS") == D("200")
    rows = _adjustment_entries_for_ref(ctx, f"REPAIR:{rid}")
    assert len(rows) == 2
    assert sum(D(str(r.amount)) for r in rows if r.movement_kind == "COGS") == D("100")

    with _session() as db:
        from app.models.security import AuditLog
        audit = db.scalar(
            select(AuditLog.id).where(
                AuditLog.action_type == "PURCHASE_COST_RECALCULATED",
                AuditLog.entity_id == uuid.UUID(purchase["line_id"]),
            )
        )
    assert audit is not None


def test_f01_f02_negative_stock_repair_reconciliation_updates_part_and_delivered_cogs(ctx):
    item = _new_item(ctx)
    rid = _repair(ctx)
    part = _add_part(ctx, rid, item["item_id"], qty="1")
    assert D(str(_part(ctx, part["part_id"]).fifo_cost)) == D("0")
    _finalize(ctx, rid, amount="1000")
    _make_ready(ctx, rid)
    _deliver(ctx, rid)
    assert _effective(ctx, "REPAIR", rid, "COGS") == D("0")
    assert _adjustment_entries_for_ref(ctx, f"REPAIR:{rid}") == []

    # A later purchase reconciles the earlier negative repair-part consumption.
    _purchase_admin(ctx, item["item_id"], 2, 120)
    assert D(str(_part(ctx, part["part_id"]).fifo_cost)) == D("120")
    assert _effective(ctx, "REPAIR", rid, "COGS") == D("120")
    adjustments = _adjustment_entries_for_ref(ctx, f"REPAIR:{rid}")
    assert [(r.movement_kind, D(str(r.amount))) for r in adjustments] == [("COGS", D("120"))]


def test_f02_non_delivered_repair_has_no_ledger_adjustment_and_delivers_corrected_cost(ctx):
    item = _new_item(ctx)
    purchase = _purchase_admin(ctx, item["item_id"], 2, 100)
    rid = _repair(ctx)
    part = _add_part(ctx, rid, item["item_id"], qty="1")
    corrected = _correct_cost(ctx, purchase["purchase_id"], purchase["line_id"], 130)
    assert corrected.status_code == 200, corrected.text
    assert D(str(_part(ctx, part["part_id"]).fifo_cost)) == D("130")
    assert _ledger_entries(ctx, "REPAIR", rid) == []
    assert _adjustment_entries_for_ref(ctx, f"REPAIR:{rid}") == []
    _finalize(ctx, rid, amount="1000")
    _make_ready(ctx, rid)
    _deliver(ctx, rid)
    assert _effective(ctx, "REPAIR", rid, "COGS") == D("130")


# ---------------------------------------------------------------------------
# F-03: purchase quantity corrections post append-only purchase ledger deltas
# ---------------------------------------------------------------------------
def test_f03_quantity_increase_and_decrease_adjust_purchase_ledger_and_below_consumed_rolls_back(ctx):
    item = _new_item(ctx)
    purchase = _purchase_admin(ctx, item["item_id"], 10, 100)
    pid, lid = purchase["purchase_id"], purchase["line_id"]
    assert _effective(ctx, "PURCHASE", pid, "CASH_OUT", "CASH") == D("1000")

    inc = _correct_quantity(ctx, pid, lid, 12)
    assert inc.status_code == 200, inc.text
    assert _effective(ctx, "PURCHASE", pid, "CASH_OUT", "CASH") == D("1200")
    rows = _adjustment_entries_for_ref(ctx, f"PURCHASE:{pid}")
    assert [(r.movement_kind, D(str(r.amount))) for r in rows] == [("CASH_OUT", D("200"))]
    assert D(str(_lot(ctx, lid).remaining_quantity)) == D("12")

    # Repeat with no change is refused and adds nothing.
    repeat = _correct_quantity(ctx, pid, lid, 12)
    assert repeat.status_code == 400
    assert len(_adjustment_entries_for_ref(ctx, f"PURCHASE:{pid}")) == 1

    dec = _correct_quantity(ctx, pid, lid, 8)
    assert dec.status_code == 200, dec.text
    assert _effective(ctx, "PURCHASE", pid, "CASH_OUT", "CASH") == D("800")
    rows = _adjustment_entries_for_ref(ctx, f"PURCHASE:{pid}")
    assert len(rows) == 2
    assert sum(D(str(r.amount)) for r in rows if r.movement_kind == "CASH_IN") == D("400")

    # Consume 2 units, then attempt to reduce below consumed: everything rolls back.
    sold = _sale(ctx, ctx["A"], item["item_id"], 300, qty=2)
    assert sold.status_code == 200, sold.text
    stock_before = _stock(ctx, item["item_id"])
    lot_before = D(str(_lot(ctx, lid).remaining_quantity))
    rows_before = len(_adjustment_entries_for_ref(ctx, f"PURCHASE:{pid}"))
    too_low = _correct_quantity(ctx, pid, lid, 1)
    assert too_low.status_code == 400
    assert _stock(ctx, item["item_id"]) == stock_before
    assert D(str(_lot(ctx, lid).remaining_quantity)) == lot_before
    assert len(_adjustment_entries_for_ref(ctx, f"PURCHASE:{pid}")) == rows_before
    assert _effective(ctx, "PURCHASE", pid, "CASH_OUT", "CASH") == D("800")
    with _session() as db:
        line_qty = db.scalar(
            select(__import__("app.models.inventory", fromlist=["PurchaseLine"]).PurchaseLine.quantity).where(
                __import__("app.models.inventory", fromlist=["PurchaseLine"]).PurchaseLine.id == uuid.UUID(lid)
            )
        )
    assert D(str(line_qty)) == D("8")


# ---------------------------------------------------------------------------
# F-04: purchase date replay refreshes repair costs and ledger
# ---------------------------------------------------------------------------
def test_f04_date_replay_refreshes_repair_part_cost_and_delivered_cogs(ctx):
    item = _new_item(ctx)
    today = today_local()
    lot_a = _purchase_admin(ctx, item["item_id"], 1, 100, today - timedelta(days=3))
    _purchase_admin(ctx, item["item_id"], 1, 300, today - timedelta(days=2))
    rid, part_id = _delivered_repair_with_part(ctx, item["item_id"])
    assert D(str(_part(ctx, part_id).fifo_cost)) == D("100")
    assert _effective(ctx, "REPAIR", rid, "COGS") == D("100")

    # Move the cheap lot after the other lot but still before today: replay
    # must reallocate the repair part to the older expensive lot.
    corrected = _correct_date(ctx, lot_a["purchase_id"], lot_a["line_id"], today - timedelta(days=1))
    assert corrected.status_code == 200, corrected.text
    assert D(str(_part(ctx, part_id).fifo_cost)) == D("300")
    assert _effective(ctx, "REPAIR", rid, "COGS") == D("300")
    adjustments = _adjustment_entries_for_ref(ctx, f"REPAIR:{rid}")
    assert [(r.movement_kind, D(str(r.amount))) for r in adjustments] == [("COGS", D("200"))]


def test_f04_date_replay_refreshes_sale_and_damaged_return_ledger(ctx):
    item = _new_item(ctx)
    today = today_local()
    lot_a = _purchase_admin(ctx, item["item_id"], 2, 100, today - timedelta(days=3))
    _purchase_admin(ctx, item["item_id"], 2, 300, today - timedelta(days=2))
    sale = _sale(ctx, ctx["A"], item["item_id"], 500, qty=1)
    assert sale.status_code == 200, sale.text
    sale_data = sale.json()
    sale_id = sale_data["sale_id"]
    line_id = ctx["c"].get(f"{API}/sales/{sale_id}", headers=ctx["A"]).json()["lines"][0]["sale_line_id"]
    # Damaged return (no positive RETURN stock movement, so date replay is allowed).
    ret = ctx["c"].post(
        f"{API}/returns",
        headers=ctx["A"],
        json={
            "original_sale_id": sale_id,
            "lines": [{"sale_line_id": line_id, "quantity": "1", "condition": "DAMAGED"}],
            "return_charge": "0",
            "reason": "damaged",
            "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert ret.status_code == 200, ret.text
    return_id = ret.json()["return_id"]
    assert _effective(ctx, "SALE", sale_id, "COGS") == D("100")
    assert _effective(ctx, "RETURN", return_id, "COGS_REVERSAL") == D("100")
    assert _effective(ctx, "RETURN", return_id, "LOSS") == D("100")

    corrected = _correct_date(ctx, lot_a["purchase_id"], lot_a["line_id"], today - timedelta(days=1))
    assert corrected.status_code == 200, corrected.text
    assert _effective(ctx, "SALE", sale_id, "COGS") == D("300")
    assert _effective(ctx, "RETURN", return_id, "COGS_REVERSAL") == D("300")
    assert _effective(ctx, "RETURN", return_id, "LOSS") == D("300")


# ---------------------------------------------------------------------------
# F-05: return ledger corrections after purchase cost changes
# ---------------------------------------------------------------------------
def test_f05_good_return_adjusts_cogs_reversal_only_and_keeps_charge_and_refund(ctx):
    item = _new_item(ctx)
    purchase = _purchase_admin(ctx, item["item_id"], 2, 100)
    sale = _sale(ctx, ctx["A"], item["item_id"], 500, qty=2)
    assert sale.status_code == 200, sale.text
    sale_id = sale.json()["sale_id"]
    line_id = ctx["c"].get(f"{API}/sales/{sale_id}", headers=ctx["A"]).json()["lines"][0]["sale_line_id"]
    ret = ctx["c"].post(
        f"{API}/returns",
        headers=ctx["A"],
        json={
            "original_sale_id": sale_id,
            "lines": [{"sale_line_id": line_id, "quantity": "1", "condition": "GOOD"}],
            "return_charge": "10",
            "reason": "good return",
            "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert ret.status_code == 200, ret.text
    return_id = ret.json()["return_id"]
    refund_total = D(str(ret.json()["refund_total"]))
    refund = ctx["c"].post(
        f"{API}/returns/{return_id}/refund-payment",
        headers=ctx["A"],
        json={"payment_method": "CASH", "amount": str(refund_total), "idempotency_key": uuid.uuid4().hex},
    )
    assert refund.status_code == 200, refund.text
    refund_id = refund.json()["payment_id"]
    assert _effective(ctx, "RETURN", return_id, "COGS_REVERSAL") == D("100")
    assert _effective(ctx, "RETURN", return_id, "RETURN_CHARGE_INCOME") == D("10")
    refund_rows_before = _ledger_entries(ctx, "RETURN_PAYMENT", refund_id)

    corrected = _correct_cost(ctx, purchase["purchase_id"], purchase["line_id"], 150)
    assert corrected.status_code == 200, corrected.text
    assert _effective(ctx, "SALE", sale_id, "COGS") == D("300")
    assert _effective(ctx, "RETURN", return_id, "COGS_REVERSAL") == D("150")
    assert _effective(ctx, "RETURN", return_id, "RETURN_CHARGE_INCOME") == D("10")
    assert _effective(ctx, "RETURN", return_id, "LOSS") == D("0")
    adjustments = _adjustment_entries_for_ref(ctx, f"RETURN:{return_id}")
    assert {(r.movement_kind, D(str(r.amount))) for r in adjustments} == {("COGS_REVERSAL", D("50"))}

    # Refund cash rows are independent and never re-adjusted.
    refund_rows_after = _ledger_entries(ctx, "RETURN_PAYMENT", refund_id)
    assert len(refund_rows_after) == len(refund_rows_before)
    assert sum(D(str(r.amount)) for r in refund_rows_after) == sum(D(str(r.amount)) for r in refund_rows_before)
    assert not [r for r in refund_rows_after if r.source_type == "LEDGER_ADJUSTMENT"]

    # Re-running recalculation for the same lot/cost is idempotent.
    rows_before = len(_adjustment_entries_for_ref(ctx, f"RETURN:{return_id}"))
    with _session() as db:
        lot = db.scalar(select(PurchaseLot).where(PurchaseLot.purchase_line_id == uuid.UUID(purchase["line_id"])))
        recalculate_dependent_costs(db, lot.id, D("150"))
        db.commit()
    assert len(_adjustment_entries_for_ref(ctx, f"RETURN:{return_id}")) == rows_before


def test_f05_damaged_return_adjusts_loss_and_cogs_reversal_not_charge_or_refund(ctx):
    item = _new_item(ctx)
    purchase = _purchase_admin(ctx, item["item_id"], 2, 100)
    sale = _sale(ctx, ctx["A"], item["item_id"], 500, qty=1)
    assert sale.status_code == 200, sale.text
    sale_id = sale.json()["sale_id"]
    line_id = ctx["c"].get(f"{API}/sales/{sale_id}", headers=ctx["A"]).json()["lines"][0]["sale_line_id"]
    ret = ctx["c"].post(
        f"{API}/returns",
        headers=ctx["A"],
        json={
            "original_sale_id": sale_id,
            "lines": [{"sale_line_id": line_id, "quantity": "1", "condition": "DAMAGED"}],
            "return_charge": "5",
            "reason": "damaged",
            "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert ret.status_code == 200, ret.text
    return_id = ret.json()["return_id"]
    refund_total = D(str(ret.json()["refund_total"]))
    refund = ctx["c"].post(
        f"{API}/returns/{return_id}/refund-payment",
        headers=ctx["A"],
        json={"payment_method": "CASH", "amount": str(refund_total), "idempotency_key": uuid.uuid4().hex},
    )
    assert refund.status_code == 200, refund.text
    refund_id = refund.json()["payment_id"]
    assert _effective(ctx, "RETURN", return_id, "COGS_REVERSAL") == D("100")
    assert _effective(ctx, "RETURN", return_id, "LOSS") == D("100")
    assert _effective(ctx, "RETURN", return_id, "RETURN_CHARGE_INCOME") == D("5")

    corrected = _correct_cost(ctx, purchase["purchase_id"], purchase["line_id"], 200)
    assert corrected.status_code == 200, corrected.text
    assert _effective(ctx, "RETURN", return_id, "COGS_REVERSAL") == D("200")
    assert _effective(ctx, "RETURN", return_id, "LOSS") == D("200")
    assert _effective(ctx, "RETURN", return_id, "RETURN_CHARGE_INCOME") == D("5")
    adj = _adjustment_entries_for_ref(ctx, f"RETURN:{return_id}")
    assert {(r.movement_kind, D(str(r.amount))) for r in adj} == {
        ("COGS_REVERSAL", D("100")),
        ("LOSS", D("100")),
    }
    assert not [r for r in adj if r.movement_kind == "RETURN_CHARGE_INCOME"]
    assert len(_ledger_entries(ctx, "RETURN_PAYMENT", refund_id)) == 2
    assert not any(r.source_type == "LEDGER_ADJUSTMENT" for r in _ledger_entries(ctx, "RETURN_PAYMENT", refund_id))
