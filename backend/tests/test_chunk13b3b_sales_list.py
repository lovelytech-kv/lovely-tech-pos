"""Chunk 13b-3b — sales list item descriptions + returned/void/payment metadata."""
from __future__ import annotations

import uuid
from datetime import date

import pytest
from sqlalchemy import event

from app.db.session import get_engine
from tests.test_e2e_requirements import (  # noqa: F401
    PASSWORD_ADMIN,
    _db_available,
    _ensure_day,
    ctx,
)

pytestmark = pytest.mark.skipif(not _db_available(), reason="PostgreSQL is not reachable")
API = "/api/v1"
DATE_RANGE = {"date_from": "2020-01-01", "date_to": "2030-12-31"}


def _item(ctx, description: str):  # noqa: F811
    r = ctx["c"].post(
        f"{API}/items",
        headers=ctx["A"],
        json={
            "description": description,
            "category_id": ctx["cat"],
            "item_type_id": ctx["ity"],
        },
    )
    assert r.status_code == 200, r.text
    return r.json()


def _sale(ctx, lines: list[dict], payments: list[dict], *, headers=None):  # noqa: F811
    body = {
        "lines": lines,
        "payments": payments,
        "idempotency_key": uuid.uuid4().hex,
    }
    r = ctx["c"].post(f"{API}/sales", headers=headers or ctx["C"], json=body)
    assert r.status_code == 200, r.text
    return r.json()


def _line(item_id: str, price: str, qty: str = "1") -> dict:
    return {"item_id": item_id, "quantity": qty, "unit_price": price}


def _list_for_invoice(ctx, invoice_no: str) -> dict:  # noqa: F811
    r = ctx["c"].get(
        f"{API}/sales",
        params={**DATE_RANGE, "q": invoice_no, "limit": 50},
        headers=ctx["A"],
    )
    assert r.status_code == 200, r.text
    matches = [row for row in r.json()["items"] if row["invoice_no"] == invoice_no]
    assert len(matches) == 1, r.json()
    return matches[0]


def _list_params(ctx, term: str, limit: int = 50) -> dict:  # noqa: F811
    return {**DATE_RANGE, "q": term, "limit": limit}


def test_single_item_sale_exposes_new_list_fields(ctx):  # noqa: F811
    _ensure_day(ctx)
    tag = uuid.uuid4().hex[:8]
    description = f"CH13B3B-{tag} Single Item"
    item = _item(ctx, description)
    sale = _sale(
        ctx,
        [_line(item["item_id"], "500")],
        [{"method": "CASH", "amount": "500"}],
    )

    row = _list_for_invoice(ctx, sale["invoice_no"])

    assert row["items_summary"] == description
    assert row["item_count"] == 1
    assert row["return_status"] == "NONE"
    assert row["void_reason"] is None
    assert row["payment_methods"] == ["CASH"]
    # Existing fields remain for backward compatibility.
    for key in (
        "sale_id",
        "invoice_no",
        "sale_datetime",
        "customer_name",
        "customer_contact",
        "grand_total",
        "payment_summary",
        "cashier_name",
        "cashier_id",
        "status",
        "is_voided",
    ):
        assert key in row


def test_multi_item_summary_and_line_count(ctx):  # noqa: F811
    _ensure_day(ctx)
    tag = uuid.uuid4().hex[:8]
    descriptions = [f"CH13B3B-{tag} Item {index}" for index in range(1, 4)]
    items = [_item(ctx, description) for description in descriptions]
    sale = _sale(
        ctx,
        [_line(item["item_id"], "100") for item in items],
        [{"method": "CASH", "amount": "300"}],
    )

    row = _list_for_invoice(ctx, sale["invoice_no"])

    assert row["items_summary"] == f"{descriptions[0]} +2 more"
    assert row["item_count"] == 3  # number of distinct sale_lines

    # item_count counts lines, not summed quantity.
    single_item = _item(ctx, f"CH13B3B-{tag} Quantity Three")
    qty_sale = _sale(
        ctx,
        [_line(single_item["item_id"], "100", qty="3")],
        [{"method": "CASH", "amount": "300"}],
    )
    qty_row = _list_for_invoice(ctx, qty_sale["invoice_no"])
    assert qty_row["item_count"] == 1
    assert qty_row["items_summary"] == f"CH13B3B-{tag} Quantity Three"


def test_items_summary_truncates_long_description_to_60_chars(ctx):  # noqa: F811
    _ensure_day(ctx)
    tag = uuid.uuid4().hex[:8]
    long_description = f"CH13B3B-{tag}-" + ("LONGDESCRIPTION" * 5)
    assert len(long_description) > 60
    item = _item(ctx, long_description)
    sale = _sale(
        ctx,
        [_line(item["item_id"], "100")],
        [{"method": "CASH", "amount": "100"}],
    )

    row = _list_for_invoice(ctx, sale["invoice_no"])

    assert len(row["items_summary"]) == 60
    assert row["items_summary"].endswith("...")
    assert row["items_summary"] == long_description[:57] + "..."


def test_return_status_partial_then_full(ctx):  # noqa: F811
    _ensure_day(ctx)
    tag = uuid.uuid4().hex[:8]
    item = _item(ctx, f"CH13B3B-{tag} Returnable")
    sale = _sale(
        ctx,
        [_line(item["item_id"], "100", qty="2")],
        [{"method": "CASH", "amount": "200"}],
    )
    detail = ctx["c"].get(
        f"{API}/sales/{sale['sale_id']}", headers=ctx["A"]
    ).json()
    line_id = detail["lines"][0]["sale_line_id"]

    first = ctx["c"].post(
        f"{API}/returns",
        headers=ctx["A"],
        json={
            "original_sale_id": sale["sale_id"],
            "lines": [
                {"sale_line_id": line_id, "quantity": "1", "condition": "GOOD"}
            ],
            "return_charge": "0",
            "reason": "partial return",
            "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert first.status_code == 200, first.text
    assert _list_for_invoice(ctx, sale["invoice_no"])["return_status"] == "PARTIAL"

    second = ctx["c"].post(
        f"{API}/returns",
        headers=ctx["A"],
        json={
            "original_sale_id": sale["sale_id"],
            "lines": [
                {"sale_line_id": line_id, "quantity": "1", "condition": "GOOD"}
            ],
            "return_charge": "0",
            "reason": "remaining return",
            "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert second.status_code == 200, second.text
    row = _list_for_invoice(ctx, sale["invoice_no"])
    assert row["return_status"] == "FULL"
    assert row["void_reason"] is None


def test_voided_sale_exposes_void_reason_and_none_return_status(ctx):  # noqa: F811
    _ensure_day(ctx)
    tag = uuid.uuid4().hex[:8]
    description = f"CH13B3B-{tag} Voidable"
    item = _item(ctx, description)
    sale = _sale(
        ctx,
        [_line(item["item_id"], "100")],
        [{"method": "CASH", "amount": "100"}],
    )
    detail = ctx["c"].get(
        f"{API}/sales/{sale['sale_id']}", headers=ctx["A"]
    ).json()
    reason = "CH13B3B listed wrong item"
    voided = ctx["c"].post(
        f"{API}/sales/{sale['sale_id']}/void",
        params={
            "reason": reason,
            "version": detail["version"],
            "admin_password": PASSWORD_ADMIN,
        },
        headers=ctx["A"],
    )
    assert voided.status_code == 200, voided.text

    row = _list_for_invoice(ctx, sale["invoice_no"])
    assert row["status"] == "VOIDED"
    assert row["is_voided"] is True
    assert row["void_reason"] == reason
    assert row["return_status"] == "NONE"
    assert row["items_summary"] == description
    assert row["payment_methods"] == ["CASH"]


def test_multi_payment_sale_returns_unique_ordered_methods(ctx):  # noqa: F811
    _ensure_day(ctx)
    tag = uuid.uuid4().hex[:8]
    item = _item(ctx, f"CH13B3B-{tag} Split Payment")
    sale = _sale(
        ctx,
        [_line(item["item_id"], "1000")],
        [
            {"method": "CARD", "amount": "600"},
            {"method": "CASH", "amount": "400"},
        ],
    )

    row = _list_for_invoice(ctx, sale["invoice_no"])
    assert row["payment_methods"] == ["CASH", "CARD"]
    assert row["payment_summary"] == "Cash + Card"


def test_sales_list_query_count_does_not_grow_per_sale(ctx):  # noqa: F811
    _ensure_day(ctx)
    tag = uuid.uuid4().hex[:8]
    one_item = _item(ctx, f"CH13B3B-{tag}-one")
    one_sale = _sale(
        ctx,
        [_line(one_item["item_id"], "100")],
        [{"method": "CASH", "amount": "100"}],
    )
    assert one_sale["invoice_no"]

    many_item = _item(ctx, f"CH13B3B-{tag}-many")
    for _ in range(5):
        _sale(
            ctx,
            [_line(many_item["item_id"], "100")],
            [{"method": "CASH", "amount": "100"}],
        )

    def query_count(term: str) -> tuple[int, dict]:
        statements: list[str] = []

        def before_cursor_execute(
            conn, cursor, statement, parameters, context, executemany
        ):
            statements.append(statement)

        engine = get_engine()
        event.listen(engine, "before_cursor_execute", before_cursor_execute)
        try:
            r = ctx["c"].get(
                f"{API}/sales",
                params=_list_params(ctx, term),
                headers=ctx["A"],
            )
            assert r.status_code == 200, r.text
            return len(statements), r.json()
        finally:
            event.remove(engine, "before_cursor_execute", before_cursor_execute)

    count_one, body_one = query_count(f"CH13B3B-{tag}-one")
    count_many, body_many = query_count(f"CH13B3B-{tag}-many")

    assert len(body_one["items"]) == 1
    assert len(body_many["items"]) == 5
    # Batch queries: the list for 5 sales runs the same number of statements as 1 sale.
    assert count_many == count_one
    assert count_many < 25
