"""Chunk 15b-1 (BUG 54) — GET /sales/{invoice_no} returns lines, subtotal, and discount_total."""
from __future__ import annotations

import uuid
from decimal import Decimal

import pytest

from tests.test_e2e_requirements import (  # noqa: F401
    _db_available,
    _ensure_day,
    ctx,
)

pytestmark = pytest.mark.skipif(not _db_available(), reason="PostgreSQL is not reachable")
API = "/api/v1"


def test_sale_detail_returns_subtotal_discount_total_and_lines(ctx):  # noqa: F811
    _ensure_day(ctx)
    item_res = ctx["c"].post(
        f"{API}/items",
        headers=ctx["A"],
        json={
            "description": f"CH15B1-{uuid.uuid4().hex[:8]} Discounted Item",
            "category_id": ctx["cat"],
            "item_type_id": ctx["ity"],
        },
    )
    assert item_res.status_code == 200, item_res.text
    item_id = item_res.json()["item_id"]

    sale_res = ctx["c"].post(
        f"{API}/sales",
        headers=ctx["A"],
        json={
            "lines": [
                {
                    "item_id": item_id,
                    "quantity": "2",
                    "unit_price": "500.00",
                    "discount": "100.00",
                }
            ],
            "payments": [{"method": "CASH", "amount": "900.00"}],
            "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert sale_res.status_code == 200, sale_res.text
    invoice_no = sale_res.json()["invoice_no"]

    detail_res = ctx["c"].get(f"{API}/sales/{invoice_no}", headers=ctx["A"])
    assert detail_res.status_code == 200, detail_res.text
    body = detail_res.json()

    assert Decimal(str(body["subtotal"])) == Decimal("1000.00")
    assert Decimal(str(body["discount_total"])) == Decimal("100.00")
    assert Decimal(str(body["grand_total"])) == Decimal("900.00")
    assert len(body["lines"]) == 1
    assert Decimal(str(body["lines"][0]["discount"])) == Decimal("100.00")
    assert Decimal(str(body["lines"][0]["final_total"])) == Decimal("900.00")
    assert "serial_number" in body["lines"][0]
