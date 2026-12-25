"""Chunk 16i backend tests covering Fixes 2, 3, 4, 5, 7 and 8."""
from __future__ import annotations

import uuid
from datetime import date, timedelta
from decimal import Decimal

import pytest

from app.services.warranty_calculator import warranty_status
from tests.test_e2e_requirements import _db_available, ctx  # noqa: F401

pytestmark = pytest.mark.skipif(not _db_available(), reason="PostgreSQL is not reachable")


def _tag() -> str:
    return uuid.uuid4().hex[:8]


def _today() -> date:
    return date.today()


# --- Fix 4: Warranty NONE vs CHECKING ONLY ---
def test_warranty_status_distinguishes_none_vs_checking_only():
    today = _today()
    assert warranty_status(today, None, today, warranty_type="NONE") == "NONE"
    assert warranty_status(today, None, today, warranty_type="NO WARRANTY") == "NONE"
    # Chunk 16o Fix 3: CHECKING ONLY is ACTIVE for 7 days then EXPIRED
    assert warranty_status(today, None, today, warranty_type="CHECKING ONLY") == "ACTIVE"
    assert warranty_status(today, None, today + timedelta(days=7), warranty_type="CHECKING ONLY") == "ACTIVE"
    assert warranty_status(today, None, today + timedelta(days=8), warranty_type="CHECKING ONLY") == "EXPIRED"
    assert warranty_status(today, None, today) == "ACTIVE"
    assert warranty_status(today, today + timedelta(days=30), today, warranty_type="DAYS") == "ACTIVE"
    assert warranty_status(today - timedelta(days=10), today - timedelta(days=1), today, warranty_type="DAYS") == "EXPIRED"


# --- Fix 2: Repairs workflow (notify, unrepairable, timeline) ---
def test_repair_notify_unrepairable_and_timeline(ctx):
    c, A = ctx["c"], ctx["A"]
    cr = c.post("/api/v1/repairs", headers=A, json={
        "device_brand": "Samsung",
        "model": f"A06-{_tag()}",
        "customer_name": "Boss Test",
        "contact_no": "0771234567",
        "reported_fault": "No display",
        "idempotency_key": f"rep-16i-{_tag()}",
    })
    assert cr.status_code == 200, cr.text
    rid = cr.json()["repair_id"]

    d0 = c.get(f"/api/v1/repairs/{rid}", headers=A).json()
    # Mark READY directly from RECEIVED
    sr = c.post(f"/api/v1/repairs/{rid}/status", headers=A, json={"status": "READY", "version": d0["version"]})
    assert sr.status_code == 200, sr.text

    d1 = c.get(f"/api/v1/repairs/{rid}", headers=A).json()
    nr = c.post(f"/api/v1/repairs/{rid}/notify?version={d1['version']}", headers=A)
    assert nr.status_code == 200, nr.text
    assert nr.json()["customer_notified_at"] is not None

    d2 = c.get(f"/api/v1/repairs/{rid}", headers=A).json()
    ur = c.post(f"/api/v1/repairs/{rid}/unrepairable", headers=A, json={
        "version": d2["version"],
        "reason": "Motherboard IC damaged beyond repair",
    })
    assert ur.status_code == 200, ur.text
    assert ur.json()["status"] == "RETURNED TO CUSTOMER"
    assert ur.json()["return_reason"] == "Motherboard IC damaged beyond repair"

    d3 = c.get(f"/api/v1/repairs/{rid}", headers=A).json()
    assert Decimal(str(d3["final_amount"])) == Decimal("0")

    tl = c.get(f"/api/v1/repairs/{rid}/timeline", headers=A)
    assert tl.status_code == 200, tl.text
    types = [e["type"] for e in tl.json()]
    assert "RECEIVED" in types
    assert "REPAIR_STATUS_CHANGED" in types
    assert "REPAIR_CUSTOMER_NOTIFIED" in types
    assert "REPAIR_RETURNED_UNREPAIRABLE" in types


# --- Fix 3: Repair item quality_description, is_primary compat, compat search ---
def test_repair_item_primary_compat_and_search(ctx):
    c, A = ctx["c"], ctx["A"]
    tag = _tag().upper()
    cat = c.post("/api/v1/items/categories", headers=A, json={
        "name": f"DISPLAY-{tag}",
        "category_kind": "REPAIR",
    })
    assert cat.status_code == 200, cat.text
    cat_id = cat.json()["id"]

    b1 = c.post("/api/v1/brands", headers=A, json={"name": f"SAMSUNG-{tag}"}).json()
    m1 = c.post("/api/v1/phone-models", headers=A, json={"brand_id": b1["id"], "name": f"A06-{tag}"}).json()
    m2 = c.post("/api/v1/phone-models", headers=A, json={"brand_id": b1["id"], "name": f"A05-{tag}"}).json()

    created = c.post("/api/v1/items", headers=A, json={
        "description": f"CUSTOM DISP {tag}",
        "quality_description": "COTEL",
        "category_id": cat_id,
        "item_kind": "REPAIR",
        "compatibility_mode": "MULTIPLE_MODELS",
        "item_compatibility": [
            {"brand_id": b1["id"], "model_id": m2["id"], "is_primary": False},
            {"brand_id": b1["id"], "model_id": m1["id"], "is_primary": True},
        ],
    })
    assert created.status_code == 200, created.text
    data = created.json()
    assert data["quality_description"] == "COTEL"
    assert len(data["item_compatibility"]) == 2
    assert data["item_compatibility"][0]["is_primary"] is True
    assert data["item_compatibility"][0]["model_id"] == m1["id"]

    # Search by full brand + model phrase and by model token alone in BOTH endpoints
    for q in (f"SAMSUNG-{tag} A06-{tag}", f"A06-{tag}", f"A05-{tag}"):
        s1 = c.get(f"/api/v1/inventory/items/search?q={q}&kind=REPAIR", headers=A)
        assert s1.status_code == 200, s1.text
        ids1 = [x["item_id"] for x in s1.json()]
        assert data["item_id"] in ids1, f"Expected item in /inventory/items/search for q={q}"
        hit = next(x for x in s1.json() if x["item_id"] == data["item_id"])
        assert len(hit["item_compatibility"]) == 2

        s2 = c.get(f"/api/v1/items/admin-list?q={q}&kind=REPAIR", headers=A)
        assert s2.status_code == 200, s2.text
        ids2 = [x["item_id"] for x in s2.json()]
        assert data["item_id"] in ids2, f"Expected item in /items/admin-list for q={q}"


# --- Fix 5: Negative stock false warning on PURCHASE_PENDING ---
def test_negative_stock_warning_only_when_actual_stock_negative(ctx):
    c, A, K = ctx["c"], ctx["A"], ctx["C"]
    tag = _tag()
    item = c.post("/api/v1/items", headers=A, json={
        "description": f"NEGCHK-{tag}",
        "category_id": ctx["cat"],
        "item_kind": "POS",
        "master_sale_price": "100.00",
    }).json()
    item_id = item["item_id"]

    # Cashier purchase creates PURCHASE_PENDING movement WITHOUT a FIFO lot.
    pur = c.post("/api/v1/purchases", headers=K, json={
        "purchase_date": str(_today()),
        "reference_no": f"PEND-{tag}",
        "lines": [{"item_id": item_id, "quantity": "5"}],
        "idempotency_key": f"pur-16i-{tag}",
    })
    assert pur.status_code == 200, pur.text

    # Selling 2 units (on-hand becomes +3): MUST NOT warn about negative stock.
    s_ok = c.post("/api/v1/sales", headers=A, json={
        "lines": [{"item_id": item_id, "quantity": "2", "unit_price": "100.00", "discount": "0"}],
        "payments": [{"method": "CASH", "amount": "200.00"}],
        "credit_sale": False,
        "document_type": "SYSTEM_PRINTED",
        "idempotency_key": f"sale-ok-16i-{tag}",
    })
    assert s_ok.status_code == 200, s_ok.text
    assert s_ok.json()["negative_stock"] is False

    # Selling 10 more units (on-hand becomes -7): MUST warn about negative stock.
    s_neg = c.post("/api/v1/sales", headers=A, json={
        "lines": [{"item_id": item_id, "quantity": "10", "unit_price": "100.00", "discount": "0"}],
        "payments": [{"method": "CASH", "amount": "1000.00"}],
        "credit_sale": False,
        "document_type": "SYSTEM_PRINTED",
        "idempotency_key": f"sale-neg-16i-{tag}",
    })
    assert s_neg.status_code == 200, s_neg.text
    assert s_neg.json()["negative_stock"] is True


# --- Fix 7: Targets per-user + WEEKLY/YEARLY + CRUD + cashier scoping ---
def test_targets_per_user_periods_and_scoping(ctx):
    c, A, K = ctx["c"], ctx["A"], ctx["C"]
    me_cashier = c.get("/api/v1/auth/me", headers=K).json()
    cashier_id = me_cashier["user_id"]
    today = _today()

    # Create branch-wide WEEKLY target
    t_branch = c.post("/api/v1/admin/targets", headers=A, json={
        "target_type": "BILLS_COUNT",
        "target_value": "20",
        "period_type": "WEEKLY",
        "period_start": str(today),
        "period_end": str(today + timedelta(days=6)),
    })
    assert t_branch.status_code == 200, t_branch.text
    tb_id = t_branch.json()["target_id"]

    # Create cashier-specific YEARLY target
    t_user = c.post("/api/v1/admin/targets", headers=A, json={
        "user_id": cashier_id,
        "target_type": "SALES_AMOUNT",
        "target_value": "500000",
        "period_type": "YEARLY",
        "period_start": str(today),
        "period_end": str(today + timedelta(days=364)),
    })
    assert t_user.status_code == 200, t_user.text
    tu_id = t_user.json()["target_id"]

    # Create admin-only target (cashier MUST NOT see this)
    me_admin = c.get("/api/v1/auth/me", headers=A).json()
    t_admin = c.post("/api/v1/admin/targets", headers=A, json={
        "user_id": me_admin["user_id"],
        "target_type": "SALES_AMOUNT",
        "target_value": "999999",
        "period_type": "MONTHLY",
        "period_start": str(today),
        "period_end": str(today + timedelta(days=29)),
    })
    assert t_admin.status_code == 200, t_admin.text
    ta_id = t_admin.json()["target_id"]

    # Cashier sees branch-wide + own target, NOT admin's target
    prog_k = c.post("/api/v1/reports/target-progress", headers=K, json={
        "start": str(today),
        "end": str(today),
    })
    assert prog_k.status_code == 200, prog_k.text
    k_ids = {x["target_id"] for x in prog_k.json()}
    assert tb_id in k_ids
    assert tu_id in k_ids
    assert ta_id not in k_ids

    # Update & Delete cleanup
    upd = c.put(f"/api/v1/admin/targets/{tb_id}", headers=A, json={
        "target_type": "BILLS_COUNT",
        "target_value": "25",
        "period_type": "WEEKLY",
        "period_start": str(today),
        "period_end": str(today + timedelta(days=6)),
    })
    assert upd.status_code == 200, upd.text
    for tid in (tb_id, tu_id, ta_id):
        dl = c.delete(f"/api/v1/admin/targets/{tid}", headers=A)
        assert dl.status_code == 200, dl.text


# --- Fix 8: PURCHASE_SUPPLIER_VIEW & ITEM_WARRANTY_MANAGE permissions ---
def test_new_permissions_seeded_and_enforced(ctx):
    c, A, K = ctx["c"], ctx["A"], ctx["C"]
    perms_resp = c.get("/api/v1/admin/permissions", headers=A)
    assert perms_resp.status_code == 200, perms_resp.text
    codes = {p["code"] for p in perms_resp.json()}
    assert "PURCHASE_SUPPLIER_VIEW" in codes
    assert "ITEM_WARRANTY_MANAGE" in codes

    # Cashier without PURCHASE_SUPPLIER_VIEW cannot read /admin/suppliers
    assert c.get("/api/v1/admin/suppliers", headers=K).status_code == 403

    # Cashier without ITEM_WARRANTY_MANAGE cannot PUT /items/{id}/warranty-default
    item = c.post("/api/v1/items", headers=A, json={
        "description": f"WPERM-{_tag()}",
        "category_id": ctx["cat"],
        "item_kind": "POS",
        "master_sale_price": "50.00",
    }).json()
    w_resp = c.put(f"/api/v1/items/{item['item_id']}/warranty-default", headers=K, json={
        "warranty_type": "DAYS",
        "duration_value": 30,
    })
    assert w_resp.status_code == 403, w_resp.text
