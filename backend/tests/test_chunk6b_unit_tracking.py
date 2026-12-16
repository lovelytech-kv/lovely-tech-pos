"""Chunk 6b — auto-code generation, per-item tracking method and unit tracking."""
from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal as D
from pathlib import Path

import pytest
from sqlalchemy import create_engine, select, text
from sqlalchemy.orm import Session

from app.core.config import settings
from app.db.session import get_session_factory
from app.models.inventory import SerializedUnit
from tests.test_e2e_requirements import (  # noqa: F401
    PASSWORD_ADMIN,
    _db_available,
    _ensure_day,
    ctx,
)

pytestmark = pytest.mark.skipif(not _db_available(), reason="PostgreSQL is not reachable")
API = "/api/v1"


def _tag() -> str:
    return uuid.uuid4().hex[:8].upper()


def _prefix(letter: str) -> str:
    return letter + uuid.uuid4().hex[:6].upper()


def _imei() -> str:
    return "35" + str(uuid.uuid4().int)[:13]


def _db_rows(sql: str, **params):
    engine = create_engine(settings.database_url)
    with engine.connect() as conn:
        return conn.execute(text(sql), params).all()


def _audits(entity_id: str) -> list[dict]:
    rows = _db_rows(
        "SELECT action_type, before_json, after_json, reason FROM audit_log "
        "WHERE entity_id = :id ORDER BY timestamp, id",
        id=entity_id,
    )
    return [dict(row._mapping) for row in rows]


def _units(item_id: str) -> list[dict]:
    rows = _db_rows(
        """
        SELECT id, serial_number, status, purchase_lot_id, purchase_line_id
          FROM serialized_units
         WHERE item_id = :item_id
         ORDER BY serial_number
        """,
        item_id=item_id,
    )
    return [dict(row._mapping) for row in rows]


def _unit_status(unit_id: str) -> str:
    return _db_rows("SELECT status FROM serialized_units WHERE id = :id", id=unit_id)[0][0]


def _lot_remaining(lot_id: str) -> D:
    return D(str(_db_rows("SELECT remaining_quantity FROM purchase_lots WHERE id = :id", id=lot_id)[0][0]))


def _category(ctx, **fields) -> dict:  # noqa: F811
    body = {"name": f"CH6B Cat {_tag()}"}
    body.update(fields)
    r = ctx["c"].post(f"{API}/items/categories", headers=ctx["A"], json=body)
    assert r.status_code == 200, r.text
    return r.json()


def _item(ctx, category_id: str, **fields) -> dict:  # noqa: F811
    body = {"description": f"CH6B Item {_tag()}", "category_id": category_id}
    body.update(fields)
    r = ctx["c"].post(f"{API}/items", headers=ctx["A"], json=body)
    assert r.status_code == 200, r.text
    return r.json()


def _update_item(ctx, item: dict, **fields):  # noqa: F811
    body = {
        "description": item["description"],
        "category_id": item["category_id"],
        "item_type_id": item.get("item_type_id"),
        "item_kind": item.get("item_kind", "POS"),
        "brand": item.get("brand"),
        "model": item.get("model"),
        "compatible_models": item.get("compatible_models"),
        "compatibility_mode": item.get("compatibility_mode"),
        "brand_id": item.get("brand_id"),
        "model_id": item.get("model_id"),
        "item_compatibility": item.get("item_compatibility") or [],
        "master_sale_price": item.get("master_sale_price"),
        "low_stock_threshold": item["low_stock_threshold"],
        "version": item["version"],
    }
    body.update(fields)
    return ctx["c"].put(f"{API}/items/{item['item_id']}", headers=ctx["A"], json=body)


def _purchase(ctx, item_id: str, qty, *, unit_cost=None, purchase_date=None,  # noqa: F811
              serial_numbers=None, headers=None):
    line = {"item_id": item_id, "quantity": str(qty)}
    if unit_cost is not None:
        line["unit_cost"] = str(unit_cost)
    if serial_numbers is not None:
        line["serial_numbers"] = serial_numbers
    body = {
        "purchase_date": purchase_date or date.today().isoformat(),
        "reference_no": f"CH6B-{_tag()}",
        "lines": [line],
        "idempotency_key": uuid.uuid4().hex,
    }
    return ctx["c"].post(f"{API}/purchases", headers=headers or ctx["A"], json=body)


def _complete_cost(ctx, purchase_id: str, unit_cost):  # noqa: F811
    pending = [
        row for row in ctx["c"].get(f"{API}/purchases/pending-costs", headers=ctx["A"]).json()
        if row["purchase_id"] == purchase_id
    ]
    assert pending
    line = pending[0]
    r = ctx["c"].post(f"{API}/purchases/complete-cost", headers=ctx["A"], json={
        "purchase_id": purchase_id,
        "purchase_line_id": line["purchase_line_id"],
        "unit_cost": str(unit_cost),
        "version": line["version"],
        "purchase_version": line["purchase_version"],
    })
    assert r.status_code == 200, r.text
    return r.json()


def _repair(ctx, headers=None) -> str:  # noqa: F811
    r = ctx["c"].post(f"{API}/repairs", headers=headers or ctx["A"], json={
        "device_brand": "Chunk6b",
        "model": "Repair",
        "customer_name": "Chunk6b Customer",
        "contact_no": "0771234567",
        "reported_fault": "Test",
        "idempotency_key": uuid.uuid4().hex,
    })
    assert r.status_code == 200, r.text
    return r.json()["repair_id"]


def _add_part(ctx, repair_id: str, item_id: str, *, quantity="1",  # noqa: F811
              serialized_unit_id=None, admin_override=False, override_reason=None,
              headers=None, admin_password=None):
    body = {"item_id": item_id, "quantity": str(quantity), "charge_amount": "100"}
    if serialized_unit_id is not None:
        body["serialized_unit_id"] = str(serialized_unit_id)
    if admin_override:
        body["admin_override"] = True
    if override_reason is not None:
        body["override_reason"] = override_reason
    params = {"admin_password": admin_password} if admin_password else None
    return ctx["c"].post(
        f"{API}/repairs/{repair_id}/part", headers=headers or ctx["A"], params=params, json=body,
    )


def _sale(ctx, headers, item_id: str, price, *, serialized_unit_id=None):  # noqa: F811
    line = {"item_id": item_id, "quantity": "1", "unit_price": str(price)}
    if serialized_unit_id is not None:
        line["serialized_unit_id"] = str(serialized_unit_id)
    body = {
        "lines": [line],
        "payments": [{"method": "CASH", "amount": str(price)}],
        "idempotency_key": uuid.uuid4().hex,
    }
    return ctx["c"].post(f"{API}/sales", headers=headers, json=body)


# ---------------------------------------------------------------------------
# Part A — category prefixes and item auto-code
# ---------------------------------------------------------------------------
def test_category_prefixes_persist_validate_and_are_unique_per_field(ctx):  # noqa: F811
    cp, up = _prefix("C"), _prefix("U")
    created = _category(ctx, code_prefix=cp.lower(), unit_prefix=up.lower())
    assert created["code_prefix"] == cp
    assert created["unit_prefix"] == up

    dup_cp = ctx["c"].post(f"{API}/items/categories", headers=ctx["A"], json={
        "name": f"CH6B Dup {_tag()}", "code_prefix": cp.lower(),
    })
    assert dup_cp.status_code == 409, dup_cp.text
    dup_up = ctx["c"].post(f"{API}/items/categories", headers=ctx["A"], json={
        "name": f"CH6B Dup {_tag()}", "unit_prefix": up.lower(),
    })
    assert dup_up.status_code == 409, dup_up.text

    # Fields are unique independently: a value used as unit_prefix may be a code_prefix elsewhere.
    crossed = _category(ctx, code_prefix=up, unit_prefix=cp)
    assert crossed["code_prefix"] == up and crossed["unit_prefix"] == cp

    for bad in ("ABCDEFGHIJK", "AB-CD", "AB CD", "A_B"):
        r = ctx["c"].post(f"{API}/items/categories", headers=ctx["A"], json={
            "name": f"CH6B Bad {_tag()}", "code_prefix": bad,
        })
        assert r.status_code == 400, (bad, r.text)
    bad_unit = ctx["c"].post(f"{API}/items/categories", headers=ctx["A"], json={
        "name": f"CH6B BadU {_tag()}", "unit_prefix": "TOO-LONG!",
    })
    assert bad_unit.status_code == 400, bad_unit.text

    empty = _category(ctx, code_prefix="", unit_prefix="   ")
    assert empty["code_prefix"] is None and empty["unit_prefix"] is None


def test_category_prefix_change_warns_audits_and_preserves_omitted_keys(ctx):  # noqa: F811
    cp, cp2 = _prefix("D"), _prefix("E")
    cat = _category(ctx, code_prefix=cp)
    item = _item(ctx, cat["id"])
    assert item["item_code"] == f"{cp}0001"

    changed = ctx["c"].put(f"{API}/items/categories/{cat['id']}", headers=ctx["A"], json={
        "name": cat["name"], "code_prefix": cp2,
    })
    assert changed.status_code == 200, changed.text
    body = changed.json()
    assert body["code_prefix"] == cp2
    assert body["unit_prefix"] is None
    assert body["warning"]

    audits = _audits(cat["id"])
    prefix_audit = next(a for a in audits if a["action_type"] == "CATEGORY_PREFIX_CHANGED")
    assert prefix_audit["before_json"]["code_prefix"] == cp
    assert prefix_audit["after_json"]["code_prefix"] == cp2
    updated_audit = next(a for a in audits if a["action_type"] == "CATEGORY_UPDATED")
    assert updated_audit["before_json"]["code_prefix"] == cp
    assert updated_audit["after_json"]["code_prefix"] == cp2

    # Omitting both keys on a later edit preserves the prefixes.
    renamed = ctx["c"].put(f"{API}/items/categories/{cat['id']}", headers=ctx["A"], json={
        "name": f"{cat['name']} renamed",
    })
    assert renamed.status_code == 200, renamed.text
    assert renamed.json()["code_prefix"] == cp2
    masters = ctx["c"].get(f"{API}/items/masters", headers=ctx["A"]).json()
    row = next(c for c in masters["categories"] if c["id"] == cat["id"])
    assert row["code_prefix"] == cp2 and row["unit_prefix"] is None

    # Existing item code is untouched by the category prefix change.
    detail = ctx["c"].get(f"{API}/items/{item['item_id']}", headers=ctx["A"]).json()
    assert detail["item_code"] == item["item_code"] == f"{cp}0001"


def test_item_auto_code_uses_category_prefix_supplied_code_and_lvt_fallback(ctx):  # noqa: F811
    cp, cp2 = _prefix("F"), _prefix("G")
    cat1 = _category(ctx, code_prefix=cp)
    cat2 = _category(ctx, code_prefix=cp2)

    first = _item(ctx, cat1["id"])
    second = _item(ctx, cat1["id"])
    assert first["item_code"] == f"{cp}0001"
    assert second["item_code"] == f"{cp}0002"

    supplied_code = f"SUP{_tag()[:6]}"
    supplied = _item(ctx, cat1["id"], item_code=supplied_code)
    assert supplied["item_code"] == supplied_code
    next_auto = _item(ctx, cat1["id"])
    assert next_auto["item_code"] == f"{cp}0003"
    assert next_auto["tracking_method"] == "QUANTITY_FIFO"

    other = _item(ctx, cat2["id"])
    assert other["item_code"] == f"{cp2}0001"

    fallback = _item(ctx, ctx["cat"])
    assert fallback["item_code"].startswith("LVT")
    assert fallback["item_code"][3:].isdigit()


# ---------------------------------------------------------------------------
# Part B — per-item tracking method
# ---------------------------------------------------------------------------
def test_tracking_method_create_validation_and_response_fields(ctx):  # noqa: F811
    pos_imei = _item(ctx, ctx["cat"], item_kind="POS", tracking_method="IMEI")
    pos_iu = _item(ctx, ctx["cat"], item_kind="POS", tracking_method="INDIVIDUAL_UNIT")
    repair_iu = _item(ctx, ctx["cat"], item_kind="REPAIR", tracking_method="INDIVIDUAL_UNIT")
    repair_qf = _item(ctx, ctx["cat"], item_kind="REPAIR")
    pos_default = _item(ctx, ctx["cat"], item_kind="POS")

    assert pos_imei["tracking_method"] == "IMEI"
    assert pos_iu["tracking_method"] == "INDIVIDUAL_UNIT"
    assert repair_iu["tracking_method"] == "INDIVIDUAL_UNIT"
    assert repair_qf["tracking_method"] == "QUANTITY_FIFO"
    assert pos_default["tracking_method"] == "QUANTITY_FIFO"

    bad_combo = ctx["c"].post(f"{API}/items", headers=ctx["A"], json={
        "description": f"CH6B bad combo {_tag()}",
        "category_id": ctx["cat"], "item_kind": "REPAIR", "tracking_method": "IMEI",
    })
    assert bad_combo.status_code == 400, bad_combo.text
    bad_method = ctx["c"].post(f"{API}/items", headers=ctx["A"], json={
        "description": f"CH6B bad method {_tag()}",
        "category_id": ctx["cat"], "tracking_method": "BOGUS",
    })
    assert bad_method.status_code == 400, bad_method.text

    detail = ctx["c"].get(f"{API}/items/{pos_iu['item_id']}", headers=ctx["A"]).json()
    assert detail["tracking_method"] == "INDIVIDUAL_UNIT"
    listed = ctx["c"].get(
        f"{API}/items/admin-list", headers=ctx["A"], params={"q": pos_imei["item_code"]},
    ).json()
    match = next(row for row in listed if row["item_id"] == pos_imei["item_id"])
    assert match["tracking_method"] == "IMEI"


def test_tracking_method_update_guard_and_admin_override_audit(ctx):  # noqa: F811
    item = _item(ctx, ctx["cat"], tracking_method="QUANTITY_FIFO")
    # Without stock movements a tracking change is allowed.
    free_change = _update_item(ctx, item, tracking_method="INDIVIDUAL_UNIT")
    assert free_change.status_code == 200, free_change.text
    assert free_change.json()["tracking_method"] == "INDIVIDUAL_UNIT"

    locked = _item(ctx, ctx["cat"], tracking_method="QUANTITY_FIFO")
    assert _purchase(ctx, locked["item_id"], 1, unit_cost=100).status_code == 200

    blocked = _update_item(ctx, locked, tracking_method="INDIVIDUAL_UNIT")
    assert blocked.status_code == 400, blocked.text
    missing_reason = _update_item(
        ctx, locked, tracking_method="INDIVIDUAL_UNIT", admin_override=True, override_reason="   ",
    )
    assert missing_reason.status_code == 400, missing_reason.text

    overridden = _update_item(
        ctx, locked, tracking_method="INDIVIDUAL_UNIT",
        admin_override=True, override_reason="Reclassify as individual units",
    )
    assert overridden.status_code == 200, overridden.text
    assert overridden.json()["tracking_method"] == "INDIVIDUAL_UNIT"
    audits = _audits(locked["item_id"])
    audit = next(a for a in audits if a["action_type"] == "ITEM_TRACKING_METHOD_CHANGED")
    assert audit["reason"] == "Reclassify as individual units"
    assert audit["before_json"]["tracking_method"] == "QUANTITY_FIFO"
    assert audit["after_json"]["tracking_method"] == "INDIVIDUAL_UNIT"


def test_item_type_is_serialized_no_longer_drives_runtime(ctx):  # noqa: F811
    tag = _tag()
    item_type = ctx["c"].post(f"{API}/items/item-types", headers=ctx["A"], json={
        "code": f"DEP{tag[:5]}", "name": f"Deprecated type {tag}",
        "is_serialized": True, "category_id": ctx["cat"],
    })
    assert item_type.status_code == 200, item_type.text
    item = _item(
        ctx, ctx["cat"], item_type_id=item_type.json()["id"], tracking_method="QUANTITY_FIFO",
    )
    assert item["tracking_method"] == "QUANTITY_FIFO"
    serial = _imei()
    purchase = _purchase(ctx, item["item_id"], 1, serial_numbers=[serial], headers=ctx["C"])
    assert purchase.status_code == 200, purchase.text
    assert _units(item["item_id"]) == []
    _ensure_day(ctx)
    sale = _sale(ctx, ctx["C"], item["item_id"], 500, serialized_unit_id=uuid.uuid4())
    assert sale.status_code == 400, sale.text


# ---------------------------------------------------------------------------
# Part C — INDIVIDUAL_UNIT purchase auto-generation
# ---------------------------------------------------------------------------
def test_individual_unit_purchase_auto_generates_and_continues_counter(ctx):  # noqa: F811
    up = _prefix("H")
    cat = _category(ctx, unit_prefix=up)
    item = _item(ctx, cat["id"], tracking_method="INDIVIDUAL_UNIT")

    first = _purchase(ctx, item["item_id"], 5, unit_cost=150)
    assert first.status_code == 200, first.text
    units = _units(item["item_id"])
    assert [u["serial_number"] for u in units] == [f"{up}{i:05d}" for i in range(1, 6)]
    assert all(u["status"] == "IN_STOCK" for u in units)
    first_lots = {str(u["purchase_lot_id"]) for u in units}
    first_lines = {str(u["purchase_line_id"]) for u in units}
    assert len(first_lots) == 1 and None not in first_lots
    assert len(first_lines) == 1 and None not in first_lines

    search = ctx["c"].get(
        f"{API}/inventory/serialized/search", headers=ctx["A"], params={"item_id": item["item_id"]},
    ).json()
    assert {row["serial_number"] for row in search} == {u["serial_number"] for u in units}

    second = _purchase(ctx, item["item_id"], 3, unit_cost=175)
    assert second.status_code == 200, second.text
    units = _units(item["item_id"])
    assert [u["serial_number"] for u in units] == [f"{up}{i:05d}" for i in range(1, 9)]
    new_units = [u for u in units if u["serial_number"] in {f"{up}{i:05d}" for i in range(6, 9)}]
    second_lots = {str(u["purchase_lot_id"]) for u in new_units}
    assert len(second_lots) == 1 and second_lots != first_lots


def test_individual_unit_purchase_rejects_serials_and_falls_back_for_prefix(ctx):  # noqa: F811
    up = _prefix("I")
    cat = _category(ctx, unit_prefix=up)
    item = _item(ctx, cat["id"], tracking_method="INDIVIDUAL_UNIT")

    rejected = _purchase(
        ctx, item["item_id"], 1, unit_cost=10, serial_numbers=[f"MANUAL-{_tag()}"],
    )
    assert rejected.status_code == 400, rejected.text
    assert "INDIVIDUAL_UNIT items auto-generate unit codes" in rejected.text
    assert _units(item["item_id"]) == []

    cp = _prefix("J")
    cat_cp = _category(ctx, code_prefix=cp)
    item_cp = _item(ctx, cat_cp["id"], tracking_method="INDIVIDUAL_UNIT")
    assert _purchase(ctx, item_cp["item_id"], 1, unit_cost=10).status_code == 200
    assert [u["serial_number"] for u in _units(item_cp["item_id"])] == [f"{cp}00001"]

    cat_none = _category(ctx)
    letters = "".join(chr(65 + (int(ch, 16) % 26)) for ch in uuid.uuid4().hex[:3])
    code_alpha = letters + str(uuid.uuid4().int)[:6]
    item_alpha = _item(
        ctx, cat_none["id"], item_code=code_alpha, tracking_method="INDIVIDUAL_UNIT",
    )
    assert _purchase(ctx, item_alpha["item_id"], 1, unit_cost=10).status_code == 200
    alpha_units = _units(item_alpha["item_id"])
    assert len(alpha_units) == 1
    assert alpha_units[0]["serial_number"].startswith(letters)
    assert alpha_units[0]["serial_number"][3:].isdigit()

    code_digits = str(uuid.uuid4().int)[:12]
    item_digits = _item(
        ctx, cat_none["id"], item_code=code_digits, tracking_method="INDIVIDUAL_UNIT",
    )
    no_prefix = _purchase(ctx, item_digits["item_id"], 1, unit_cost=10)
    assert no_prefix.status_code == 400, no_prefix.text
    assert "Cannot generate unit codes: set a unit_prefix on the category." in no_prefix.text
    assert _units(item_digits["item_id"]) == []


def test_individual_unit_pending_cost_attaches_generated_units_to_lot(ctx):  # noqa: F811
    up = _prefix("K")
    cat = _category(ctx, unit_prefix=up)
    item = _item(ctx, cat["id"], tracking_method="INDIVIDUAL_UNIT")
    created = _purchase(ctx, item["item_id"], 2, headers=ctx["C"])
    assert created.status_code == 200, created.text
    purchase_id = created.json()["purchase_id"]
    units = _units(item["item_id"])
    assert len(units) == 2
    assert all(u["purchase_lot_id"] is None for u in units)
    assert all(u["purchase_line_id"] is not None for u in units)

    _complete_cost(ctx, purchase_id, 250)
    units = _units(item["item_id"])
    assert all(u["purchase_lot_id"] is not None for u in units)
    assert len({str(u["purchase_lot_id"]) for u in units}) == 1
    lot = _db_rows(
        "SELECT unit_cost, remaining_quantity FROM purchase_lots WHERE id = :id",
        id=units[0]["purchase_lot_id"],
    )[0]
    assert D(str(lot[0])) == D("250")
    assert D(str(lot[1])) == D("2")


def test_imei_purchase_path_stays_unchanged(ctx):  # noqa: F811
    item = _item(ctx, ctx["cat"], tracking_method="IMEI")
    serial = _imei()
    missing = _purchase(ctx, item["item_id"], 1, unit_cost=100)
    assert missing.status_code == 400, missing.text
    created = _purchase(ctx, item["item_id"], 1, unit_cost=100, serial_numbers=[serial])
    assert created.status_code == 200, created.text
    units = _units(item["item_id"])
    assert [u["serial_number"] for u in units] == [serial]
    assert units[0]["status"] == "IN_STOCK"


# ---------------------------------------------------------------------------
# Part D — available units endpoint
# ---------------------------------------------------------------------------
def test_available_units_fifo_cost_visibility_legacy_and_limits(ctx):  # noqa: F811
    up = _prefix("L")
    cat = _category(ctx, unit_prefix=up)
    item = _item(ctx, cat["id"], tracking_method="INDIVIDUAL_UNIT")
    assert _purchase(
        ctx, item["item_id"], 2, unit_cost=100, purchase_date="2026-01-10",
    ).status_code == 200
    assert _purchase(
        ctx, item["item_id"], 3, unit_cost=200, purchase_date="2026-02-10",
    ).status_code == 200
    units = _units(item["item_id"])
    old_codes = [u["serial_number"] for u in units[:2]]
    new_codes = [u["serial_number"] for u in units[2:]]

    legacy_serial = f"LEG{_tag()}"
    with get_session_factory()() as db:
        branch_id = db.scalar(
            select(SerializedUnit.branch_id).where(
                SerializedUnit.item_id == uuid.UUID(item["item_id"])
            ).limit(1)
        )
        db.add(SerializedUnit(
            branch_id=branch_id, item_id=uuid.UUID(item["item_id"]),
            serial_number=legacy_serial, status="IN_STOCK",
        ))
        db.commit()

    url = f"{API}/inventory/items/{item['item_id']}/available-units"
    admin_resp = ctx["c"].get(url, headers=ctx["A"])
    assert admin_resp.status_code == 200, admin_resp.text
    rows = admin_resp.json()
    assert len(rows) == 6
    for row in rows:
        for key in (
            "unit_id", "serial_number", "purchase_lot_id", "lot_date",
            "is_fifo_next", "unit_cost", "purchase_line_id",
        ):
            assert key in row
    assert [row["serial_number"] for row in rows[:2]] == old_codes
    assert {row["serial_number"] for row in rows[2:5]} == set(new_codes)
    old_rows = [row for row in rows if row["serial_number"] in old_codes]
    new_rows = [row for row in rows if row["serial_number"] in new_codes]
    assert all(row["is_fifo_next"] is True for row in old_rows)
    assert all(row["is_fifo_next"] is False for row in new_rows)
    assert all(D(str(row["unit_cost"])) == D("100") for row in old_rows)
    assert all(D(str(row["unit_cost"])) == D("200") for row in new_rows)
    legacy = next(row for row in rows if row["serial_number"] == legacy_serial)
    assert legacy["is_fifo_next"] is False
    assert legacy["purchase_lot_id"] is None
    assert legacy["lot_date"] is None
    assert legacy["unit_cost"] is None

    cashier_resp = ctx["c"].get(url, headers=ctx["C"])
    assert cashier_resp.status_code == 200, cashier_resp.text
    assert all(row.get("unit_cost") is None for row in cashier_resp.json())

    limited = ctx["c"].get(url, headers=ctx["A"], params={"limit": 2})
    assert limited.status_code == 200
    assert [row["serial_number"] for row in limited.json()] == old_codes
    maxed = ctx["c"].get(url, headers=ctx["A"], params={"limit": 500})
    assert maxed.status_code == 200

    plain = _item(ctx, ctx["cat"], tracking_method="QUANTITY_FIFO")
    not_tracked = ctx["c"].get(
        f"{API}/inventory/items/{plain['item_id']}/available-units", headers=ctx["A"],
    )
    assert not_tracked.status_code == 400, not_tracked.text
    assert "Item does not track units" in not_tracked.text

    imei_item = _item(ctx, ctx["cat"], tracking_method="IMEI")
    serial = _imei()
    assert _purchase(
        ctx, imei_item["item_id"], 1, unit_cost=77, serial_numbers=[serial],
    ).status_code == 200
    imei_resp = ctx["c"].get(
        f"{API}/inventory/items/{imei_item['item_id']}/available-units", headers=ctx["A"],
    )
    assert imei_resp.status_code == 200, imei_resp.text
    assert len(imei_resp.json()) == 1
    assert imei_resp.json()[0]["serial_number"] == serial
    assert imei_resp.json()[0]["is_fifo_next"] is True


# ---------------------------------------------------------------------------
# Part E — repair part attach/remove with specific units
# ---------------------------------------------------------------------------
def test_repair_individual_unit_attach_fifo_and_good_removal_restores(ctx):  # noqa: F811
    up = _prefix("M")
    cat = _category(ctx, unit_prefix=up)
    item = _item(ctx, cat["id"], item_kind="REPAIR", tracking_method="INDIVIDUAL_UNIT")
    assert _purchase(ctx, item["item_id"], 2, unit_cost=120).status_code == 200
    unit = _units(item["item_id"])[0]
    repair_id = _repair(ctx)

    added = _add_part(ctx, repair_id, item["item_id"], serialized_unit_id=unit["id"])
    assert added.status_code == 200, added.text
    body = added.json()
    assert body["serialized_unit_id"] == str(unit["id"])
    assert D(str(body["fifo_cost"])) == D("120")
    assert _unit_status(unit["id"]) == "ATTACHED_TO_REPAIR"
    assert _lot_remaining(unit["purchase_lot_id"]) == D("1")
    detail = ctx["c"].get(f"{API}/repairs/{repair_id}", headers=ctx["A"]).json()
    assert detail["parts"][0]["serialized_unit_id"] == str(unit["id"])

    removed = ctx["c"].post(
        f"{API}/repairs/{repair_id}/part/{body['part_id']}/remove",
        headers=ctx["A"], json={"condition": "GOOD", "reason": "wrong part"},
    )
    assert removed.status_code == 200, removed.text
    assert _unit_status(unit["id"]) == "IN_STOCK"
    assert _lot_remaining(unit["purchase_lot_id"]) == D("2")


def test_repair_non_fifo_unit_requires_override_reauth_and_audits(ctx):  # noqa: F811
    up = _prefix("N")
    cat = _category(ctx, unit_prefix=up)
    item = _item(ctx, cat["id"], item_kind="REPAIR", tracking_method="INDIVIDUAL_UNIT")
    assert _purchase(
        ctx, item["item_id"], 1, unit_cost=100, purchase_date="2026-01-05",
    ).status_code == 200
    assert _purchase(
        ctx, item["item_id"], 1, unit_cost=200, purchase_date="2026-02-05",
    ).status_code == 200
    units = _units(item["item_id"])
    new_lot_rows = _db_rows(
        "SELECT su.id FROM serialized_units su JOIN purchase_lots pl "
        "ON pl.id = su.purchase_lot_id WHERE su.item_id = :id AND pl.unit_cost = 200",
        id=item["item_id"],
    )
    new_unit_id = str(new_lot_rows[0][0])
    assert new_unit_id != str(units[0]["id"])
    repair_id = _repair(ctx)

    no_override = _add_part(ctx, repair_id, item["item_id"], serialized_unit_id=new_unit_id)
    assert no_override.status_code == 400, no_override.text
    assert "FIFO" in no_override.text

    no_reason = _add_part(
        ctx, repair_id, item["item_id"], serialized_unit_id=new_unit_id,
        admin_override=True, admin_password=PASSWORD_ADMIN,
    )
    assert no_reason.status_code == 400, no_reason.text

    non_admin = _add_part(
        ctx, repair_id, item["item_id"], serialized_unit_id=new_unit_id,
        admin_override=True, override_reason="Newer batch requested",
        headers=ctx["C"], admin_password=PASSWORD_ADMIN,
    )
    assert non_admin.status_code in (401, 403), non_admin.text

    overridden = _add_part(
        ctx, repair_id, item["item_id"], serialized_unit_id=new_unit_id,
        admin_override=True, override_reason="Newer batch requested",
        admin_password=PASSWORD_ADMIN,
    )
    assert overridden.status_code == 200, overridden.text
    body = overridden.json()
    assert D(str(body["fifo_cost"])) == D("200")
    assert _unit_status(new_unit_id) == "ATTACHED_TO_REPAIR"
    audit = next(
        a for a in _audits(repair_id) if a["action_type"] == "REPAIR_PART_UNIT_OVERRIDE"
    )
    assert audit["reason"] == "Newer batch requested"
    assert audit["after_json"]["serialized_unit_id"] == new_unit_id

    damaged = ctx["c"].post(
        f"{API}/repairs/{repair_id}/part/{body['part_id']}/remove",
        headers=ctx["A"], json={"condition": "DAMAGED", "reason": "damaged while fitting"},
    )
    assert damaged.status_code == 200, damaged.text
    assert damaged.json()["status"] == "DAMAGED_REVIEW"
    assert _unit_status(new_unit_id) == "DAMAGED"


def test_repair_unit_attach_rejects_invalid_tracking_and_unit_states(ctx):  # noqa: F811
    repair_id = _repair(ctx)

    qf = _item(ctx, ctx["cat"], item_kind="REPAIR", tracking_method="QUANTITY_FIFO")
    assert _purchase(ctx, qf["item_id"], 1, unit_cost=50).status_code == 200
    r_qf = _add_part(ctx, repair_id, qf["item_id"], serialized_unit_id=uuid.uuid4())
    assert r_qf.status_code == 400, r_qf.text

    imei_item = _item(ctx, ctx["cat"], item_kind="POS", tracking_method="IMEI")
    assert _purchase(
        ctx, imei_item["item_id"], 1, unit_cost=60, serial_numbers=[_imei()],
    ).status_code == 200
    imei_unit = _units(imei_item["item_id"])[0]
    r_imei = _add_part(
        ctx, repair_id, imei_item["item_id"], serialized_unit_id=imei_unit["id"],
    )
    assert r_imei.status_code == 400, r_imei.text
    r_imei_missing = _add_part(ctx, repair_id, imei_item["item_id"])
    assert r_imei_missing.status_code == 400, r_imei_missing.text

    up = _prefix("O")
    cat = _category(ctx, unit_prefix=up)
    iu = _item(ctx, cat["id"], item_kind="REPAIR", tracking_method="INDIVIDUAL_UNIT")
    assert _purchase(ctx, iu["item_id"], 2, unit_cost=80).status_code == 200
    units = _units(iu["item_id"])
    assert _add_part(ctx, repair_id, iu["item_id"]).status_code == 400
    assert _add_part(
        ctx, repair_id, iu["item_id"], quantity="2", serialized_unit_id=units[0]["id"],
    ).status_code == 400

    other = _item(ctx, cat["id"], item_kind="REPAIR", tracking_method="INDIVIDUAL_UNIT")
    assert _purchase(ctx, other["item_id"], 1, unit_cost=90).status_code == 200
    other_unit = _units(other["item_id"])[0]
    assert _add_part(
        ctx, repair_id, iu["item_id"], serialized_unit_id=other_unit["id"],
    ).status_code == 400

    _ensure_day(ctx)
    sellable = _item(ctx, cat["id"], item_kind="POS", tracking_method="INDIVIDUAL_UNIT")
    assert _purchase(ctx, sellable["item_id"], 1, unit_cost=95).status_code == 200
    sold_unit = _units(sellable["item_id"])[0]
    sale = _sale(ctx, ctx["A"], sellable["item_id"], 500, serialized_unit_id=sold_unit["id"])
    assert sale.status_code == 200, sale.text
    assert _unit_status(sold_unit["id"]) == "SOLD"
    r_sold = _add_part(
        ctx, repair_id, sellable["item_id"], serialized_unit_id=sold_unit["id"],
    )
    assert r_sold.status_code == 400, r_sold.text


# ---------------------------------------------------------------------------
# Sales runtime rules
# ---------------------------------------------------------------------------
def test_sales_tracking_method_rules_and_preferred_unit_cost(ctx):  # noqa: F811
    _ensure_day(ctx)
    qf = _item(ctx, ctx["cat"], tracking_method="QUANTITY_FIFO")
    assert _purchase(ctx, qf["item_id"], 2, unit_cost=100).status_code == 200
    rejected = _sale(ctx, ctx["C"], qf["item_id"], 200, serialized_unit_id=uuid.uuid4())
    assert rejected.status_code == 400, rejected.text

    up = _prefix("P")
    cat = _category(ctx, unit_prefix=up)
    iu = _item(ctx, cat["id"], item_kind="POS", tracking_method="INDIVIDUAL_UNIT")
    assert _purchase(
        ctx, iu["item_id"], 1, unit_cost=100, purchase_date="2026-01-05",
    ).status_code == 200
    assert _purchase(
        ctx, iu["item_id"], 1, unit_cost=300, purchase_date="2026-02-05",
    ).status_code == 200
    unit_rows = _db_rows(
        "SELECT su.id, su.serial_number, pl.unit_cost FROM serialized_units su "
        "JOIN purchase_lots pl ON pl.id = su.purchase_lot_id "
        "WHERE su.item_id = :id ORDER BY pl.lot_date",
        id=iu["item_id"],
    )
    old_unit_id, new_unit_id = str(unit_rows[0][0]), str(unit_rows[1][0])

    missing = _sale(ctx, ctx["A"], iu["item_id"], 500)
    assert missing.status_code == 400, missing.text
    assert "serialized unit is required" in missing.text.lower()

    sold = _sale(ctx, ctx["A"], iu["item_id"], 500, serialized_unit_id=new_unit_id)
    assert sold.status_code == 200, sold.text
    assert D(str(sold.json()["total_cost"])) == D("300")
    assert _unit_status(new_unit_id) == "SOLD"
    assert _unit_status(old_unit_id) == "IN_STOCK"


# ---------------------------------------------------------------------------
# Migration 0069 schema + backfill logic
# ---------------------------------------------------------------------------
def test_migration_0069_schema_constraints_and_backfill_logic(ctx):  # noqa: F811
    migration = (
        Path(__file__).parents[1] / "alembic" / "versions" / "0069_chunk6b_unit_tracking.py"
    ).read_text(encoding="utf-8")
    assert migration.count("UPDATE items") == 1
    assert "FROM item_types" in migration
    assert "items.item_kind = 'POS'" in migration
    assert "item_types.is_serialized = TRUE" in migration
    assert "items.tracking_method = 'QUANTITY_FIFO'" in migration
    assert "DROP CONSTRAINT repair_parts_serialized_unit_id_fkey" in migration

    cat_cols = _db_rows(
        "SELECT column_name, data_type, character_maximum_length, is_nullable "
        "FROM information_schema.columns WHERE table_name = 'categories' "
        "AND column_name IN ('code_prefix', 'unit_prefix') ORDER BY column_name"
    )
    assert len(cat_cols) == 2
    assert all(row[1] == "character varying" and row[2] == 10 and row[3] == "YES" for row in cat_cols)

    tracking = _db_rows(
        "SELECT data_type, character_maximum_length, is_nullable, column_default "
        "FROM information_schema.columns WHERE table_name = 'items' AND column_name = 'tracking_method'"
    )[0]
    assert tracking[0] == "character varying"
    assert tracking[1] == 30
    assert tracking[2] == "NO"
    assert "QUANTITY_FIFO" in (tracking[3] or "")

    rp_col = _db_rows(
        "SELECT data_type, is_nullable FROM information_schema.columns "
        "WHERE table_name = 'repair_parts' AND column_name = 'serialized_unit_id'"
    )[0]
    assert rp_col[0] == "uuid" and rp_col[1] == "YES"

    constraints = {
        row[0]: row[1] for row in _db_rows(
            "SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint "
            "WHERE conname IN ('ck_items_tracking_method', 'repair_parts_serialized_unit_id_fkey')"
        )
    }
    ck = constraints["ck_items_tracking_method"]
    assert all(method in ck for method in ("QUANTITY_FIFO", "INDIVIDUAL_UNIT", "IMEI"))
    fk = constraints["repair_parts_serialized_unit_id_fkey"]
    assert "REFERENCES serialized_units(id)" in fk
    assert "ON DELETE RESTRICT" in fk

    versions = [row[0] for row in _db_rows("SELECT version_num FROM alembic_version")]
    # Later additive migrations (Chunk 7a = 0070) advance the head; 0069's
    # schema changes above must still be present.
    assert versions and any(v >= "0069_chunk6b_unit_tracking" for v in versions)

    tag = _tag()
    item_type = ctx["c"].post(f"{API}/items/item-types", headers=ctx["A"], json={
        "code": f"BF{tag[:6]}", "name": f"Backfill Type {tag}",
        "is_serialized": True, "category_id": ctx["cat"],
    })
    assert item_type.status_code == 200, item_type.text
    item = _item(
        ctx, ctx["cat"], item_type_id=item_type.json()["id"], tracking_method="QUANTITY_FIFO",
    )
    assert item["tracking_method"] == "QUANTITY_FIFO"
    engine = create_engine(settings.database_url)
    with engine.connect() as conn:
        trans = conn.begin()
        try:
            conn.execute(
                text("UPDATE items SET tracking_method = 'QUANTITY_FIFO' WHERE id = :id"),
                {"id": item["item_id"]},
            )
            conn.execute(text("""
                UPDATE items
                   SET tracking_method = 'IMEI'
                  FROM item_types
                 WHERE items.item_type_id = item_types.id
                   AND items.item_type_id IS NOT NULL
                   AND items.item_kind = 'POS'
                   AND item_types.is_serialized = TRUE
                   AND items.tracking_method = 'QUANTITY_FIFO'
                   AND items.id = :id
            """), {"id": item["item_id"]})
            value = conn.execute(
                text("SELECT tracking_method FROM items WHERE id = :id"),
                {"id": item["item_id"]},
            ).scalar_one()
            assert value == "IMEI"
        finally:
            trans.rollback()
