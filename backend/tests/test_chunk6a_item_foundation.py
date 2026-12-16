"""Chunk 6a — item foundation: category/item-type hierarchy, dynamic brands/models
and repair-item compatibility modes (Parts A-D)."""
from __future__ import annotations

import uuid

import pytest
from sqlalchemy import create_engine, text

from app.core.config import settings
from tests.test_e2e_requirements import _db_available, ctx  # noqa: F401,E402

pytestmark = pytest.mark.skipif(not _db_available(), reason="PostgreSQL is not reachable")


def _tag() -> str:
    return uuid.uuid4().hex[:8]


def _new_category(ctx, name: str | None = None) -> str:
    r = ctx["c"].post("/api/v1/items/categories", headers=ctx["A"], json={"name": name or f"CH6A CAT {_tag()}"})
    assert r.status_code == 200, r.text
    return r.json()["id"]


def _new_item_type(ctx, category_id: str | None, suffix: str | None = None) -> str:
    suffix = suffix or _tag()
    r = ctx["c"].post("/api/v1/items/item-types", headers=ctx["A"], json={
        "code": f"C6A{suffix}", "name": f"CH6A Type {suffix}", "is_serialized": False,
        "category_id": category_id,
    })
    assert r.status_code == 200, r.text
    return r.json()["id"]


def _new_brand(ctx, name: str | None = None) -> dict:
    r = ctx["c"].post("/api/v1/brands", headers=ctx["A"], json={"name": name or f"Brand-{_tag()}"})
    assert r.status_code == 200, r.text
    return r.json()


def _new_model(ctx, brand_id: str, name: str | None = None) -> dict:
    r = ctx["c"].post("/api/v1/phone-models", headers=ctx["A"], json={
        "brand_id": brand_id, "name": name or f"Model-{_tag()}",
    })
    assert r.status_code == 200, r.text
    return r.json()


def _create_item(ctx, **extra):
    body = {
        "description": f"CH6A Item {_tag()}",
        "category_id": ctx["cat"],
        "item_kind": "POS",
        **extra,
    }
    return ctx["c"].post("/api/v1/items", headers=ctx["A"], json=body)


def _update_item(ctx, item: dict, **extra):
    body = {
        "description": item["description"],
        "category_id": item["category_id"],
        "item_type_id": item["item_type_id"],
        "item_kind": item.get("item_kind", "POS"),
        "brand": item.get("brand"),
        "model": item.get("model"),
        "compatible_models": item.get("compatible_models"),
        "master_sale_price": item.get("master_sale_price"),
        "low_stock_threshold": item["low_stock_threshold"],
        "version": item["version"],
        "compatibility_mode": item.get("compatibility_mode"),
        "brand_id": item.get("brand_id"),
        "model_id": item.get("model_id"),
        "item_compatibility": item.get("item_compatibility") or [],
        **extra,
    }
    return ctx["c"].put(f"/api/v1/items/{item['item_id']}", headers=ctx["A"], json=body)


# ---------------------------------------------------------------------------
# Part A — category / item type hierarchy
# ---------------------------------------------------------------------------
def test_chunk6a_item_type_hierarchy(ctx):  # noqa: F811
    tag = _tag()
    missing = ctx["c"].post("/api/v1/items/item-types", headers=ctx["A"], json={
        "code": f"NOCAT{tag}", "name": f"No category {tag}", "is_serialized": False,
    })
    assert missing.status_code == 400, missing.text

    cat_a = _new_category(ctx)
    cat_b = _new_category(ctx)
    type_a = _new_item_type(ctx, cat_a, tag)
    type_b = _new_item_type(ctx, cat_b, f"B{tag}")

    same = _create_item(ctx, description=f"CH6A same {tag}", category_id=cat_a, item_type_id=type_a)
    assert same.status_code == 200, same.text
    no_type = _create_item(ctx, description=f"CH6A notype {tag}", category_id=cat_a)
    assert no_type.status_code == 200, no_type.text
    mismatch = _create_item(ctx, description=f"CH6A mismatch {tag}", category_id=cat_a, item_type_id=type_b)
    assert mismatch.status_code == 400, mismatch.text

    # Legacy NULL-category item type stays usable across any category.
    legacy_type = _new_item_type(ctx, cat_a, f"L{tag}")
    engine = create_engine(settings.database_url)
    with engine.begin() as conn:
        conn.execute(text("UPDATE item_types SET category_id = NULL WHERE id = :id"), {"id": legacy_type})
    masters = ctx["c"].get("/api/v1/items/masters", headers=ctx["A"]).json()
    legacy_row = next(t for t in masters["item_types"] if t["id"] == legacy_type)
    assert legacy_row["category_id"] is None
    legacy_item = _create_item(
        ctx, description=f"CH6A legacy {tag}", category_id=cat_b, item_type_id=legacy_type,
    )
    assert legacy_item.status_code == 200, legacy_item.text

    # Updating the category while the scoped type no longer matches is rejected.
    item = same.json()
    changed_cat = _update_item(ctx, item, category_id=cat_b)
    assert changed_cat.status_code == 400, changed_cat.text


# ---------------------------------------------------------------------------
# Part B — dynamic brands
# ---------------------------------------------------------------------------
def test_chunk6a_brand_crud_dedup_search_audit(ctx):  # noqa: F811
    tag = _tag()
    name = f"Apple {tag}"
    created = _new_brand(ctx, name)
    assert created["is_active"] is True

    dup = ctx["c"].post("/api/v1/brands", headers=ctx["A"], json={"name": name.upper()})
    assert dup.status_code == 409, dup.text

    found = ctx["c"].get("/api/v1/brands", headers=ctx["A"], params={"q": tag.upper()})
    assert found.status_code == 200, found.text
    assert [row["id"] for row in found.json()] == [created["id"]]

    renamed = ctx["c"].put(f"/api/v1/brands/{created['id']}", headers=ctx["A"], json={"name": f"Apple Inc {tag}"})
    assert renamed.status_code == 200, renamed.text
    assert renamed.json()["name"] == f"Apple Inc {tag}"

    deactivated = ctx["c"].put(f"/api/v1/brands/{created['id']}", headers=ctx["A"], json={"is_active": False})
    assert deactivated.status_code == 200 and deactivated.json()["is_active"] is False
    active_only = ctx["c"].get("/api/v1/brands", headers=ctx["A"], params={"q": tag})
    assert active_only.json() == []
    all_rows = ctx["c"].get("/api/v1/brands", headers=ctx["A"], params={"q": tag, "include_inactive": "true"})
    assert any(row["id"] == created["id"] for row in all_rows.json())

    deleted = ctx["c"].delete(f"/api/v1/brands/{created['id']}", headers=ctx["A"])
    assert deleted.status_code == 200 and deleted.json()["deleted"] is True

    engine = create_engine(settings.database_url)
    with engine.begin() as conn:
        actions = [row[0] for row in conn.execute(text(
            "SELECT action_type FROM audit_log WHERE entity_id = :id ORDER BY timestamp"
        ), {"id": created["id"]})]
    assert "BRAND_CREATED" in actions
    assert "BRAND_RENAMED" in actions
    assert "BRAND_DEACTIVATED" in actions
    assert "BRAND_DELETED" in actions


def test_chunk6a_brand_inline_create_and_delete_guard(ctx):  # noqa: F811
    tag = _tag()
    # Same endpoint powers the inline "+ Add new brand" prompt in the item form.
    inline = ctx["c"].post("/api/v1/brands", headers=ctx["A"], json={"name": f"InlineBrand-{tag}"})
    assert inline.status_code == 200, inline.text
    listed = ctx["c"].get("/api/v1/brands", headers=ctx["A"], params={"q": tag}).json()
    assert inline.json()["id"] in {row["id"] for row in listed}

    brand = inline.json()
    model = _new_model(ctx, brand["id"], f"GuardModel-{tag}")
    item = _create_item(
        ctx, description=f"CH6A brand use {tag}", item_kind="REPAIR",
        compatibility_mode="MODEL_SPECIFIC", brand_id=brand["id"], model_id=model["id"],
    )
    assert item.status_code == 200, item.text

    blocked = ctx["c"].delete(f"/api/v1/brands/{brand['id']}", headers=ctx["A"])
    assert blocked.status_code == 409, blocked.text
    assert "deactivate" in blocked.json()["detail"].lower()


# ---------------------------------------------------------------------------
# Part C — dynamic phone models per brand
# ---------------------------------------------------------------------------
def test_chunk6a_phone_model_crud_per_brand(ctx):  # noqa: F811
    tag = _tag()
    brand_a = _new_brand(ctx, f"BrandA-{tag}")
    brand_b = _new_brand(ctx, f"BrandB-{tag}")
    name = f"ModelX-{tag}"
    model_a = _new_model(ctx, brand_a["id"], name)
    model_b = _new_model(ctx, brand_b["id"], name)  # same name on another brand is allowed
    assert model_a["id"] != model_b["id"]

    dup = ctx["c"].post("/api/v1/phone-models", headers=ctx["A"], json={
        "brand_id": brand_a["id"], "name": name.lower(),
    })
    assert dup.status_code == 409, dup.text

    found = ctx["c"].get("/api/v1/phone-models", headers=ctx["A"], params={
        "brand_id": brand_a["id"], "q": tag,
    })
    assert found.status_code == 200, found.text
    assert [row["id"] for row in found.json()] == [model_a["id"]]

    renamed = ctx["c"].put(f"/api/v1/phone-models/{model_a['id']}", headers=ctx["A"], json={"name": f"ModelY-{tag}"})
    assert renamed.status_code == 200 and renamed.json()["name"] == f"ModelY-{tag}"
    deactivated = ctx["c"].put(f"/api/v1/phone-models/{model_b['id']}", headers=ctx["A"], json={"is_active": False})
    assert deactivated.status_code == 200 and deactivated.json()["is_active"] is False

    # Unused model can be hard-deleted.
    deleted = ctx["c"].delete(f"/api/v1/phone-models/{model_b['id']}", headers=ctx["A"])
    assert deleted.status_code == 200 and deleted.json()["deleted"] is True

    engines = create_engine(settings.database_url)
    with engines.begin() as conn:
        actions = [row[0] for row in conn.execute(text(
            "SELECT action_type FROM audit_log WHERE entity_id = :id ORDER BY timestamp"
        ), {"id": model_a["id"]})]
    assert "PHONE_MODEL_CREATED" in actions
    assert "PHONE_MODEL_RENAMED" in actions


def test_chunk6a_phone_model_delete_blocked_when_used(ctx):  # noqa: F811
    tag = _tag()
    brand = _new_brand(ctx, f"UsedBrand-{tag}")
    model = _new_model(ctx, brand["id"], f"UsedModel-{tag}")
    item = _create_item(
        ctx, description=f"CH6A model use {tag}", item_kind="REPAIR",
        compatibility_mode="MODEL_SPECIFIC", brand_id=brand["id"], model_id=model["id"],
    )
    assert item.status_code == 200, item.text
    blocked = ctx["c"].delete(f"/api/v1/phone-models/{model['id']}", headers=ctx["A"])
    assert blocked.status_code == 409, blocked.text
    assert "deactivate" in blocked.json()["detail"].lower()


# ---------------------------------------------------------------------------
# Part D — item compatibility modes
# ---------------------------------------------------------------------------
def test_chunk6a_model_specific_validation_and_detail(ctx):  # noqa: F811
    tag = _tag()
    brand = _new_brand(ctx, f"MSBrand-{tag}")
    other_brand = _new_brand(ctx, f"MSOther-{tag}")
    model = _new_model(ctx, brand["id"], f"MSModel-{tag}")
    other_model = _new_model(ctx, other_brand["id"], f"MSOtherModel-{tag}")

    missing_brand = _create_item(
        ctx, description=f"CH6A ms no brand {tag}", item_kind="REPAIR",
        compatibility_mode="MODEL_SPECIFIC", model_id=model["id"],
    )
    assert missing_brand.status_code == 400, missing_brand.text
    missing_model = _create_item(
        ctx, description=f"CH6A ms no model {tag}", item_kind="REPAIR",
        compatibility_mode="MODEL_SPECIFIC", brand_id=brand["id"],
    )
    assert missing_model.status_code == 400, missing_model.text
    wrong_model = _create_item(
        ctx, description=f"CH6A ms wrong {tag}", item_kind="REPAIR",
        compatibility_mode="MODEL_SPECIFIC", brand_id=brand["id"], model_id=other_model["id"],
    )
    assert wrong_model.status_code == 400, wrong_model.text
    with_pairs = _create_item(
        ctx, description=f"CH6A ms pairs {tag}", item_kind="REPAIR",
        compatibility_mode="MODEL_SPECIFIC", brand_id=brand["id"], model_id=model["id"],
        item_compatibility=[{"brand_id": brand["id"], "model_id": model["id"]}],
    )
    assert with_pairs.status_code == 400, with_pairs.text

    created = _create_item(
        ctx, description=f"CH6A ms ok {tag}", item_kind="REPAIR",
        compatibility_mode="MODEL_SPECIFIC", brand_id=brand["id"], model_id=model["id"],
    )
    assert created.status_code == 200, created.text
    detail = ctx["c"].get(f"/api/v1/items/{created.json()['item_id']}", headers=ctx["A"])
    assert detail.status_code == 200, detail.text
    data = detail.json()
    assert data["compatibility_mode"] == "MODEL_SPECIFIC"
    assert data["brand_id"] == brand["id"] and data["brand_name"] == brand["name"]
    assert data["model_id"] == model["id"] and data["model_name"] == model["name"]
    assert data["item_compatibility"] == []

    # Change brand/model on MODEL_SPECIFIC and verify detail updates.
    new_model = _new_model(ctx, brand["id"], f"MSModel2-{tag}")
    updated = _update_item(
        ctx, created.json(), description=f"CH6A ms ok {tag}",
        compatibility_mode="MODEL_SPECIFIC", brand_id=brand["id"], model_id=new_model["id"],
    )
    assert updated.status_code == 200, updated.text
    updated_detail = ctx["c"].get(f"/api/v1/items/{created.json()['item_id']}", headers=ctx["A"]).json()
    assert updated_detail["model_id"] == new_model["id"]
    assert updated_detail["model_name"] == new_model["name"]


def test_chunk6a_multiple_models_mode(ctx):  # noqa: F811
    tag = _tag()
    brand_a = _new_brand(ctx, f"MMBrandA-{tag}")
    brand_b = _new_brand(ctx, f"MMBrandB-{tag}")
    model_a = _new_model(ctx, brand_a["id"], f"MMModelA-{tag}")
    model_b = _new_model(ctx, brand_b["id"], f"MMModelB-{tag}")
    model_wrong = _new_model(ctx, brand_b["id"], f"MMWrong-{tag}")
    pairs = [
        {"brand_id": brand_a["id"], "model_id": model_a["id"]},
        {"brand_id": brand_b["id"], "model_id": model_b["id"]},
    ]

    no_pairs = _create_item(
        ctx, description=f"CH6A mm empty {tag}", item_kind="REPAIR",
        compatibility_mode="MULTIPLE_MODELS",
    )
    assert no_pairs.status_code == 400, no_pairs.text
    with_brand = _create_item(
        ctx, description=f"CH6A mm brand {tag}", item_kind="REPAIR",
        compatibility_mode="MULTIPLE_MODELS", brand_id=brand_a["id"], item_compatibility=pairs,
    )
    assert with_brand.status_code == 400, with_brand.text
    mixed = _create_item(
        ctx, description=f"CH6A mm mixed {tag}", item_kind="REPAIR",
        compatibility_mode="MULTIPLE_MODELS",
        item_compatibility=[pairs[0], {"brand_id": brand_a["id"], "model_id": model_wrong["id"]}],
    )
    assert mixed.status_code == 400, mixed.text

    created = _create_item(
        ctx, description=f"CH6A mm ok {tag}", item_kind="REPAIR",
        compatibility_mode="MULTIPLE_MODELS", item_compatibility=pairs,
    )
    assert created.status_code == 200, created.text
    detail = ctx["c"].get(f"/api/v1/items/{created.json()['item_id']}", headers=ctx["A"]).json()
    assert detail["compatibility_mode"] == "MULTIPLE_MODELS"
    assert detail["brand_id"] is None and detail["model_id"] is None
    assert len(detail["item_compatibility"]) == 2
    assert {(row["brand_name"], row["model_name"]) for row in detail["item_compatibility"]} == {
        (brand_a["name"], model_a["name"]), (brand_b["name"], model_b["name"]),
    }

    # Switching from MODEL_SPECIFIC to MULTIPLE_MODELS clears brand/model and requires rows.
    single = _create_item(
        ctx, description=f"CH6A mm switch {tag}", item_kind="REPAIR",
        compatibility_mode="MODEL_SPECIFIC", brand_id=brand_a["id"], model_id=model_a["id"],
    )
    assert single.status_code == 200, single.text
    switched_no_rows = _update_item(
        ctx, single.json(), compatibility_mode="MULTIPLE_MODELS",
        brand_id=brand_a["id"], model_id=model_a["id"], item_compatibility=[],
    )
    assert switched_no_rows.status_code == 400, switched_no_rows.text
    switched = _update_item(
        ctx, single.json(), compatibility_mode="MULTIPLE_MODELS",
        brand_id=brand_a["id"], model_id=model_a["id"], item_compatibility=pairs,
    )
    assert switched.status_code == 200, switched.text
    switched_data = switched.json()
    assert switched_data["brand_id"] is None and switched_data["model_id"] is None
    assert len(switched_data["item_compatibility"]) == 2


def test_chunk6a_part_connector_universal_pos_and_legacy(ctx):  # noqa: F811
    tag = _tag()
    part = _create_item(
        ctx, description=f"X088 CHARGING PIN OPEN MOUTH {tag}", item_kind="REPAIR",
        compatibility_mode="PART_CONNECTOR_BASED",
    )
    assert part.status_code == 200, part.text
    universal = _create_item(
        ctx, description=f"CH6A universal {tag}", item_kind="REPAIR",
        compatibility_mode="UNIVERSAL",
    )
    assert universal.status_code == 200, universal.text
    brand = _new_brand(ctx, f"PartBrand-{tag}")
    model = _new_model(ctx, brand["id"], f"PartModel-{tag}")
    bad_part = _create_item(
        ctx, description=f"CH6A bad part {tag}", item_kind="REPAIR",
        compatibility_mode="PART_CONNECTOR_BASED", brand_id=brand["id"],
    )
    assert bad_part.status_code == 400, bad_part.text
    bad_universal = _create_item(
        ctx, description=f"CH6A bad universal {tag}", item_kind="REPAIR",
        compatibility_mode="UNIVERSAL", model_id=model["id"],
    )
    assert bad_universal.status_code == 400, bad_universal.text

    pos = _create_item(ctx, description=f"CH6A pos {tag}", item_kind="POS", compatibility_mode=None)
    assert pos.status_code == 200, pos.text
    assert pos.json()["compatibility_mode"] is None

    legacy = _create_item(ctx, description=f"CH6A legacy repair {tag}", item_kind="REPAIR")
    assert legacy.status_code == 200, legacy.text
    assert legacy.json()["compatibility_mode"] is None
    assert legacy.json()["brand"] is None and legacy.json()["model"] is None
