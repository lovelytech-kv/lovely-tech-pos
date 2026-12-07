"""Chunk 39 — warranty DAMAGE/LOSS must write off stock and post a ledger loss.

Before this fix the claim decision only created a DamageLossRecord: inventory
was untouched, no DAMAGE_LOSS StockMovement existed and no LOSS ledger row was
posted.  The test proves the write-off happens exactly once, transactionally,
and that a repeated decision cannot deduct again.
"""
import uuid
from decimal import Decimal as D

import pytest
from sqlalchemy import create_engine, text

from app.core.config import settings
from tests.test_e2e_requirements import (  # noqa: F401  (ctx fixture + helpers)
    PASSWORD_ADMIN,
    _db_available,
    _ensure_day,
    _new_item,
    _purchase,
    _sale,
    ctx,
)

pytestmark = pytest.mark.skipif(not _db_available(), reason="PostgreSQL is not reachable")
API = "/api/v1"
engine = create_engine(settings.database_url)


def _stock(ctx, item):
    r = ctx["c"].get(f"{API}/inventory/items/search?q={item['item_code']}", headers=ctx["C"])
    assert r.status_code == 200, r.text
    rows = [x for x in r.json() if str(x.get("item_id")) == str(item["item_id"])]
    assert rows, r.text
    return D(str(rows[0].get("stock", 0)))


def test_warranty_damage_deducts_stock_and_posts_one_ledger_loss(ctx):
    c = ctx["c"]
    _ensure_day(ctx)
    item = _new_item(ctx)
    _purchase(ctx, item["item_id"], 5, 100)

    # Give the item an active warranty so the sale creates a ProductWarranty.
    r = c.put(f"{API}/items/{item['item_id']}/warranty-default", headers=ctx["A"],
              json={"warranty_type": "MONTHS", "duration_value": 6})
    assert r.status_code == 200, r.text

    sale = _sale(ctx, ctx["C"], item["item_id"], 300)
    assert sale.status_code == 200, sale.text
    warranty_ids = sale.json()["warranty_ids"]
    assert len(warranty_ids) == 1

    # Sale leaves 4 in stock.  Creating the claim puts the unit on warranty hold
    # but must not change inventory by itself.
    assert _stock(ctx, item) == D("4")
    claim_resp = c.post(f"{API}/warranty/claims", headers=ctx["A"], json={
        "item_id": item["item_id"],
        "product_warranty_id": warranty_ids[0],
        "quantity": "1",
        "notes": "chunk39",
    })
    assert claim_resp.status_code == 200, claim_resp.text
    claim_id = claim_resp.json()["claim_id"]
    assert _stock(ctx, item) == D("4")

    claims = c.get(f"{API}/warranty/claims", headers=ctx["A"]).json()
    claim = next(x for x in claims if x["claim_id"] == claim_id)
    version = claim["version"]

    damaged = c.post(
        f"{API}/warranty/claims/{claim_id}/damage",
        params={"admin_password": PASSWORD_ADMIN},
        headers=ctx["A"],
        json={"version": version, "notes": "warranty unit damaged"},
    )
    assert damaged.status_code == 200, damaged.text
    assert damaged.json()["status"] == "DAMAGE_LOSS"

    # Exactly one physical deduction: 4 -> 3.
    assert _stock(ctx, item) == D("3")

    # Repeating the decision with the current version is rejected and does not
    # deduct stock a second time.
    claims = c.get(f"{API}/warranty/claims", headers=ctx["A"]).json()
    claim = next(x for x in claims if x["claim_id"] == claim_id)
    again = c.post(
        f"{API}/warranty/claims/{claim_id}/damage",
        params={"admin_password": PASSWORD_ADMIN},
        headers=ctx["A"],
        json={"version": claim["version"], "notes": "retry"},
    )
    assert again.status_code == 400, again.text
    assert _stock(ctx, item) == D("3")

    with engine.connect() as conn:
        record = conn.execute(
            text(
                "SELECT id, quantity, review_status FROM damage_loss_records "
                "WHERE source_type = 'WARRANTY_CLAIM' AND source_id = CAST(:claim_id AS uuid)"
            ),
            {"claim_id": claim_id},
        ).mappings().one()
        assert D(str(record["quantity"])) == D("1")
        assert record["review_status"] == "APPROVED"

        movement = conn.execute(
            text(
                "SELECT quantity_delta FROM stock_movements "
                "WHERE source_type = 'DAMAGE_LOSS' AND source_id = :record_id"
            ),
            {"record_id": record["id"]},
        ).mappings().all()
        assert len(movement) == 1
        assert D(str(movement[0]["quantity_delta"])) == D("-1")

        ledger = conn.execute(
            text(
                "SELECT movement_kind, direction, amount FROM ledger_entries "
                "WHERE source_type = 'DAMAGE_LOSS' AND source_id = :record_id"
            ),
            {"record_id": record["id"]},
        ).mappings().all()
        assert len(ledger) == 1
        assert ledger[0]["movement_kind"] == "LOSS"
        assert ledger[0]["direction"] == "OUT"
        assert D(str(ledger[0]["amount"])) == D("100.00")

        holding = conn.execute(
            text(
                "SELECT quantity, status FROM warranty_holdings "
                "WHERE warranty_claim_id = CAST(:claim_id AS uuid)"
            ),
            {"claim_id": claim_id},
        ).mappings().one()
        assert D(str(holding["quantity"])) == D("0")
        assert holding["status"] == "DAMAGE_LOSS"
