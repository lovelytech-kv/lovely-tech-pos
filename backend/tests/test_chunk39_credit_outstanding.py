"""Chunk 39 — credit outstanding must fall when a sale is returned.

The old balance was gross - payments - settlements, so a completed return left
the customer owing money they had already returned.  These real HTTP tests cover
the three audit cases:

1. full credit sale -> full return;
2. full credit sale -> partial return;
3. partial settlement -> partial return.

Every test also proves that the returned amount cannot be settled twice.
"""
import uuid
from decimal import Decimal as D

import pytest

from tests.test_e2e_requirements import (  # noqa: F401  (ctx fixture + helpers)
    _db_available,
    _ensure_day,
    _new_item,
    _purchase,
    ctx,
)

pytestmark = pytest.mark.skipif(not _db_available(), reason="PostgreSQL is not reachable")
API = "/api/v1"


def _customer(ctx):
    r = ctx["c"].post(
        f"{API}/customers",
        headers=ctx["A"],
        json={"name": f"Chunk39 {uuid.uuid4().hex[:8]}", "contact_no": "077" + str(uuid.uuid4().int)[:7]},
    )
    assert r.status_code == 200, r.text
    return r.json()["customer_id"]


def _credit_sale(ctx, item_id, price, qty, customer_id):
    r = ctx["c"].post(
        f"{API}/sales",
        headers=ctx["A"],
        json={
            "lines": [{"item_id": item_id, "quantity": str(qty), "unit_price": str(price)}],
            "payments": [],
            "credit_sale": True,
            "customer_id": customer_id,
            "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert r.status_code == 200, r.text
    sale_id = r.json()["sale_id"]
    detail = ctx["c"].get(f"{API}/sales/{sale_id}", headers=ctx["A"])
    assert detail.status_code == 200, detail.text
    return detail.json()


def _return(ctx, sale, qty):
    line_id = sale["lines"][0]["sale_line_id"]
    r = ctx["c"].post(
        f"{API}/returns",
        headers=ctx["C"],
        json={
            "original_sale_id": sale["sale_id"],
            "lines": [{"sale_line_id": line_id, "quantity": str(qty), "condition": "GOOD"}],
            "return_charge": "0",
            "reason": "chunk39 outstanding",
            "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert r.status_code == 200, r.text
    return r.json()


def _settle(ctx, customer_id, amount):
    return ctx["c"].post(
        f"{API}/settlements",
        headers=ctx["A"],
        json={
            "customer_id": customer_id,
            "amount": str(amount),
            "payment_method": "CASH",
            "idempotency_key": uuid.uuid4().hex,
        },
    )


def test_full_credit_sale_full_return_leaves_zero_outstanding(ctx):
    _ensure_day(ctx)
    item = _new_item(ctx)
    _purchase(ctx, item["item_id"], 5, 100)
    customer_id = _customer(ctx)
    sale = _credit_sale(ctx, item["item_id"], 1000, 1, customer_id)

    returned = _return(ctx, sale, 1)
    assert D(str(returned["refund_total"])) == D("1000")

    # The whole debt is gone: even one cent would exceed the outstanding.
    over = _settle(ctx, customer_id, "0.01")
    assert over.status_code == 400, over.text
    assert "exceeds customer outstanding" in over.text


def test_full_credit_sale_partial_return_reduces_outstanding(ctx):
    _ensure_day(ctx)
    item = _new_item(ctx)
    _purchase(ctx, item["item_id"], 5, 100)
    customer_id = _customer(ctx)
    sale = _credit_sale(ctx, item["item_id"], 500, 2, customer_id)

    returned = _return(ctx, sale, 1)
    assert D(str(returned["refund_total"])) == D("500")

    exact = _settle(ctx, customer_id, "500")
    assert exact.status_code == 200, exact.text
    assert D(str(exact.json()["remaining_outstanding"])) == D("0")

    over = _settle(ctx, customer_id, "0.01")
    assert over.status_code == 400, over.text


def test_partial_settlement_then_partial_return_reduces_outstanding(ctx):
    _ensure_day(ctx)
    item = _new_item(ctx)
    _purchase(ctx, item["item_id"], 5, 100)
    customer_id = _customer(ctx)
    sale = _credit_sale(ctx, item["item_id"], 500, 2, customer_id)

    first = _settle(ctx, customer_id, "300")
    assert first.status_code == 200, first.text
    assert D(str(first.json()["remaining_outstanding"])) == D("700")

    returned = _return(ctx, sale, 1)
    assert D(str(returned["refund_total"])) == D("500")

    # 1000 sale - 300 settlement - 500 return = 200.
    exact = _settle(ctx, customer_id, "200")
    assert exact.status_code == 200, exact.text
    assert D(str(exact.json()["remaining_outstanding"])) == D("0")

    over = _settle(ctx, customer_id, "0.01")
    assert over.status_code == 400, over.text
