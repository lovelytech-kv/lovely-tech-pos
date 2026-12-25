"""Backend integration tests for Chunk 16o (Fixes 1–9)."""
from __future__ import annotations

import uuid
from datetime import date, timedelta
from decimal import Decimal as D

import pytest
from sqlalchemy import select

from app.core.config import settings
from app.core.time import today_local
from app.db.session import get_session_factory
from app.models.inventory import DamageLossRecord, StockMovement
from app.models.ledger import LedgerEntry
from app.models.sales import RepairPayment
from tests.test_e2e_requirements import (  # noqa: F401
    PASSWORD_ADMIN,
    _db_available,
    _ensure_day,
    ctx,
)

pytestmark = pytest.mark.skipif(not _db_available(), reason="PostgreSQL is not reachable")


def _stock_of(item_id: str) -> D:
    with get_session_factory()() as db:
        rows = db.scalars(
            select(StockMovement.quantity_delta).where(StockMovement.item_id == uuid.UUID(item_id))
        ).all()
        return sum((D(r or 0) for r in rows), D("0"))


def _make_item(ctx, *, desc: str, price: float | None = 1000, kind: str = "POS", tracking_method: str = "QUANTITY_FIFO") -> dict:
    c = ctx["c"]
    cat_r = c.post(
        "/api/v1/items/categories",
        headers=ctx["A"],
        json={"name": f"Cat16o-{kind}-{uuid.uuid4().hex[:6]}", "category_kind": kind},
    )
    assert cat_r.status_code == 200, cat_r.text
    payload = {
        "description": desc,
        "category_id": cat_r.json()["id"],
        "item_kind": kind,
        "tracking_method": tracking_method,
        "master_sale_price": str(price) if price is not None else None,
    }
    r = c.post("/api/v1/items", headers=ctx["A"], json=payload)
    assert r.status_code == 200, r.text
    return r.json()


def _purchase_item(ctx, item_id: str, qty: int, unit_cost: float, serials: list[str] | None = None) -> None:
    c = ctx["c"]
    line = {"item_id": item_id, "quantity": str(qty)}
    if serials:
        line["serial_numbers"] = serials
    r = c.post(
        "/api/v1/purchases",
        headers=ctx["C"],
        json={
            "purchase_date": today_local().isoformat(),
            "reference_no": f"PO16O-{uuid.uuid4().hex[:6]}",
            "lines": [line],
            "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert r.status_code == 200, r.text
    pid = r.json()["purchase_id"]
    pending = [x for x in c.get("/api/v1/purchases/pending-costs", headers=ctx["A"]).json() if x["purchase_id"] == pid]
    assert len(pending) == 1
    pl = pending[0]
    cr = c.post(
        "/api/v1/purchases/complete-cost",
        headers=ctx["A"],
        json={
            "purchase_id": pid,
            "purchase_line_id": pl["purchase_line_id"],
            "unit_cost": str(unit_cost),
            "version": pl["version"],
            "purchase_version": pl["purchase_version"],
        },
    )
    assert cr.status_code == 200, cr.text


def _make_sale(ctx, item_id: str, qty: int, price: float, *, warranty_type: str | None = None) -> dict:
    c = ctx["c"]
    line = {"item_id": item_id, "quantity": str(qty), "unit_price": str(price)}
    if warranty_type:
        line["warranty_type"] = warranty_type
    r = c.post(
        "/api/v1/sales",
        headers=ctx["C"],
        json={
            "lines": [line],
            "payments": [{"method": "CASH", "amount": str(D(str(price)) * D(str(qty)))}],
            "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert r.status_code == 200, r.text
    return r.json()


def test_fix1_repair_item_sale_price_optional(ctx):
    c = ctx["c"]
    item_null = _make_item(ctx, desc=f"PART NULL {uuid.uuid4().hex[:6]}", price=None, kind="REPAIR")
    assert item_null["master_sale_price"] is None

    item_zero = _make_item(ctx, desc=f"PART ZERO {uuid.uuid4().hex[:6]}", price=0, kind="REPAIR")
    assert D(str(item_zero["master_sale_price"])) == D("0")

    r3 = c.put(
        f"/api/v1/items/{item_null['item_id']}",
        headers=ctx["A"],
        json={
            "description": item_null["description"],
            "category_id": item_null["category_id"],
            "item_kind": "REPAIR",
            "master_sale_price": "1500.00",
            "version": item_null["version"],
        },
    )
    assert r3.status_code == 200, r3.text
    assert D(str(r3.json()["master_sale_price"])) == D("1500.00")


def test_fix2_inventory_search_hides_cost_and_has_category(ctx):
    c = ctx["c"]
    item = _make_item(ctx, desc=f"Fix2 Part {uuid.uuid4().hex[:6]}", price=2500, kind="REPAIR")
    res = c.get(f"/api/v1/inventory/items/search?q={item['item_code']}&kind=REPAIR", headers=ctx["C"])
    assert res.status_code == 200, res.text
    found = [x for x in res.json() if x["item_id"] == item["item_id"]]
    assert found
    row = found[0]
    assert "buy_cost" not in row
    assert "fifo_cost" not in row
    assert "category_name" in row and row["category_name"]
    assert "sale_price" in row
    assert "stock" in row


def test_fix3_checking_only_7d_and_none_excluded_from_warranty_list(ctx):
    c = ctx["c"]
    _ensure_day(ctx)
    item_none = _make_item(ctx, desc=f"Fix3 None {uuid.uuid4().hex[:6]}", price=500)
    item_chk = _make_item(ctx, desc=f"Fix3 Check {uuid.uuid4().hex[:6]}", price=800)
    _purchase_item(ctx, item_none["item_id"], 2, 200)
    _purchase_item(ctx, item_chk["item_id"], 2, 300)

    s_none = _make_sale(ctx, item_none["item_id"], 1, 500, warranty_type="NONE")
    s_chk = _make_sale(ctx, item_chk["item_id"], 1, 800, warranty_type="CHECKING ONLY")

    wlist = c.get("/api/v1/warranty/list", headers=ctx["A"])
    assert wlist.status_code == 200, wlist.text
    rows = wlist.json()
    none_ids = {str(x) for x in s_none["warranty_ids"]}
    chk_ids = {str(x) for x in s_chk["warranty_ids"]}
    assert not any(r["warranty_id"] in none_ids for r in rows)
    chk_rows = [r for r in rows if r["warranty_id"] in chk_ids]
    assert chk_rows
    chk = chk_rows[0]
    assert chk["status"] == "ACTIVE"
    expected_exp = (date.fromisoformat(chk["start_date"]) + timedelta(days=7)).isoformat()
    assert chk["expiry_date"] == expected_exp


def test_fix4_repair_warranty_claims_all_resolutions_and_supplier_return(ctx):
    c = ctx["c"]
    part_item = _make_item(ctx, desc=f"Fix4 Disp {uuid.uuid4().hex[:6]}", price=5000, kind="REPAIR")
    _purchase_item(ctx, part_item["item_id"], 5, 2000)

    def _make_delivered_repair_with_warranty():
        rep = c.post("/api/v1/repairs", headers=ctx["A"], json={
            "device_brand": "Samsung",
            "model": "A54",
            "reported_fault": "Broken screen",
            "customer_name": "Claim Tester",
            "contact_no": "0771112233",
        }).json()
        rid = rep["repair_id"]
        pr = c.post(f"/api/v1/repairs/{rid}/part", headers=ctx["A"], json={
            "item_id": part_item["item_id"],
            "quantity": 1,
            "charge_amount": 5000,
        })
        assert pr.status_code == 200, pr.text
        part_id = pr.json()["part_id"]
        d = c.get(f"/api/v1/repairs/{rid}", headers=ctx["A"]).json()
        assert c.post(f"/api/v1/repairs/{rid}/finalize", headers=ctx["A"], json={
            "version": d["version"], "final_amount": 6000, "labour_amount": 1000,
        }).status_code == 200
        d = c.get(f"/api/v1/repairs/{rid}", headers=ctx["A"]).json()
        assert c.post(f"/api/v1/repairs/{rid}/status", headers=ctx["A"], json={
            "status": "READY", "version": d["version"],
        }).status_code == 200
        d = c.get(f"/api/v1/repairs/{rid}", headers=ctx["A"]).json()
        assert c.post(f"/api/v1/repairs/{rid}/deliver?version={d['version']}", headers=ctx["A"], json={
            "hand_over_date": today_local().isoformat(),
            "warranty_period": "30 DAYS",
        }).status_code == 200
        rw = c.get(f"/api/v1/repairs/{rid}/warranty", headers=ctx["A"]).json()
        return rid, part_id, rw["repair_warranty_id"]

    # 1) REPLACE_FROM_STOCK
    rid1, pid1, rwid1 = _make_delivered_repair_with_warranty()
    before_stock = _stock_of(part_item["item_id"])
    cl1 = c.post(f"/api/v1/repairs/warranties/{rwid1}/claims", headers=ctx["C"], json={
        "reported_issue": "Touch ghosting", "repair_part_id": pid1,
    })
    assert cl1.status_code == 200, cl1.text
    cl1_id = cl1.json()["claim_id"]
    res1 = c.post(
        f"/api/v1/repairs/warranties/claims/{cl1_id}/resolve",
        params={"admin_password": PASSWORD_ADMIN},
        headers=ctx["A"],
        json={
            "version": 1,
            "resolution_type": "REPLACE_FROM_STOCK",
            "replacement_item_id": part_item["item_id"],
            "replacement_quantity": 1,
            "replacement_charge": 0,
            "notes": "Free warranty replacement",
        },
    )
    assert res1.status_code == 200, res1.text
    assert res1.json()["status"] == "RESOLVED"
    assert _stock_of(part_item["item_id"]) == before_stock - D("1")

    # Timeline includes warranty claim events
    tl = c.get(f"/api/v1/repairs/{rid1}/timeline", headers=ctx["A"]).json()
    assert any("REPAIR_WARRANTY_CLAIM_CREATED" in e["type"] for e in tl)
    assert any("REPAIR_WARRANTY_CLAIM_REPLACED" in e["type"] for e in tl)

    # 2) DAMAGED_SHOP_LOSS (records DamageLossRecord without double stock-out)
    rid2, pid2, rwid2 = _make_delivered_repair_with_warranty()
    before_stock2 = _stock_of(part_item["item_id"])
    cl2 = c.post(f"/api/v1/repairs/warranties/{rwid2}/claims", headers=ctx["C"], json={
        "reported_issue": "Dead display", "repair_part_id": pid2,
    }).json()
    res2 = c.post(
        f"/api/v1/repairs/warranties/claims/{cl2['claim_id']}/resolve",
        params={"admin_password": PASSWORD_ADMIN},
        headers=ctx["A"],
        json={"version": 1, "resolution_type": "DAMAGED_SHOP_LOSS", "notes": "Cracked flex"},
    )
    assert res2.status_code == 200, res2.text
    assert res2.json()["status"] == "RESOLVED"
    assert _stock_of(part_item["item_id"]) == before_stock2
    with get_session_factory()() as db:
        dmg = db.scalar(select(DamageLossRecord).where(
            DamageLossRecord.source_type == "REPAIR_WARRANTY_CLAIM",
            DamageLossRecord.source_id == uuid.UUID(cl2["claim_id"]),
        ))
        assert dmg is not None

    # 3) RETURN_TO_SUPPLIER -> Supplier Returned replenishes stock
    rid3, pid3, rwid3 = _make_delivered_repair_with_warranty()
    before_stock3 = _stock_of(part_item["item_id"])
    cl3 = c.post(f"/api/v1/repairs/warranties/{rwid3}/claims", headers=ctx["C"], json={
        "reported_issue": "Lines on LCD", "repair_part_id": pid3,
    }).json()
    sent = c.post(
        f"/api/v1/repairs/warranties/claims/{cl3['claim_id']}/resolve",
        params={"admin_password": PASSWORD_ADMIN},
        headers=ctx["A"],
        json={
            "version": 1,
            "resolution_type": "RETURN_TO_SUPPLIER",
            "supplier_name": "PartsHub",
            "supplier_ref": "RMA-99",
        },
    )
    assert sent.status_code == 200, sent.text
    assert sent.json()["status"] == "SENT_TO_SUPPLIER"
    assert _stock_of(part_item["item_id"]) == before_stock3

    ret = c.post(
        f"/api/v1/repairs/warranties/claims/{cl3['claim_id']}/supplier-returned",
        params={"admin_password": PASSWORD_ADMIN},
        headers=ctx["A"],
        json={"version": sent.json()["version"], "quantity": 1, "notes": "New unit arrived"},
    )
    assert ret.status_code == 200, ret.text
    assert ret.json()["status"] == "RESOLVED"
    assert _stock_of(part_item["item_id"]) == before_stock3 + D("1")


def test_fix6_unique_items_units_and_stock_overview_imei_search(ctx):
    c = ctx["c"]
    imei_val = f"3599{uuid.uuid4().int % 10**11:011d}"
    phone = _make_item(ctx, desc=f"Fix6 Phone {uuid.uuid4().hex[:6]}", price=95000, tracking_method="IMEI")
    _purchase_item(ctx, phone["item_id"], 1, 70000, serials=[imei_val])

    # Admin sees buy_cost
    u_admin = c.get(f"/api/v1/inventory/items/{phone['item_id']}/units", headers=ctx["A"])
    assert u_admin.status_code == 200, u_admin.text
    rows_a = u_admin.json()["units"]
    assert any(r["serial_number"] == imei_val for r in rows_a)
    matched_a = [r for r in rows_a if r["serial_number"] == imei_val][0]
    assert matched_a["buy_cost"] is not None

    # Cashier does NOT see buy_cost
    u_cash = c.get(f"/api/v1/inventory/items/{phone['item_id']}/units", headers=ctx["C"])
    assert u_cash.status_code == 200, u_cash.text
    matched_c = [r for r in u_cash.json()["units"] if r["serial_number"] == imei_val][0]
    assert matched_c["buy_cost"] is None

    # Stock overview search matches by IMEI
    ov = c.get(f"/api/v1/inventory/stock-overview?q={imei_val}", headers=ctx["C"])
    assert ov.status_code == 200, ov.text
    assert any(r["item_id"] == phone["item_id"] and imei_val in r["matched_serials"] for r in ov.json())


def test_fix7_day_close_rules_admin_optional_cashier_mandatory(ctx, monkeypatch):
    monkeypatch.setattr(settings, "require_verified_backup_for_close", False)
    c = ctx["c"]
    _ensure_day(ctx)
    st = c.get("/api/v1/day/status", headers=ctx["A"]).json()
    if st["status"] == "CLOSED":
        c.post(
            "/api/v1/day/reopen",
            params={"admin_password": PASSWORD_ADMIN},
            headers=ctx["A"],
            json={"start": st["business_date"], "end": st["business_date"]},
        )
        st = c.get("/api/v1/day/status", headers=ctx["A"]).json()

    # Cashier shift end WITHOUT count -> 400
    r_cs = c.post("/api/v1/day/shift-end", headers=ctx["C"], json={
        "start": st["business_date"], "end": st["business_date"],
    })
    assert r_cs.status_code == 400, r_cs.text

    # Cashier day end WITHOUT count -> 400
    r_cd = c.post(f"/api/v1/day/{st['day_session_id']}/end", headers=ctx["C"], json={
        "version": st["version"], "reason": None,
    })
    assert r_cd.status_code == 400, r_cd.text

    # Admin day end WITHOUT count and WITHOUT reason -> 200
    r_ad = c.post(f"/api/v1/day/{st['day_session_id']}/end", headers=ctx["A"], json={
        "version": st["version"], "actual_cash": None, "reason": None,
    })
    assert r_ad.status_code == 200, r_ad.text
    assert r_ad.json()["actual_cash"] is None

    # Reopen day so other tests remain clean
    r_reopen = c.post(
        "/api/v1/day/reopen",
        params={"admin_password": PASSWORD_ADMIN},
        headers=ctx["A"],
        json={"start": st["business_date"], "end": st["business_date"]},
    )
    assert r_reopen.status_code == 200, r_reopen.text


def test_fix8_quick_repair_create_history_and_admin_void(ctx):
    c = ctx["c"]
    _ensure_day(ctx)
    svc_name = f"FRP Unlock {uuid.uuid4().hex[:5]}"
    s_res = c.post("/api/v1/repairs/services", headers=ctx["C"], json={
        "name": svc_name, "service_type": "SOFTWARE", "default_amount": 1500,
    })
    assert s_res.status_code == 200, s_res.text

    qr = c.post("/api/v1/repairs/quick", headers=ctx["C"], json={
        "service_date": today_local().isoformat(),
        "device": "Redmi Note 12",
        "service_id": s_res.json()["service_id"],
        "service_name": svc_name,
        "service_type": "SOFTWARE",
        "amount": 1500,
        "payment_method": "CASH",
    })
    assert qr.status_code == 200, qr.text
    assert qr.json()["status"] == "DELIVERED"
    assert qr.json()["is_quick_repair"] is True
    rid = qr.json()["repair_id"]

    # Visible in Repair History quick_only filter
    hist = c.get("/api/v1/repairs?scope=history&quick_only=true&paginated=true", headers=ctx["C"])
    assert hist.status_code == 200, hist.text
    assert any(r["repair_id"] == rid for r in hist.json()["items"])

    # Cashier cannot void quick repair
    v_cash = c.post(f"/api/v1/repairs/{rid}/void", params={"reason": "mistake"}, headers=ctx["C"])
    assert v_cash.status_code == 403, v_cash.text

    # Admin can void with re-auth
    v_adm = c.post(
        f"/api/v1/repairs/{rid}/void",
        params={"reason": "mistake", "admin_password": PASSWORD_ADMIN},
        headers=ctx["A"],
    )
    assert v_adm.status_code == 200, v_adm.text
    assert v_adm.json()["status"] == "CANCELLED"

    # Reversal payment created
    det = c.get(f"/api/v1/repairs/{rid}", headers=ctx["A"]).json()
    assert any(p["payment_type"] == "REVERSAL" and D(str(p["amount"])) == D("-1500.00") for p in det["payments"])


def test_fix9_advance_refund_on_unrepairable_handover(ctx):
    c = ctx["c"]
    _ensure_day(ctx)
    rep = c.post("/api/v1/repairs", headers=ctx["C"], json={
        "device_brand": "Apple", "model": "iPhone 12", "reported_fault": "No power",
    }).json()
    rid = rep["repair_id"]
    c.post(f"/api/v1/repairs/{rid}/payment", headers=ctx["C"], json={
        "method": "CASH", "amount": 2000, "payment_type": "RECEIPT",
        "idempotency_key": f"adv-{uuid.uuid4().hex}",
    })
    d = c.get(f"/api/v1/repairs/{rid}", headers=ctx["C"]).json()
    assert D(str(d["advance_paid"])) == D("2000.00")
    u = c.post(f"/api/v1/repairs/{rid}/unrepairable", headers=ctx["C"], json={
        "version": d["version"], "reason": "CPU dead",
    })
    assert u.status_code == 200, u.text

    # Over-refund blocked
    bad = c.post(f"/api/v1/repairs/{rid}/handover-return", headers=ctx["C"], json={
        "version": u.json()["version"],
        "refund_amount": 2500,
        "refund_method": "CASH",
    })
    assert bad.status_code == 400, bad.text

    # Partial CASH refund allowed and posts DRAWER_OUT
    ok = c.post(f"/api/v1/repairs/{rid}/handover-return", headers=ctx["C"], json={
        "version": u.json()["version"],
        "hand_over_date": today_local().isoformat(),
        "refund_amount": 1200,
        "refund_method": "CASH",
        "refund_reference": "RF-101",
    })
    assert ok.status_code == 200, ok.text
    assert D(str(ok.json()["advance_paid"])) == D("800.00")

    tl = c.get(f"/api/v1/repairs/{rid}/timeline", headers=ctx["C"]).json()
    assert any(e["type"] == "REPAIR_ADVANCE_REFUNDED" for e in tl)
    with get_session_factory()() as db:
        revs = db.scalars(select(RepairPayment).where(
            RepairPayment.repair_id == uuid.UUID(rid),
            RepairPayment.payment_type == "REVERSAL",
        )).all()
        assert len(revs) == 1
        assert D(str(revs[0].amount)) == D("-1200.00")
        drawer_outs = db.scalars(select(LedgerEntry).where(
            LedgerEntry.source_type == "REPAIR_PAYMENT",
            LedgerEntry.source_id == revs[0].id,
            LedgerEntry.movement_kind == "DRAWER_OUT",
        )).all()
        assert len(drawer_outs) == 1
