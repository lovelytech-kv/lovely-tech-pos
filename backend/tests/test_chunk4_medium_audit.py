"""Chunk 4 regression tests: S-01, S-02, P-01.

All database-backed tests use the shared ctx fixture from
test_e2e_requirements, which is guarded to the configured test database
(lovely_tech_test15) by the root conftest.
"""
from __future__ import annotations

import uuid
from decimal import Decimal as D

import pytest
from sqlalchemy import func, select

from app.core.time import today_local
from app.db.session import get_session_factory
from app.models.ledger import LedgerEntry
from app.models.sales import Exchange, Payment, Return, ReturnPayment, Sale
from app.models.security import IdempotencyKey
from app.schemas.api import ExchangeProcessIn, PaymentIn
from app.services.sales import PaymentInput, SaleLineInput, SaleRequest, SaleService
from tests.test_e2e_requirements import (  # noqa: F401
    _db_available,
    _ensure_day,
    _new_item,
    _sale,
    ctx,
)

pytestmark = pytest.mark.skipif(not _db_available(), reason="PostgreSQL is not reachable")

API = "/api/v1"
CASH_KINDS = {"CASH_IN", "CASH_OUT", "NON_CASH_IN", "NON_CASH_OUT"}
DRAWER_KINDS = {"DRAWER_IN", "DRAWER_OUT", "RELOAD_IN"}


def _session():
    return get_session_factory()()


def _purchase_with_cost(ctx, item_id, qty=2, cost=100, purchase_date=None):
    day = purchase_date or today_local()
    ref = f"CH4-{uuid.uuid4().hex[:8]}"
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
    return r.json()["purchase_id"]


def _sale_detail(ctx, sale_id, headers=None):
    r = ctx["c"].get(f"{API}/sales/{sale_id}", headers=headers or ctx["C"])
    assert r.status_code == 200, r.text
    return r.json()


def _ledger_summary(ctx, day):
    r = ctx["c"].get(
        f"{API}/ledger/summary",
        params={"from": day.isoformat(), "to": day.isoformat()},
        headers=ctx["A"],
    )
    assert r.status_code == 200, r.text
    return r.json()


# ---------------------------------------------------------------------------
# S-01 — Sale idempotency hash includes cash_received
# ---------------------------------------------------------------------------
def _sale_request(**overrides):
    data = dict(
        branch_id=uuid.UUID("00000000-0000-0000-0000-000000000001"),
        cashier_id=uuid.UUID("00000000-0000-0000-0000-000000000002"),
        lines=(
            SaleLineInput(
                item_id=uuid.UUID("00000000-0000-0000-0000-000000000003"),
                quantity=D("1"),
                unit_price=D("100.00"),
                discount=D("0"),
            ),
        ),
        payments=(PaymentInput(method="CASH", amount=D("100.00")),),
        cash_received=D("100.00"),
    )
    data.update(overrides)
    return SaleRequest(**data)


def test_s01_canonical_hash_includes_cash_received():
    base = _sale_request(cash_received=D("100.00"))
    same = _sale_request(cash_received=D("100.00"))
    different = _sale_request(cash_received=D("150.00"))
    assert SaleService.canonical_request_hash(base) == SaleService.canonical_request_hash(same)
    assert SaleService.canonical_request_hash(base) != SaleService.canonical_request_hash(different)


def test_s01_sale_idempotency_replay_and_conflicts(ctx):  # noqa: F811
    c = ctx["c"]
    item = _new_item(ctx)
    key = uuid.uuid4().hex
    body = {
        "lines": [{"item_id": item["item_id"], "quantity": "1", "unit_price": "100"}],
        "payments": [{"method": "CASH", "amount": "100"}],
        "cash_received": "100",
        "idempotency_key": key,
    }
    first = c.post(f"{API}/sales", headers=ctx["C"], json=body)
    assert first.status_code == 200, first.text

    replay = c.post(f"{API}/sales", headers=ctx["C"], json=body)
    assert replay.status_code == 200, replay.text
    assert replay.json()["sale_id"] == first.json()["sale_id"]
    assert replay.json()["replayed"] is True

    different_cash = c.post(
        f"{API}/sales",
        headers=ctx["C"],
        json={**body, "cash_received": "150"},
    )
    assert different_cash.status_code == 409, different_cash.text

    different_payments = c.post(
        f"{API}/sales",
        headers=ctx["C"],
        json={
            **body,
            "payments": [{"method": "CARD", "amount": "100"}],
            "cash_received": None,
        },
    )
    assert different_payments.status_code == 409, different_payments.text


# ---------------------------------------------------------------------------
# S-02 — Exchange replacement sale split payments
# ---------------------------------------------------------------------------
def test_s02_exchange_schema_accepts_payments_and_keeps_single_method_fallback():
    base = {
        "original_sale_id": str(uuid.uuid4()),
        "return_lines": [
            {
                "sale_line_id": str(uuid.uuid4()),
                "quantity": "1",
                "condition": "GOOD",
            }
        ],
        "new_lines": [
            {
                "item_id": str(uuid.uuid4()),
                "quantity": "1",
                "unit_price": "1000",
                "discount": "0",
            }
        ],
    }
    split = ExchangeProcessIn(
        **base,
        payments=[
            PaymentIn(method="CASH", amount=D("400")),
            PaymentIn(method="CARD", amount=D("600")),
        ],
    )
    assert [p.method for p in split.payments] == ["CASH", "CARD"]
    fallback = ExchangeProcessIn(**base)
    assert fallback.payments is None
    assert fallback.payment_method == "CASH"


def _exchange_fixture(ctx, *, original_qty="2", original_price="500"):
    c = ctx["c"]
    _ensure_day(ctx)
    item = _new_item(ctx)
    _purchase_with_cost(ctx, item["item_id"], qty=10, cost=100)
    original = _sale(
        ctx,
        ctx["A"],
        item["item_id"],
        original_price,
        qty=original_qty,
    )
    assert original.status_code == 200, original.text
    original_sale_id = original.json()["sale_id"]
    line_id = _sale_detail(ctx, original_sale_id, ctx["A"])["lines"][0]["sale_line_id"]
    return item, original_sale_id, line_id


def _post_exchange(ctx, *, original_sale_id, line_id, item_id, new_price, **extra):
    reason = f"chunk4 exchange {uuid.uuid4().hex}"
    body = {
        "original_sale_id": original_sale_id,
        "return_lines": [
            {
                "sale_line_id": line_id,
                "quantity": "1",
                "condition": "GOOD",
            }
        ],
        "new_lines": [
            {
                "item_id": item_id,
                "quantity": "1",
                "unit_price": new_price,
                "discount": "0",
            }
        ],
        "reason": reason,
        "idempotency_key": uuid.uuid4().hex,
        **extra,
    }
    response = ctx["c"].post(f"{API}/exchanges/process", headers=ctx["A"], json=body)
    return response, reason, body["idempotency_key"]


def _signed_ledger_total(entries, kinds):
    total = D("0")
    for entry in entries:
        if entry.movement_kind not in kinds:
            continue
        amount = D(str(entry.amount))
        total += amount if entry.direction == "IN" else -amount
    return total


def test_s02_exchange_single_payment_method_backward_compatible(ctx):  # noqa: F811
    c = ctx["c"]
    item, original_sale_id, line_id = _exchange_fixture(
        ctx, original_qty="1", original_price="1000"
    )
    response, _, _ = _post_exchange(
        ctx,
        original_sale_id=original_sale_id,
        line_id=line_id,
        item_id=item["item_id"],
        new_price="1500",
        payment_method="CASH",
    )
    assert response.status_code == 200, response.text
    result = response.json()
    assert D(str(result["difference_amount"])) == D("500")

    replacement_id = uuid.UUID(result["sale_id"])
    return_id = uuid.UUID(result["return_id"])
    with _session() as db:
        sale_payments = db.scalars(
            select(Payment).where(Payment.sale_id == replacement_id)
        ).all()
        assert [(p.payment_method, D(str(p.amount))) for p in sale_payments] == [
            ("CASH", D("1500"))
        ]
        refunds = db.scalars(
            select(ReturnPayment).where(ReturnPayment.return_id == return_id)
        ).all()
        assert [(p.payment_method, D(str(p.amount))) for p in refunds] == [
            ("CASH", D("1000"))
        ]
        sale_entries = db.scalars(
            select(LedgerEntry).where(
                LedgerEntry.source_type == "SALE",
                LedgerEntry.source_id == replacement_id,
            )
        ).all()
        refund_ids = {p.id for p in refunds}
        refund_entries = [
            e for e in db.scalars(select(LedgerEntry).where(LedgerEntry.source_type == "RETURN_PAYMENT")).all()
            if e.source_id in refund_ids
        ]
        assert _signed_ledger_total(sale_entries + refund_entries, CASH_KINDS) == D("500")
        assert _signed_ledger_total(sale_entries + refund_entries, DRAWER_KINDS) == D("500")


def test_s02_exchange_split_payment_creates_both_rows_and_nets_to_difference(ctx):  # noqa: F811
    c = ctx["c"]
    item, original_sale_id, line_id = _exchange_fixture(
        ctx, original_qty="1", original_price="1000"
    )
    response, _, _ = _post_exchange(
        ctx,
        original_sale_id=original_sale_id,
        line_id=line_id,
        item_id=item["item_id"],
        new_price="1500",
        payment_method="CASH",
        payments=[
            {"method": "CASH", "amount": "500"},
            {"method": "CARD", "amount": "1000"},
        ],
    )
    assert response.status_code == 200, response.text
    result = response.json()
    assert D(str(result["difference_amount"])) == D("500")
    assert D(str(result["new_sale_total"])) == D("1500")
    assert D(str(result["return_value"])) == D("1000")

    replacement_id = uuid.UUID(result["sale_id"])
    return_id = uuid.UUID(result["return_id"])
    with _session() as db:
        sale_payments = db.scalars(
            select(Payment).where(Payment.sale_id == replacement_id)
        ).all()
        rows = sorted(
            (p.payment_method, D(str(p.amount))) for p in sale_payments
        )
        assert rows == [("CARD", D("1000")), ("CASH", D("500"))]
        assert sum((amount for _, amount in rows), D("0")) == D("1500")

        refunds = db.scalars(
            select(ReturnPayment).where(ReturnPayment.return_id == return_id)
        ).all()
        assert [(p.payment_method, D(str(p.amount))) for p in refunds] == [
            ("CASH", D("1000"))
        ]

        sale_entries = db.scalars(
            select(LedgerEntry).where(
                LedgerEntry.source_type == "SALE",
                LedgerEntry.source_id == replacement_id,
            )
        ).all()
        refund_ids = {p.id for p in refunds}
        refund_entries = [
            e for e in db.scalars(select(LedgerEntry).where(LedgerEntry.source_type == "RETURN_PAYMENT")).all()
            if e.source_id in refund_ids
        ]
        # Net across all payment methods equals the exchange difference.
        assert _signed_ledger_total(sale_entries + refund_entries, CASH_KINDS) == D("500")
        # Cash drawer is cash sale only (500) minus the cash refund (1000).
        assert _signed_ledger_total(sale_entries + refund_entries, DRAWER_KINDS) == D("-500")


def test_s02_exchange_split_payment_failure_rolls_back_atomically(ctx):  # noqa: F811
    c = ctx["c"]
    item, original_sale_id, line_id = _exchange_fixture(
        ctx, original_qty="1", original_price="1000"
    )
    before_stock = c.get(
        f"{API}/inventory/items/search",
        params={"q": item["item_code"]},
        headers=ctx["C"],
    )
    assert before_stock.status_code == 200, before_stock.text
    before_qty = next(
        D(str(x["stock"]))
        for x in before_stock.json()
        if str(x["item_id"]) == str(item["item_id"])
    )
    with _session() as db:
        before_exchange_count = int(db.scalar(select(func.count(Exchange.id))) or 0)

    response, reason, key = _post_exchange(
        ctx,
        original_sale_id=original_sale_id,
        line_id=line_id,
        item_id=item["item_id"],
        new_price="1500",
        payments=[
            {"method": "CASH", "amount": "500"},
            {"method": "CARD", "amount": "100"},
        ],
    )
    assert response.status_code == 400, response.text

    after_stock = c.get(
        f"{API}/inventory/items/search",
        params={"q": item["item_code"]},
        headers=ctx["C"],
    )
    after_qty = next(
        D(str(x["stock"]))
        for x in after_stock.json()
        if str(x["item_id"]) == str(item["item_id"])
    )
    assert after_qty == before_qty

    with _session() as db:
        assert db.scalar(select(Return.id).where(Return.reason == reason)) is None
        assert db.scalar(
            select(IdempotencyKey.id).where(
                IdempotencyKey.key.in_([f"{key}:return", f"{key}:sale"])
            )
        ) is None
        assert db.scalar(
            select(Sale.id).where(
                Sale.id == uuid.UUID(str(original_sale_id))
            )
        ) is not None
        after_exchange_count = int(db.scalar(select(func.count(Exchange.id))) or 0)
        assert after_exchange_count == before_exchange_count


# ---------------------------------------------------------------------------
# P-01 — Purchase ledger payment method attribution
# ---------------------------------------------------------------------------
def test_p01_purchase_ledger_entry_is_in_cash_in_hands_but_not_cash_attributed(ctx):  # noqa: F811
    c = ctx["c"]
    day = today_local()
    before = _ledger_summary(ctx, day)
    item = _new_item(ctx)
    purchase_id = uuid.UUID(str(_purchase_with_cost(ctx, item["item_id"], qty=2, cost=123)))
    after = _ledger_summary(ctx, day)

    with _session() as db:
        entries = db.scalars(
            select(LedgerEntry).where(
                LedgerEntry.source_type == "PURCHASE",
                LedgerEntry.source_id == purchase_id,
            )
        ).all()
    assert len(entries) == 1
    entry = entries[0]
    assert entry.movement_kind == "CASH_OUT"
    assert entry.direction == "OUT"
    assert entry.payment_method != "CASH"
    assert entry.payment_method is None
    assert D(str(entry.amount)) == D("246")

    # Cash In Hands total still includes the purchase outflow.
    assert D(str(after["cash_in_hands"]["amount"])) - D(str(before["cash_in_hands"]["amount"])) == D("-246")

    # Cash/Card/Online buckets must not falsely attribute the purchase to cash.
    assert D(str(after["cash_flow"]["cash"]["out"])) == D(str(before["cash_flow"]["cash"]["out"]))
    assert D(str(after["cash_flow"]["cash"]["net"])) == D(str(before["cash_flow"]["cash"]["net"]))
    assert D(str(after["cash_flow"]["card"]["out"])) == D(str(before["cash_flow"]["card"]["out"]))
    assert D(str(after["cash_flow"]["online"]["out"])) == D(str(before["cash_flow"]["online"]["out"]))
    # Total cash flow still reconciles with Cash In Hands.
    assert D(str(after["cash_flow"]["total"]["out"])) - D(str(before["cash_flow"]["total"]["out"])) == D("246")
    assert D(str(after["cash_flow"]["total"]["net"])) == D(str(after["cash_in_hands"]["amount"]))
    assert D(str(after["cash_flow"]["total"]["net"])) - D(str(before["cash_flow"]["total"]["net"])) == D("-246")


def test_p01_purchase_flow_still_rejects_payment_method_field(ctx):  # noqa: F811
    item = _new_item(ctx)
    r = ctx["c"].post(
        f"{API}/purchases",
        headers=ctx["A"],
        json={
            "purchase_date": today_local().isoformat(),
            "idempotency_key": uuid.uuid4().hex,
            "payment_method": "CARD",
            "lines": [{"item_id": item["item_id"], "quantity": "1"}],
        },
    )
    assert r.status_code == 422, r.text
