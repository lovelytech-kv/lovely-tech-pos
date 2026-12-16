"""Chunk 5 — phone IMEI end-to-end verification (Part A).

Regression coverage for the phone workflow that already existed before Chunk 5:

* every purchased IMEI is a serialized_unit linked to its purchase batch/lot;
* selling a specific IMEI marks only that unit SOLD and consumes its lot;
* profit uses that unit's actual purchase cost (not a FIFO average);
* repeated purchases of the same model add units without recreating the item;
* sale-time warranty rows stay linked to the serialized unit;
* /inventory/serialized/search and /inventory/summary stay consistent.

The purchase-batch assertions are the reason Chunk 5 also links each unit to
its exact purchase line: before that fix mixed-cost batches made per-IMEI
profit wrong.
"""
import uuid
from datetime import date
from decimal import Decimal as D

import pytest
from sqlalchemy import create_engine, text

from app.core.config import settings
from tests.test_e2e_requirements import _db_available, _ensure_day, ctx  # noqa: F401

pytestmark = pytest.mark.skipif(not _db_available(), reason="PostgreSQL is not reachable")


def _imei() -> str:
    return "35" + str(uuid.uuid4().int)[:13]


def _new_phone(ctx):
    c = ctx["c"]
    tag = uuid.uuid4().hex[:8]
    item_type = c.post("/api/v1/items/item-types", headers=ctx["A"], json={
        "code": f"PH{tag}", "name": f"Phone-{tag}", "is_serialized": True,
        "category_id": ctx["cat"],
    })
    assert item_type.status_code == 200, item_type.text
    item = c.post("/api/v1/items", headers=ctx["A"], json={
        "description": f"Chunk5 Phone {tag}", "category_id": ctx["cat"],
        "item_type_id": item_type.json()["id"], "tracking_method": "IMEI",
        "brand": "Samsung", "model": "A15",
    })
    assert item.status_code == 200, item.text
    return item.json()


def _buy_batches(ctx, item, batches):
    """batches: list of (unit_cost, [imei, ...]) entered by Admin with known cost."""
    lines = [
        {"item_id": item["item_id"], "quantity": str(len(serials)),
         "unit_cost": str(cost), "serial_numbers": serials}
        for cost, serials in batches
    ]
    r = ctx["c"].post("/api/v1/purchases", headers=ctx["A"], json={
        "purchase_date": date.today().isoformat(),
        "reference_no": f"C5-{uuid.uuid4().hex[:6]}",
        "lines": lines, "idempotency_key": uuid.uuid4().hex,
    })
    assert r.status_code == 200, r.text
    return r.json()


def _units(ctx, item, status=None):
    url = f"/api/v1/inventory/serialized/search?item_id={item['item_id']}"
    if status:
        url += f"&status={status}"
    r = ctx["c"].get(url, headers=ctx["A"])
    assert r.status_code == 200, r.text
    return r.json()


def _unit(ctx, item, serial):
    rows = [u for u in _units(ctx, item) if u["serial_number"] == serial]
    assert rows, f"unit {serial} not found"
    return rows[0]


def _sell(ctx, item, unit, price, **extra):
    _ensure_day(ctx)
    payload = {
        "lines": [{
            "item_id": item["item_id"], "quantity": "1", "unit_price": str(price),
            "serialized_unit_id": unit["serialized_unit_id"], **extra,
        }],
        "payments": [{"method": "CASH", "amount": str(price)}],
        "idempotency_key": uuid.uuid4().hex,
    }
    return ctx["c"].post("/api/v1/sales", headers=ctx["A"], json=payload)


def _complete_line_cost(ctx, pending_row, unit_cost):
    r = ctx["c"].post("/api/v1/purchases/complete-cost", headers=ctx["A"], json={
        "purchase_id": pending_row["purchase_id"],
        "purchase_line_id": pending_row["purchase_line_id"],
        "unit_cost": str(unit_cost),
        "version": pending_row["version"],
        "purchase_version": pending_row["purchase_version"],
    })
    assert r.status_code == 200, r.text
    return r.json()


def _db_rows(sql: str, **params):
    engine = create_engine(settings.database_url)
    with engine.connect() as conn:
        return conn.execute(text(sql), params).all()


def _unit_costs(item_id: str) -> dict[str, D | None]:
    rows = _db_rows(
        """
        SELECT su.serial_number, pl.unit_cost
          FROM serialized_units su
          LEFT JOIN purchase_lots pl ON pl.id = su.purchase_lot_id
         WHERE su.item_id = :item_id
        """,
        item_id=item_id,
    )
    return {row[0]: (D(str(row[1])) if row[1] is not None else None) for row in rows}


def _summary_stock(ctx, item) -> D:
    rows = ctx["c"].get("/api/v1/inventory/summary", headers=ctx["A"]).json()
    match = next(row for row in rows if row["item_id"] == item["item_id"])
    return D(str(match["stock"]))


def test_purchase_links_every_imei_to_its_batch_and_stock(ctx):  # noqa: F811
    item = _new_phone(ctx)
    cheap_a, cheap_b = _imei(), _imei()
    mid_a, mid_b = _imei(), _imei()
    high = _imei()
    _buy_batches(ctx, item, [
        (5000, [cheap_a, cheap_b]),
        (5200, [mid_a, mid_b]),
        (5500, [high]),
    ])

    units = _units(ctx, item, status="IN_STOCK")
    assert {u["serial_number"] for u in units} == {cheap_a, cheap_b, mid_a, mid_b, high}
    assert _summary_stock(ctx, item) == D("5")

    costs = _unit_costs(item["item_id"])
    assert costs == {
        cheap_a: D("5000"), cheap_b: D("5000"),
        mid_a: D("5200"), mid_b: D("5200"),
        high: D("5500"),
    }
    # Each IMEI points at a real purchase lot; the three costs are three batches.
    lot_ids = [row[0] for row in _db_rows(
        "SELECT purchase_lot_id FROM serialized_units WHERE item_id = :item_id",
        item_id=item["item_id"],
    )]
    assert len(lot_ids) == 5 and all(lot_ids)
    assert len(set(lot_ids)) == 3


def test_selling_one_imei_marks_only_that_unit_and_consumes_its_lot(ctx):  # noqa: F811
    item = _new_phone(ctx)
    cheap = _imei()
    target = _imei()
    other = _imei()
    _buy_batches(ctx, item, [
        (5000, [cheap]),
        (5200, [target]),
        (5500, [other]),
    ])
    target_unit = _unit(ctx, item, target)

    sale = _sell(ctx, item, target_unit, 7000)
    assert sale.status_code == 200, sale.text
    sale_body = sale.json()

    assert _unit(ctx, item, target)["status"] == "SOLD"
    assert _unit(ctx, item, cheap)["status"] == "IN_STOCK"
    assert _unit(ctx, item, other)["status"] == "IN_STOCK"
    assert _summary_stock(ctx, item) == D("2")

    line = ctx["c"].get(f"/api/v1/sales/{sale_body['sale_id']}", headers=ctx["A"]).json()["lines"][0]
    assert line["serialized_unit_id"] == target_unit["serialized_unit_id"]

    allocations = _db_rows(
        """
        SELECT pl.unit_cost
          FROM fifo_allocations fa
          JOIN purchase_lots pl ON pl.id = fa.purchase_lot_id
          JOIN stock_movements sm ON sm.id = fa.stock_movement_id
          JOIN sale_lines sl ON sl.id = sm.source_id
         WHERE sm.source_type = 'SALE' AND sl.sale_id = :sale_id
        """,
        sale_id=sale_body["sale_id"],
    )
    assert [D(str(row[0])) for row in allocations] == [D("5200")]


def test_profit_uses_the_sold_imeis_actual_cost_not_fifo_order(ctx):  # noqa: F811
    item = _new_phone(ctx)
    cheap = _imei()
    target = _imei()
    _buy_batches(ctx, item, [
        (5000, [cheap]),   # oldest lot: plain FIFO would consume this one
        (5200, [target]),
    ])
    target_unit = _unit(ctx, item, target)

    sale = _sell(ctx, item, target_unit, 7000)
    assert sale.status_code == 200, sale.text
    body = sale.json()
    assert D(str(body["total_cost"])) == D("5200")

    cogs = _db_rows(
        """
        SELECT movement_kind, amount
          FROM ledger_entries
         WHERE source_type = 'SALE' AND source_id = :sale_id
        """,
        sale_id=body["sale_id"],
    )
    amounts = {kind: D(str(amount)) for kind, amount in cogs}
    assert amounts["COGS"] == D("5200")
    assert amounts["REVENUE"] == D("7000")


def test_second_purchase_adds_units_without_recreating_the_item(ctx):  # noqa: F811
    item = _new_phone(ctx)
    first = [_imei(), _imei()]
    second = [_imei(), _imei()]
    _buy_batches(ctx, item, [(5000, first)])
    _buy_batches(ctx, item, [(5600, second[:1]), (5700, second[1:])])

    statuses = {u["serial_number"]: u["status"] for u in _units(ctx, item)}
    assert statuses == {serial: "IN_STOCK" for serial in first + second}
    assert _summary_stock(ctx, item) == D("4")

    # Same item master (same item_code), only new IMEI units were added.
    found = ctx["c"].get(
        f"/api/v1/inventory/items/search?q={item['item_code']}", headers=ctx["A"]
    ).json()
    matches = [row for row in found if row["item_id"] == item["item_id"]]
    assert len(matches) == 1
    assert matches[0]["is_serialized"] is True


def test_sale_with_item_warranty_default_links_the_serialized_unit(ctx):  # noqa: F811
    item = _new_phone(ctx)
    serial = _imei()
    _buy_batches(ctx, item, [(5000, [serial])])
    default = ctx["c"].put(
        f"/api/v1/items/{item['item_id']}/warranty-default",
        headers=ctx["A"], json={"warranty_type": "MONTHS", "duration_value": 12},
    )
    assert default.status_code == 200, default.text

    unit = _unit(ctx, item, serial)
    sale = _sell(ctx, item, unit, 6500)
    assert sale.status_code == 200, sale.text

    rows = _db_rows(
        """
        SELECT pw.serialized_unit_id
          FROM product_warranties pw
          JOIN sale_lines sl ON sl.id = pw.sale_line_id
         WHERE sl.sale_id = :sale_id
        """,
        sale_id=sale.json()["sale_id"],
    )
    assert [str(row[0]) for row in rows] == [unit["serialized_unit_id"]]


def test_serialized_search_statuses_and_summary_follow_sales(ctx):  # noqa: F811
    item = _new_phone(ctx)
    sold_serial, kept_a, kept_b = _imei(), _imei(), _imei()
    _buy_batches(ctx, item, [(5000, [sold_serial, kept_a, kept_b])])

    sale = _sell(ctx, item, _unit(ctx, item, sold_serial), 6000)
    assert sale.status_code == 200, sale.text

    assert {u["serial_number"] for u in _units(ctx, item, status="SOLD")} == {sold_serial}
    assert {u["serial_number"] for u in _units(ctx, item, status="IN_STOCK")} == {kept_a, kept_b}
    assert _unit(ctx, item, sold_serial)["status"] == "SOLD"
    assert _summary_stock(ctx, item) == D("2")


def test_pending_cost_purchase_links_each_imei_to_its_own_line_cost(ctx):  # noqa: F811
    """Real workflow: cashier enters IMEIs without cost, Admin completes each line later."""
    item = _new_phone(ctx)
    first, second = _imei(), _imei()
    created = ctx["c"].post("/api/v1/purchases", headers=ctx["C"], json={
        "purchase_date": date.today().isoformat(),
        "reference_no": f"C5PC-{uuid.uuid4().hex[:6]}",
        "lines": [
            {"item_id": item["item_id"], "quantity": "1", "serial_numbers": [first]},
            {"item_id": item["item_id"], "quantity": "1", "serial_numbers": [second]},
        ],
        "idempotency_key": uuid.uuid4().hex,
    })
    assert created.status_code == 200, created.text
    purchase_id = created.json()["purchase_id"]

    pending = [
        row for row in ctx["c"].get("/api/v1/purchases/pending-costs", headers=ctx["A"]).json()
        if row["purchase_id"] == purchase_id
    ]
    assert len(pending) == 2
    _complete_line_cost(ctx, pending[0], 5100)
    remaining = [
        row for row in ctx["c"].get("/api/v1/purchases/pending-costs", headers=ctx["A"]).json()
        if row["purchase_id"] == purchase_id
    ]
    assert len(remaining) == 1
    _complete_line_cost(ctx, remaining[0], 5900)

    costs = _unit_costs(item["item_id"])
    assert costs == {first: D("5100"), second: D("5900")}

    sold = _sell(ctx, item, _unit(ctx, item, second), 7000)
    assert sold.status_code == 200, sold.text
    assert D(str(sold.json()["total_cost"])) == D("5900")

