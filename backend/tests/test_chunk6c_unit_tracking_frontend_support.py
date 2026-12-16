"""Chunk 6c — minimal backend support for the unit-tracking frontend."""
from __future__ import annotations

import uuid
from datetime import date

import pytest

from tests.test_e2e_requirements import (  # noqa: F401
    _db_available,
    _ensure_day,
    ctx,
)

pytestmark = pytest.mark.skipif(not _db_available(), reason="PostgreSQL is not reachable")
API = "/api/v1"


def _tag() -> str:
    return uuid.uuid4().hex[:8].upper()


def _category(ctx, **extra) -> dict:  # noqa: F811
    body = {"name": f"CH6C Cat {_tag()}"}
    body.update(extra)
    r = ctx["c"].post(f"{API}/items/categories", headers=ctx["A"], json=body)
    assert r.status_code == 200, r.text
    return r.json()


def _item(ctx, category_id: str, **extra) -> dict:  # noqa: F811
    body = {"description": f"CH6C Item {_tag()}", "category_id": category_id}
    body.update(extra)
    r = ctx["c"].post(f"{API}/items", headers=ctx["A"], json=body)
    assert r.status_code == 200, r.text
    return r.json()


def _purchase(ctx, item_id: str, qty: int = 1, unit_cost: str | None = "10") -> dict:  # noqa: F811
    line: dict = {"item_id": item_id, "quantity": str(qty)}
    if unit_cost is not None:
        line["unit_cost"] = unit_cost
    r = ctx["c"].post(f"{API}/purchases", headers=ctx["A"], json={
        "purchase_date": date.today().isoformat(),
        "reference_no": f"CH6C-{_tag()}",
        "lines": [line],
        "idempotency_key": uuid.uuid4().hex,
    })
    assert r.status_code == 200, r.text
    return r.json()


def test_masters_item_count_and_admin_list_stock_movement_flag(ctx):  # noqa: F811
    cat = _category(ctx, code_prefix=("C" + _tag()[:5]), unit_prefix=("U" + _tag()[:5]))
    item = _item(ctx, cat["id"], tracking_method="QUANTITY_FIFO")

    masters = ctx["c"].get(f"{API}/items/masters", headers=ctx["A"]).json()
    row = next(c for c in masters["categories"] if c["id"] == cat["id"])
    assert row["item_count"] == 1
    assert row["code_prefix"].startswith("C")
    assert row["unit_prefix"].startswith("U")

    before = ctx["c"].get(f"{API}/items/admin-list", headers=ctx["A"], params={"q": item["item_code"]}).json()[0]
    assert before["has_stock_movements"] is False
    _purchase(ctx, item["item_id"], qty=1)
    after = ctx["c"].get(f"{API}/items/admin-list", headers=ctx["A"], params={"q": item["item_code"]}).json()[0]
    assert after["has_stock_movements"] is True
    detail = ctx["c"].get(f"{API}/items/{item['item_id']}", headers=ctx["A"]).json()
    assert detail["has_stock_movements"] is True


def test_sale_accepts_admin_override_and_reason_for_non_fifo_unit(ctx):  # noqa: F811
    _ensure_day(ctx)
    prefix = "P" + _tag()[:5]
    cat = _category(ctx, unit_prefix=prefix)
    item = _item(ctx, cat["id"], tracking_method="INDIVIDUAL_UNIT")
    _purchase(ctx, item["item_id"], qty=1, unit_cost="100")
    _purchase(ctx, item["item_id"], qty=1, unit_cost="200")
    units_resp = ctx["c"].get(f"{API}/inventory/items/{item['item_id']}/available-units", headers=ctx["A"])
    assert units_resp.status_code == 200, units_resp.text
    units = units_resp.json()
    newer = next(unit for unit in units if not unit["is_fifo_next"])

    search = ctx["c"].get(
        f"{API}/inventory/serialized/search",
        headers=ctx["A"],
        params={"q": newer["serial_number"], "status": "IN_STOCK"},
    ).json()
    assert search[0]["tracking_method"] == "INDIVIDUAL_UNIT"

    sale_body = {
        "lines": [{
            "item_id": item["item_id"],
            "quantity": "1",
            "unit_price": "500",
            "serialized_unit_id": newer["unit_id"],
            "admin_override": True,
            "override_reason": "Customer requested newer batch",
        }],
        "payments": [{"method": "CASH", "amount": "500"}],
        "idempotency_key": uuid.uuid4().hex,
    }
    sale = ctx["c"].post(f"{API}/sales", headers=ctx["A"], json=sale_body)
    assert sale.status_code == 200, sale.text

    no_reason = {
        "lines": [{
            "item_id": item["item_id"],
            "quantity": "1",
            "unit_price": "500",
            "serialized_unit_id": units[0]["unit_id"],
            "admin_override": True,
        }],
        "payments": [{"method": "CASH", "amount": "500"}],
        "idempotency_key": uuid.uuid4().hex,
    }
    rejected = ctx["c"].post(f"{API}/sales", headers=ctx["A"], json=no_reason)
    assert rejected.status_code == 400
    assert "Override reason" in rejected.text


def test_repair_detail_shows_unit_code_and_remove_returns_serialized_unit_id(ctx):  # noqa: F811
    prefix = "R" + _tag()[:5]
    cat = _category(ctx, unit_prefix=prefix)
    item = _item(ctx, cat["id"], item_kind="REPAIR", tracking_method="INDIVIDUAL_UNIT")
    _purchase(ctx, item["item_id"], qty=1, unit_cost="100")
    units = ctx["c"].get(f"{API}/inventory/items/{item['item_id']}/available-units", headers=ctx["A"]).json()
    unit = units[0]

    repair = ctx["c"].post(f"{API}/repairs", headers=ctx["A"], json={
        "device_brand": "Chunk6c", "model": "Test",
        "customer_name": "Chunk6c Customer", "reported_fault": "Screen",
        "idempotency_key": uuid.uuid4().hex,
    })
    assert repair.status_code == 200, repair.text
    repair_id = repair.json()["repair_id"]
    part = ctx["c"].post(f"{API}/repairs/{repair_id}/part", headers=ctx["A"], json={
        "item_id": item["item_id"], "quantity": "1", "charge_amount": "100",
        "serialized_unit_id": unit["unit_id"],
    })
    assert part.status_code == 200, part.text
    assert part.json()["serialized_unit_id"] == unit["unit_id"]

    detail = ctx["c"].get(f"{API}/repairs/{repair_id}", headers=ctx["A"]).json()
    part_row = detail["parts"][0]
    assert part_row["serialized_unit_id"] == unit["unit_id"]
    assert part_row["serial_number"] == unit["serial_number"]
    assert part_row["item_code"] == item["item_code"]
    assert part_row["description"] == item["description"]

    removed = ctx["c"].post(
        f"{API}/repairs/{repair_id}/part/{part_row['id']}/remove",
        headers=ctx["A"],
        json={"condition": "GOOD", "reason": "Returned to stock"},
    )
    assert removed.status_code == 200, removed.text
    assert removed.json()["serialized_unit_id"] == unit["unit_id"]
