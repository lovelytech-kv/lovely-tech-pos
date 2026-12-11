"""Chunk 42 — Item kind (POS/REPAIR) and optional item type behaviour."""
from __future__ import annotations

import uuid

import pytest

from tests.test_e2e_requirements import _db_available, ctx  # noqa: F401,E402

pytestmark = pytest.mark.skipif(not _db_available(), reason="PostgreSQL is not reachable")


def _create_item(ctx, *, kind: str, item_type_id: str | None, description: str, category_id: str | None = None):
    payload = {
        "description": description,
        "category_id": category_id or ctx["cat"],
        "item_kind": kind,
    }
    if item_type_id is not None:
        payload["item_type_id"] = item_type_id
    response = ctx["c"].post("/api/v1/items", headers=ctx["A"], json=payload)
    assert response.status_code == 200, response.text
    return response.json()


def test_item_kind_search_filters_pos_and_repair(ctx):
    tag = uuid.uuid4().hex[:8]
    pos_name = f"CH42 POS {tag}"
    repair_name = f"CH42 REPAIR {tag}"
    pos_item = _create_item(ctx, kind="POS", item_type_id=ctx["ity"], description=pos_name)
    repair_item = _create_item(ctx, kind="REPAIR", item_type_id=None, description=repair_name)

    search = ctx["c"].get("/api/v1/inventory/items/search", headers=ctx["A"], params={"q": tag, "kind": "POS"})
    assert search.status_code == 200, search.text
    ids = {row["item_id"] for row in search.json()}
    assert pos_item["item_id"] in ids
    assert repair_item["item_id"] not in ids

    search = ctx["c"].get("/api/v1/inventory/items/search", headers=ctx["A"], params={"q": tag, "kind": "REPAIR"})
    ids = {row["item_id"] for row in search.json()}
    assert repair_item["item_id"] in ids
    assert pos_item["item_id"] not in ids

    # Purchases deliberately omit kind so either kind can receive stock.
    search = ctx["c"].get("/api/v1/inventory/items/search", headers=ctx["A"], params={"q": tag})
    ids = {row["item_id"] for row in search.json()}
    assert {pos_item["item_id"], repair_item["item_id"]} <= ids


def test_item_type_optional_and_category_scoped(ctx):
    tag = uuid.uuid4().hex[:8]
    # Category is mandatory, item type is optional.
    item = _create_item(ctx, kind="POS", item_type_id=None, description=f"CH42 NO TYPE {tag}")
    assert item["item_type_id"] is None
    assert item["item_kind"] == "POS"

    other_cat = ctx["c"].post("/api/v1/items/categories", headers=ctx["A"], json={"name": f"CH42 CAT {tag}"})
    assert other_cat.status_code == 200, other_cat.text
    other_cat_id = other_cat.json()["id"]
    scoped_type = ctx["c"].post(
        "/api/v1/items/item-types",
        headers=ctx["A"],
        json={"code": f"CH42{tag}", "name": f"CH42 Type {tag}", "is_serialized": False, "category_id": other_cat_id},
    )
    assert scoped_type.status_code == 200, scoped_type.text
    scoped_type_id = scoped_type.json()["id"]
    assert scoped_type.json()["category_id"] == other_cat_id

    masters = ctx["c"].get("/api/v1/items/masters", headers=ctx["A"])
    assert masters.status_code == 200, masters.text
    row = next(t for t in masters.json()["item_types"] if t["id"] == scoped_type_id)
    assert row["category_id"] == other_cat_id

    # A type scoped to another category is rejected.
    mismatch = ctx["c"].post(
        "/api/v1/items",
        headers=ctx["A"],
        json={"description": f"CH42 MISMATCH {tag}", "category_id": ctx["cat"], "item_type_id": scoped_type_id},
    )
    assert mismatch.status_code == 400, mismatch.text


def test_item_type_requires_a_category(ctx):
    """Chunk 43 — an item type may no longer be created without a category."""
    tag = uuid.uuid4().hex[:8]
    response = ctx["c"].post(
        "/api/v1/items/item-types",
        headers=ctx["A"],
        json={"code": f"NOCAT{tag}", "name": f"No category {tag}", "is_serialized": False},
    )
    assert response.status_code == 400, response.text
    assert "category" in response.json()["detail"].lower()
