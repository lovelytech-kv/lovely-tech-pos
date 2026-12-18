"""Chunk 13b-2 — category separation by item kind (category_kind).

Additive migration 0073 adds ``categories.category_kind`` (default POS) with a
CHECK constraint.  Category CRUD and masters expose the kind, and item
create/update reject kind mismatches once a category kind is explicit while
legacy items/categories keep working.
"""
from __future__ import annotations

import json
import uuid
from pathlib import Path

import pytest
from sqlalchemy import create_engine, text

from app.core.config import settings
from tests.test_e2e_requirements import _db_available, ctx  # noqa: F401,E402

pytestmark = pytest.mark.skipif(not _db_available(), reason="PostgreSQL is not reachable")

API = "/api/v1"


def _tag() -> str:
    return uuid.uuid4().hex[:8]


def _category(client_ctx, kind: str | None = None, **extra) -> dict:
    body = {"name": f"CH13B2 CAT {_tag()}"}
    if kind is not None:
        body["category_kind"] = kind
    body.update(extra)
    r = client_ctx["c"].post(f"{API}/items/categories", headers=client_ctx["A"], json=body)
    assert r.status_code == 200, r.text
    return r.json()


def _item(client_ctx, category_id: str, kind: str, **extra):
    body = {
        "description": f"CH13B2 ITEM {_tag()}",
        "category_id": category_id,
        "item_kind": kind,
        **extra,
    }
    return client_ctx["c"].post(f"{API}/items", headers=client_ctx["A"], json=body)


def test_migration_0073_category_kind_schema_snapshot_and_default():
    migration = (
        Path(__file__).parents[1] / "alembic" / "versions" / "0073_category_kind.py"
    ).read_text(encoding="utf-8")
    assert "category_kind" in migration
    assert "ADD COLUMN IF NOT EXISTS" in migration
    assert "CHECK (category_kind IN ('POS', 'REPAIR', 'CONSUMABLE'))" in migration

    engine = create_engine(settings.database_url)
    with engine.connect() as conn:
        cols = {
            row[0]: (row[1], row[2], row[3])
            for row in conn.execute(text(
                "SELECT column_name, data_type, is_nullable, column_default "
                "FROM information_schema.columns WHERE table_name = 'categories'"
            ))
        }
        assert "category_kind" in cols
        assert cols["category_kind"][0] == "character varying"
        assert cols["category_kind"][1] == "NO"
        assert "POS" in str(cols["category_kind"][2])
        constraint = conn.execute(text(
            "SELECT pg_get_constraintdef(oid) FROM pg_constraint "
            "WHERE conname = 'ck_categories_category_kind'"
        )).scalar_one()
        assert "category_kind" in constraint
        assert "POS" in constraint and "REPAIR" in constraint and "CONSUMABLE" in constraint
        existing = conn.execute(text(
            "SELECT category_kind FROM categories WHERE category_kind IS NULL"
        )).all()
        assert existing == []

    snapshot = json.loads(
        (Path(__file__).parents[1] / "app" / "backup" / "expected_schema.json").read_text(
            encoding="utf-8"
        )
    )
    cat_columns = {c["name"]: c for c in snapshot["tables"]["categories"]["columns"]}
    assert "category_kind" in cat_columns
    assert cat_columns["category_kind"]["nullable"] is False
    cat_constraints = {c["name"]: c for c in snapshot["tables"]["categories"]["constraints"]}
    assert "ck_categories_category_kind" in cat_constraints
    assert "REPAIR" in cat_constraints["ck_categories_category_kind"]["definition"]


def test_category_crud_and_lists_expose_category_kind(ctx):  # noqa: F811
    repair_cat = _category(ctx, "REPAIR")
    assert repair_cat["category_kind"] == "REPAIR"

    default_cat = _category(ctx)
    assert default_cat["category_kind"] == "POS"

    invalid = ctx["c"].post(f"{API}/items/categories", headers=ctx["A"], json={
        "name": f"CH13B2 BAD {_tag()}", "category_kind": "SERVICE",
    })
    assert invalid.status_code == 400, invalid.text

    listed = ctx["c"].get(f"{API}/items/categories", headers=ctx["A"])
    assert listed.status_code == 200, listed.text
    rows = {row["id"]: row for row in listed.json()}
    assert rows[repair_cat["id"]]["category_kind"] == "REPAIR"
    assert rows[default_cat["id"]]["category_kind"] == "POS"

    masters = ctx["c"].get(f"{API}/items/masters", headers=ctx["A"]).json()
    master_rows = {row["id"]: row for row in masters["categories"]}
    assert master_rows[repair_cat["id"]]["category_kind"] == "REPAIR"

    reassigned = ctx["c"].put(
        f"{API}/items/categories/{repair_cat['id']}", headers=ctx["A"],
        json={"name": repair_cat["name"], "category_kind": "CONSUMABLE"},
    )
    assert reassigned.status_code == 200, reassigned.text
    assert reassigned.json()["category_kind"] == "CONSUMABLE"
    masters_after = ctx["c"].get(f"{API}/items/masters", headers=ctx["A"]).json()
    row = next(c for c in masters_after["categories"] if c["id"] == repair_cat["id"])
    assert row["category_kind"] == "CONSUMABLE"


def test_item_category_kind_mismatch_is_rejected(ctx):  # noqa: F811
    pos_cat = _category(ctx, "POS")
    repair_cat = _category(ctx, "REPAIR")
    consumable_cat = _category(ctx, "CONSUMABLE")

    # POS items require a POS category.
    wrong_pos = _item(ctx, repair_cat["id"], "POS")
    assert wrong_pos.status_code == 400, wrong_pos.text
    assert "does not match item kind" in wrong_pos.json()["detail"]

    # REPAIR items require a REPAIR category when the category kind is explicit.
    wrong_repair = _item(ctx, pos_cat["id"], "REPAIR")
    assert wrong_repair.status_code == 400, wrong_repair.text
    assert "REPAIR" in wrong_repair.json()["detail"]

    wrong_repair_consumable_cat = _item(ctx, consumable_cat["id"], "REPAIR")
    assert wrong_repair_consumable_cat.status_code == 400, wrong_repair_consumable_cat.text

    # CONSUMABLE items require a CONSUMABLE category when explicit.
    wrong_consumable = _item(ctx, repair_cat["id"], "CONSUMABLE")
    assert wrong_consumable.status_code == 400, wrong_consumable.text

    # Correct matches still work.
    repair_ok = _item(ctx, repair_cat["id"], "REPAIR",
                      compatibility_mode="UNIVERSAL", tracking_method="QUANTITY_FIFO")
    assert repair_ok.status_code == 200, repair_ok.text
    assert repair_ok.json()["category_id"] == repair_cat["id"]
    consumable_ok = _item(ctx, consumable_cat["id"], "CONSUMABLE",
                          tracking_method="QUANTITY_FIFO")
    assert consumable_ok.status_code == 200, consumable_ok.text
    pos_ok = _item(ctx, pos_cat["id"], "POS")
    assert pos_ok.status_code == 200, pos_ok.text

    # Changing the category to a mismatched explicit kind is rejected on update too.
    updated = ctx["c"].put(
        f"{API}/items/{pos_ok.json()['item_id']}", headers=ctx["A"],
        json={
            "description": pos_ok.json()["description"],
            "category_id": repair_cat["id"],
            "item_kind": "POS",
            "version": pos_ok.json()["version"],
            "low_stock_threshold": pos_ok.json()["low_stock_threshold"],
            "master_sale_price": pos_ok.json()["master_sale_price"],
        },
    )
    assert updated.status_code == 400, updated.text


def test_legacy_implicit_pos_categories_keep_existing_repair_items_working(ctx):  # noqa: F811
    # A category created without an explicit kind (the pre-0073 default) still
    # accepts legacy REPAIR/CONSUMABLE item flows until an Admin reassigns it.
    legacy_cat = _category(ctx)
    legacy_repair = _item(ctx, legacy_cat["id"], "REPAIR",
                          compatibility_mode="PART_CONNECTOR_BASED")
    assert legacy_repair.status_code == 200, legacy_repair.text
    legacy_consumable = _item(ctx, legacy_cat["id"], "CONSUMABLE",
                              tracking_method="QUANTITY_FIFO")
    assert legacy_consumable.status_code == 200, legacy_consumable.text
