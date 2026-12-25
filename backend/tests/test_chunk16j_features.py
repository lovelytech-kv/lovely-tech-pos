"""Chunk 16j tests covering Fixes 1, 2, 3, 4 and 5."""
from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal

import pytest

from tests.test_e2e_requirements import PASSWORD_ADMIN, _db_available, ctx  # noqa: F401

pytestmark = pytest.mark.skipif(not _db_available(), reason="PostgreSQL is not reachable")

API = "/api/v1"


def _tag() -> str:
    return uuid.uuid4().hex[:8].upper()


def _create_imei_item(ctx, tag: str) -> dict:
    cat = ctx["c"].post(f"{API}/items/categories", headers=ctx["A"], json={
        "name": f"PHONES-16J-{tag}",
        "category_kind": "POS",
    })
    assert cat.status_code == 200, cat.text
    t = ctx["c"].post(f"{API}/items/item-types", headers=ctx["A"], json={
        "code": f"phone_{tag.lower()}",
        "name": f"Phone {tag}",
        "is_serialized": True,
        "category_id": cat.json()["id"],
    })
    assert t.status_code == 200, t.text
    item = ctx["c"].post(f"{API}/items", headers=ctx["A"], json={
        "description": f"IMEI Phone 16J {tag}",
        "category_id": cat.json()["id"],
        "item_type_id": t.json()["id"],
        "item_kind": "POS",
        "tracking_method": "IMEI",
        "master_sale_price": "50000.00",
    })
    assert item.status_code == 200, item.text
    return item.json()


# --- Fix 1 & Fix 2: Multiple IMEI lines on one invoice + serials in history/detail ---
def test_purchase_five_imei_lines_same_item_and_history_serials(ctx):
    c, A = ctx["c"], ctx["A"]
    tag = _tag()
    item = _create_imei_item(ctx, tag)
    item_id = item["item_id"]
    imeis = [f"3599{tag}{i:03d}" for i in range(1, 6)]

    # Purchase 5 IMEI phones of the same item as 5 separate lines on one invoice.
    resp = c.post(f"{API}/purchases", headers=A, json={
        "purchase_date": str(date.today()),
        "reference_no": f"INV-16J-{tag}",
        "lines": [
            {
                "item_id": item_id,
                "quantity": "1",
                "unit_cost": str(30000 + idx * 100),
                "serial_numbers": [serial],
            }
            for idx, serial in enumerate(imeis)
        ],
        "idempotency_key": f"pur-16j-5-{tag}",
    })
    assert resp.status_code == 200, resp.text
    assert resp.json()["line_count"] == 5
    pid = resp.json()["purchase_id"]

    # Stock must be 5 and all 5 serialized units must exist as IN_STOCK.
    units = c.get(f"{API}/inventory/serialized/search?q=3599{tag}&item_id={item_id}", headers=A)
    assert units.status_code == 200, units.text
    found_serials = {u["serial_number"] for u in units.json()}
    assert found_serials == set(imeis)
    assert all(u["status"] == "IN_STOCK" for u in units.json())

    # Purchase summary list includes serial_numbers and is searchable by IMEI.
    summary_list = c.get(f"{API}/purchases?q={imeis[2]}", headers=A)
    assert summary_list.status_code == 200, summary_list.text
    hit = next((p for p in summary_list.json() if p["purchase_id"] == pid), None)
    assert hit is not None
    assert set(hit["serial_numbers"]) == set(imeis)
    assert hit["line_count"] == 5
    assert Decimal(str(hit["total_quantity"])) == Decimal("5")

    # Purchase detail includes tracking_method and per-line serial_numbers.
    detail = c.get(f"{API}/purchases/{pid}", headers=A)
    assert detail.status_code == 200, detail.text
    lines = detail.json()["lines"]
    assert len(lines) == 5
    line_serials = []
    for line in lines:
        assert line["tracking_method"] == "IMEI"
        assert len(line["serial_numbers"]) == 1
        line_serials.extend(line["serial_numbers"])
    assert set(line_serials) == set(imeis)

    # /purchases/history also exposes serial_numbers.
    hist = c.get(f"{API}/purchases/history", headers=A)
    assert hist.status_code == 200, hist.text
    hist_lines = [r for r in hist.json() if r["purchase_id"] == pid]
    assert len(hist_lines) == 5
    assert {s for r in hist_lines for s in r["serial_numbers"]} == set(imeis)

    # Duplicate IMEI across two lines on the same invoice is rejected.
    dup_resp = c.post(f"{API}/purchases", headers=A, json={
        "purchase_date": str(date.today()),
        "reference_no": f"INV-16J-DUP-{tag}",
        "lines": [
            {"item_id": item_id, "quantity": "1", "serial_numbers": [f"9988{tag}01"]},
            {"item_id": item_id, "quantity": "1", "serial_numbers": [f"9988{tag}01"]},
        ],
        "idempotency_key": f"pur-16j-dup-{tag}",
    })
    assert dup_resp.status_code == 400
    assert "more than once" in dup_resp.json()["detail"].lower()


# --- Fix 3: Strict category separation across list/masters/filter endpoints ---
def test_category_kind_strict_filtering_and_explicit_flag(ctx):
    c, A = ctx["c"], ctx["A"]
    tag = _tag()
    pos_cat = c.post(f"{API}/items/categories", headers=A, json={"name": f"16J-POS-{tag}", "category_kind": "POS"}).json()
    rep_cat = c.post(f"{API}/items/categories", headers=A, json={"name": f"16J-REP-{tag}", "category_kind": "REPAIR"}).json()
    con_cat = c.post(f"{API}/items/categories", headers=A, json={"name": f"16J-CON-{tag}", "category_kind": "CONSUMABLE"}).json()
    leg_cat = c.post(f"{API}/items/categories", headers=A, json={"name": f"16J-LEG-{tag}"}).json()

    assert leg_cat["category_kind_explicit"] is False
    assert pos_cat["category_kind_explicit"] is True

    # /items/categories exposes category_kind_explicit and filters strictly by kind=POS.
    pos_cats = c.get(f"{API}/items/categories?kind=POS", headers=A)
    assert pos_cats.status_code == 200, pos_cats.text
    pos_ids = {x["id"]: x for x in pos_cats.json()}
    assert pos_cat["id"] in pos_ids
    assert pos_ids[pos_cat["id"]]["category_kind_explicit"] is True
    assert leg_cat["id"] in pos_ids
    assert pos_ids[leg_cat["id"]]["category_kind_explicit"] is False
    assert rep_cat["id"] not in pos_ids
    assert con_cat["id"] not in pos_ids

    # /items/masters?kind=REPAIR&include_legacy=false returns only REPAIR categories.
    rep_strict = c.get(f"{API}/items/masters?kind=REPAIR&include_legacy=false", headers=A).json()
    rep_strict_ids = {x["id"] for x in rep_strict["categories"]}
    assert rep_cat["id"] in rep_strict_ids
    assert pos_cat["id"] not in rep_strict_ids
    assert con_cat["id"] not in rep_strict_ids
    assert leg_cat["id"] not in rep_strict_ids

    # /items/masters?kind=REPAIR (default include_legacy=true) includes legacy implicit POS categories.
    rep_legacy = c.get(f"{API}/items/masters?kind=REPAIR", headers=A).json()
    rep_legacy_ids = {x["id"] for x in rep_legacy["categories"]}
    assert rep_cat["id"] in rep_legacy_ids
    assert leg_cat["id"] in rep_legacy_ids
    assert pos_cat["id"] not in rep_legacy_ids
    assert con_cat["id"] not in rep_legacy_ids

    # Create a REPAIR item inside rep_cat and confirm wrong-kind category filters return [].
    rep_item = c.post(f"{API}/items", headers=A, json={
        "description": f"16J Display {tag}",
        "category_id": rep_cat["id"],
        "item_kind": "REPAIR",
        "compatibility_mode": "UNIVERSAL",
    })
    assert rep_item.status_code == 200, rep_item.text

    admin_mismatch = c.get(f"{API}/items/admin-list?kind=POS&category_id={rep_cat['id']}", headers=A)
    assert admin_mismatch.status_code == 200
    assert admin_mismatch.json() == []

    search_mismatch = c.get(f"{API}/inventory/items/search?kind=POS&category_id={rep_cat['id']}", headers=A)
    assert search_mismatch.status_code == 200
    assert search_mismatch.json() == []


# --- Fix 5: Verify cashier permission toggle round-trip (supplier + warranty) ---
def test_cashier_supplier_and_warranty_permission_toggle_flow(ctx):
    c, A = ctx["c"], ctx["A"]
    tag = _tag()

    # Create a dedicated cashier user for this test.
    username = f"cashier_16j_{tag.lower()}"
    pw = "TestPass!16j"
    created = c.post(
        f"{API}/admin/users",
        headers=A,
        params={"admin_password": PASSWORD_ADMIN},
        json={
            "username": username,
            "display_name": f"Cashier 16J {tag}",
            "password": pw,
            "role": "CASHIER",
            "must_change_password": False,
        },
    )
    assert created.status_code == 200, created.text
    uid = created.json()["user_id"]
    ver = created.json()["version"]

    # Create a supplier and POS item.
    sup = c.post(f"{API}/admin/suppliers", headers=A, json={"name": f"Sup 16J {tag}"})
    assert sup.status_code == 200, sup.text
    sup_id = sup.json()["supplier_id"]

    item = c.post(f"{API}/items", headers=A, json={
        "description": f"16J Toggle Item {tag}",
        "category_id": ctx["cat"],
        "item_kind": "POS",
        "master_sale_price": "250.00",
    })
    assert item.status_code == 200, item.text
    item_id = item.json()["item_id"]

    def _login():
        r = c.post(f"{API}/auth/login", json={"username": username, "password": pw})
        assert r.status_code == 200, r.text
        return {"Authorization": f"Bearer {r.json()['access_token']}"}

    def _admin_pw():
        # Reuse admin credentials from ctx setup via env/fallback
        return ctx.get("admin_password") or "admin123"

    # Without override: blocked from suppliers and warranty-default.
    hdr = _login()
    sup_403 = c.get(f"{API}/admin/suppliers", headers=hdr)
    assert sup_403.status_code == 403
    assert "PURCHASE_SUPPLIER_VIEW" in sup_403.text
    w_403 = c.put(f"{API}/items/{item_id}/warranty-default", headers=hdr, json={
        "warranty_type": "DAYS", "duration_value": 14,
    })
    assert w_403.status_code == 403
    assert "ITEM_WARRANTY_MANAGE" in w_403.text

    # Grant PURCHASE_SUPPLIER_VIEW + ITEM_WARRANTY_MANAGE + PURCHASE_ENTRY + STOCK_VIEW via override.
    admin_pw = PASSWORD_ADMIN

    grant = c.put(
        f"{API}/admin/users/{uid}/permissions",
        headers=A,
        params={"admin_password": admin_pw},
        json={
            "version": ver,
            "override_permissions": [
                "PURCHASE_ENTRY",
                "STOCK_VIEW",
                "PURCHASE_SUPPLIER_VIEW",
                "ITEM_WARRANTY_MANAGE",
            ],
        },
    )
    assert grant.status_code == 200, grant.text
    ver = grant.json()["version"]

    # Chunk 13a: old token must be invalidated immediately.
    assert c.get(f"{API}/auth/me", headers=hdr).status_code == 401

    # Re-login: both permissions active and enforced.
    hdr2 = _login()
    assert c.get(f"{API}/admin/suppliers", headers=hdr2).status_code == 200
    pur_with = c.post(f"{API}/purchases", headers=hdr2, json={
        "purchase_date": str(date.today()),
        "reference_no": f"SUP-OK-{tag}",
        "supplier_id": sup_id,
        "lines": [{"item_id": item_id, "quantity": "1"}],
        "idempotency_key": f"sup-ok-{tag}",
    })
    assert pur_with.status_code == 200, pur_with.text
    listed_with = c.get(f"{API}/purchases?q=SUP-OK-{tag}", headers=hdr2).json()
    assert listed_with[0]["supplier_id"] == sup_id
    assert listed_with[0]["supplier_name"] == f"Sup 16J {tag}"
    assert c.put(f"{API}/items/{item_id}/warranty-default", headers=hdr2, json={
        "warranty_type": "DAYS", "duration_value": 30,
    }).status_code == 200

    # Revoke back to role defaults (None).
    revoke = c.put(
        f"{API}/admin/users/{uid}/permissions",
        headers=A,
        params={"admin_password": admin_pw},
        json={"version": ver, "override_permissions": None},
    )
    assert revoke.status_code == 200, revoke.text
    assert c.get(f"{API}/auth/me", headers=hdr2).status_code == 401

    hdr3 = _login()
    sup_403_after = c.get(f"{API}/admin/suppliers", headers=hdr3)
    assert sup_403_after.status_code == 403
    assert "PURCHASE_SUPPLIER_VIEW" in sup_403_after.text
    listed_without = c.get(f"{API}/purchases?q=SUP-OK-{tag}", headers=hdr3).json()
    assert listed_without[0]["supplier_id"] is None
    assert listed_without[0]["supplier_name"] is None
    w_403_after = c.put(f"{API}/items/{item_id}/warranty-default", headers=hdr3, json={
        "warranty_type": "DAYS", "duration_value": 60,
    })
    assert w_403_after.status_code == 403
    assert "ITEM_WARRANTY_MANAGE" in w_403_after.text
