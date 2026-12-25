"""Backend integration tests for Chunk 16l (invoice ref, handover warranty, returned handover, phone normalization, customer profile, repair warranties, search/pagination, outstanding alignment)."""
from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal as D

import pytest

from app.core.phone import format_phone_display, normalize_phone
from tests.test_e2e_requirements import (  # noqa: F401
    _db_available,
    _ensure_day,
    _new_item,
    _purchase,
    _sale,
    ctx,
)

pytestmark = pytest.mark.skipif(not _db_available(), reason="PostgreSQL is not reachable")


def test_phone_normalizer_and_display_formatter():
    assert normalize_phone("077 029 0008") == "+94770290008"
    assert normalize_phone("077-029-0008") == "+94770290008"
    assert normalize_phone("+94 77 029 0008") == "+94770290008"
    assert normalize_phone("94770290008") == "+94770290008"
    assert normalize_phone("0112345678") == "+94112345678"
    assert normalize_phone("770290008") == "+94770290008"
    assert normalize_phone("12345") == "12345"
    assert normalize_phone("   ") is None
    assert normalize_phone(None) is None

    assert format_phone_display("0770290008") == "077 029 0008"
    assert format_phone_display("+94770290008") == "077 029 0008"
    assert format_phone_display("077 029 0008") == "077 029 0008"
    assert format_phone_display("0112345678") == "011 234 5678"
    assert format_phone_display("12345") == "12345"


def test_repair_invoice_ref_duplicate_check_and_search(ctx):
    c = ctx["c"]
    ref = f"MREF-{uuid.uuid4().hex[:8].upper()}"
    r1 = c.post("/api/v1/repairs", headers=ctx["C"], json={
        "device_brand": "Samsung",
        "model": "A54",
        "reported_fault": "Charging issue",
        "repair_invoice_ref": f"  {ref}  ",
        "contact_no": "077 029 0008",
    })
    assert r1.status_code == 200, r1.text
    rid = r1.json()["repair_id"]

    # Duplicate check is case-insensitive & trimmed
    dup = c.post("/api/v1/repairs", headers=ctx["C"], json={
        "device_brand": "Oppo",
        "model": "A5",
        "reported_fault": "Speaker",
        "repair_invoice_ref": ref.lower(),
    })
    assert dup.status_code == 400
    assert "already used" in dup.text.lower()

    # Detail returns invoice ref + normalized phone
    detail = c.get(f"/api/v1/repairs/{rid}", headers=ctx["C"]).json()
    assert detail["repair_invoice_ref"] == ref
    assert detail["contact_no_normalized"] == "+94770290008"

    # Server-side list search matches invoice ref & normalized phone
    lst = c.get(f"/api/v1/repairs?q={ref.lower()}&paginated=true", headers=ctx["C"]).json()
    assert lst["total"] >= 1
    assert any(row["repair_id"] == rid and row["repair_invoice_ref"] == ref for row in lst["items"])

    by_phone = c.get("/api/v1/repairs?q=%2B94770290008&paginated=true", headers=ctx["C"]).json()
    assert any(row["repair_id"] == rid for row in by_phone["items"])

    # Document search matches manual repair invoice ref
    docs = c.get(f"/api/v1/documents/search?q={ref}", headers=ctx["C"]).json()
    assert any(d["document_type"] == "REPAIR" and d["document_id"] == rid for d in docs)


def test_repair_warranty_created_at_handover_not_finalize_and_listed(ctx):
    c = ctx["c"]
    _ensure_day(ctx)
    ref = f"HREF-{uuid.uuid4().hex[:8].upper()}"
    created = c.post("/api/v1/repairs", headers=ctx["C"], json={
        "device_brand": "Apple",
        "model": "iPhone 14",
        "reported_fault": "Battery",
        "repair_invoice_ref": ref,
        "warranty_period": "90 DAYS",
        "contact_no": "0771234567",
    })
    assert created.status_code == 200, created.text
    rid = created.json()["repair_id"]

    # Finalize amount should NOT create RepairWarranty anymore
    d = c.get(f"/api/v1/repairs/{rid}", headers=ctx["C"]).json()
    fin = c.post(f"/api/v1/repairs/{rid}/finalize", headers=ctx["C"], json={
        "version": d["version"],
        "final_amount": "3500",
        "labour_amount": "3500",
    })
    assert fin.status_code == 200, fin.text
    assert c.get(f"/api/v1/repairs/{rid}/warranty", headers=ctx["C"]).status_code == 404

    # Move to READY, pay, then deliver with warranty
    d = c.get(f"/api/v1/repairs/{rid}", headers=ctx["C"]).json()
    assert c.post(f"/api/v1/repairs/{rid}/status", headers=ctx["C"], json={"status": "READY", "version": d["version"]}).status_code == 200
    pay = c.post(f"/api/v1/repairs/{rid}/payment", headers=ctx["C"], json={
        "method": "CASH", "amount": "3500", "idempotency_key": uuid.uuid4().hex,
    })
    assert pay.status_code == 200, pay.text
    d = c.get(f"/api/v1/repairs/{rid}", headers=ctx["C"]).json()
    handover_date = date.today().isoformat()
    deliv = c.post(f"/api/v1/repairs/{rid}/deliver?version={d['version']}", headers=ctx["C"], json={
        "hand_over_date": handover_date,
        "warranty_period": "90 DAYS",
    })
    assert deliv.status_code == 200, deliv.text
    assert deliv.json()["status"] == "DELIVERED"
    assert deliv.json()["warranty_period"] == "90 DAYS"

    rw = c.get(f"/api/v1/repairs/{rid}/warranty", headers=ctx["C"])
    assert rw.status_code == 200, rw.text
    assert rw.json()["start_date"] == handover_date
    assert rw.json()["warranty_period"] == "90 DAYS"
    assert rw.json()["status"] == "ACTIVE"

    # GET /repairs/warranties returns it and supports search
    rw_list = c.get(f"/api/v1/repairs/warranties?q={ref}", headers=ctx["C"])
    assert rw_list.status_code == 200, rw_list.text
    assert any(row["repair_id"] == rid and row["repair_invoice_ref"] == ref for row in rw_list.json())

    # History scope includes delivered repair; active scope excludes it
    hist = c.get(f"/api/v1/repairs?scope=history&q={ref}&paginated=true", headers=ctx["C"]).json()
    assert any(row["repair_id"] == rid for row in hist["items"])
    active = c.get(f"/api/v1/repairs?scope=active&q={ref}&paginated=true", headers=ctx["C"]).json()
    assert not any(row["repair_id"] == rid for row in active["items"])


def test_unrepairable_returned_handover_records_date_no_stock_or_warranty(ctx):
    c = ctx["c"]
    _ensure_day(ctx)
    part = _new_item(ctx)
    _purchase(ctx, part["item_id"], 3, 700)
    stock_before = D(str(next(
        x["stock"] for x in c.get(f"/api/v1/inventory/items/search?q={part['item_code']}", headers=ctx["C"]).json()
        if x["item_id"] == part["item_id"]
    )))
    rid = c.post("/api/v1/repairs", headers=ctx["C"], json={
        "device_brand": "Vivo",
        "model": "Y20",
        "reported_fault": "Dead board",
    }).json()["repair_id"]
    assert c.post(f"/api/v1/repairs/{rid}/part", headers=ctx["C"], json={
        "item_id": part["item_id"], "quantity": "1", "charge_amount": "1200",
    }).status_code == 200
    d = c.get(f"/api/v1/repairs/{rid}", headers=ctx["C"]).json()
    ret = c.post(f"/api/v1/repairs/{rid}/unrepairable", headers=ctx["C"], json={
        "version": d["version"], "reason": "Motherboard shorted",
    })
    assert ret.status_code == 200, ret.text
    d = c.get(f"/api/v1/repairs/{rid}", headers=ctx["C"]).json()
    ho = c.post(f"/api/v1/repairs/{rid}/handover-return", headers=ctx["C"], json={
        "version": d["version"], "hand_over_date": "2026-12-20",
    })
    assert ho.status_code == 200, ho.text
    assert ho.json()["hand_over_date"] == "2026-12-20"
    assert ho.json()["warranty_period"] == "NONE"

    # Stock restored to exact prior qty (device NOT added to stock)
    stock_after = D(str(next(
        x["stock"] for x in c.get(f"/api/v1/inventory/items/search?q={part['item_code']}", headers=ctx["C"]).json()
        if x["item_id"] == part["item_id"]
    )))
    assert stock_after == stock_before
    assert c.get(f"/api/v1/repairs/{rid}/warranty", headers=ctx["C"]).status_code == 404


def test_repair_list_outstanding_matches_detail_after_payment_reversal(ctx):
    c = ctx["c"]
    _ensure_day(ctx)
    rid = c.post("/api/v1/repairs", headers=ctx["C"], json={
        "device_brand": "Nokia", "model": "G10", "reported_fault": "Mic",
    }).json()["repair_id"]
    d = c.get(f"/api/v1/repairs/{rid}", headers=ctx["C"]).json()
    assert c.post(f"/api/v1/repairs/{rid}/finalize", headers=ctx["C"], json={
        "version": d["version"], "final_amount": "2000", "labour_amount": "2000",
    }).status_code == 200
    pay = c.post(f"/api/v1/repairs/{rid}/payment", headers=ctx["C"], json={
        "method": "CASH", "amount": "1200", "idempotency_key": uuid.uuid4().hex,
    }).json()
    from tests.test_e2e_requirements import PASSWORD_ADMIN
    rev = c.post(
        f"/api/v1/repairs/{rid}/payments/{pay['payment_id']}/reverse",
        params={"reason": "refund", "admin_password": PASSWORD_ADMIN},
        headers=ctx["A"],
    )
    assert rev.status_code == 200, rev.text

    detail = c.get(f"/api/v1/repairs/{rid}", headers=ctx["C"]).json()
    lst = c.get(f"/api/v1/repairs?q={detail['repair_no']}", headers=ctx["C"]).json()
    row = next(x for x in lst if x["repair_id"] == rid)
    assert D(str(row["outstanding"])) == D(str(detail["outstanding"])) == D("2000.00")


def test_customer_phone_normalization_lookup_and_profile(ctx):
    c = ctx["c"]
    _ensure_day(ctx)
    raw_phone = f"077 {uuid.uuid4().int % 900 + 100} {uuid.uuid4().int % 9000 + 1000}"
    expected_norm = normalize_phone(raw_phone)

    created = c.post("/api/v1/customers", headers=ctx["C"], json={
        "name": "Chunk16l Customer",
        "contact_no": raw_phone,
        "notes": "VIP",
    })
    assert created.status_code == 200, created.text
    cid = created.json()["customer_id"]
    assert created.json()["contact_no"] == raw_phone
    assert created.json()["contact_no_normalized"] == expected_norm

    # Exact lookup using +94 format matches raw spaced entry
    lookup = c.get(f"/api/v1/customers/lookup?phone={expected_norm.replace('+', '%2B')}", headers=ctx["C"])
    assert lookup.status_code == 200, lookup.text
    assert any(x["customer_id"] == cid for x in lookup.json())

    # Search matches normalized phone
    search = c.get(f"/api/v1/customers?q={expected_norm.replace('+', '%2B')}", headers=ctx["C"])
    assert search.status_code == 200, search.text
    assert any(x["customer_id"] == cid for x in search.json())

    # Create one linked repair and one unlinked repair with matching phone
    r_linked = c.post("/api/v1/repairs", headers=ctx["C"], json={
        "device_brand": "Sony", "model": "Xperia", "reported_fault": "Speaker",
        "customer_id": cid, "customer_name": "Chunk16l Customer", "contact_no": raw_phone,
    }).json()["repair_id"]
    r_suggested = c.post("/api/v1/repairs", headers=ctx["C"], json={
        "device_brand": "LG", "model": "Wing", "reported_fault": "Screen",
        "customer_name": "Walkin Match", "contact_no": expected_norm,
    }).json()["repair_id"]

    # Create a sale for the customer
    item = _new_item(ctx)
    _purchase(ctx, item["item_id"], 2, 500)
    sale_resp = c.post("/api/v1/sales", headers=ctx["C"], json={
        "customer_id": cid,
        "lines": [{"item_id": item["item_id"], "quantity": "1", "unit_price": "1200", "discount": "0"}],
        "payments": [{"method": "CASH", "amount": "1200"}],
        "document_type": "NO_PRINT",
        "idempotency_key": uuid.uuid4().hex,
    })
    assert sale_resp.status_code == 200, sale_resp.text

    # Profile endpoint returns linked + suggested repairs, sales, items, totals
    prof = c.get(f"/api/v1/customers/{cid}/profile", headers=ctx["A"])
    assert prof.status_code == 200, prof.text
    data = prof.json()
    assert data["totals"]["sales_count"] == 1
    assert D(str(data["totals"]["total_spent"])) == D("1200.00")
    assert data["totals"]["open_repairs_count"] == 2
    assert len(data["purchased_items"]) == 1
    rep_map = {r["repair_id"]: r["match_type"] for r in data["repairs"]}
    assert rep_map[r_linked] == "LINKED"
    assert rep_map[r_suggested] == "SUGGESTED"
