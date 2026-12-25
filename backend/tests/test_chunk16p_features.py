"""Backend integration tests for Chunk 16p (Fixes 2, 4, 8)."""
from __future__ import annotations

import uuid
from decimal import Decimal as D

import pytest
from sqlalchemy import select

from app.core.time import today_local
from app.db.session import get_session_factory
from app.models.ledger import LedgerEntry
from app.models.sales import Repair
from app.models.security import AuditLog
from app.services.profit_separation import ProfitSeparationService
from app.services.reports import ReportService
from tests.test_e2e_requirements import (  # noqa: F401
    PASSWORD_ADMIN,
    _db_available,
    _ensure_day,
    ctx,
)
from tests.test_chunk16o_features import _make_item, _purchase_item

pytestmark = pytest.mark.skipif(not _db_available(), reason="PostgreSQL is not reachable")


def test_fix2_user_discount_limit_editable_audited_and_enforced(ctx):
    c = ctx["c"]
    _ensure_day(ctx)
    item = _make_item(ctx, desc=f"DiscItem-{uuid.uuid4().hex[:6]}", price=1000)
    _purchase_item(ctx, item["item_id"], 5, 500)

    # Create a cashier with 0% discount limit
    uname = f"disc_c_{uuid.uuid4().hex[:6]}"
    create_r = c.post(
        "/api/v1/admin/users",
        params={"admin_password": PASSWORD_ADMIN},
        headers=ctx["A"],
        json={
            "username": uname,
            "password": "StrongPassword123!",
            "display_name": "Disc Cashier",
            "role": "CASHIER",
            "discount_limit_percent": 0,
            "must_change_password": False,
        },
    )
    assert create_r.status_code == 200, create_r.text
    cashier_data = create_r.json()
    cashier_id = cashier_data["user_id"]

    login_r = c.post("/api/v1/auth/login", json={"username": uname, "password": "StrongPassword123!"})
    assert login_r.status_code == 200, login_r.text
    assert D(str(login_r.json()["discount_limit_percent"])) == D("0")
    ch = {"Authorization": f"Bearer {login_r.json()['access_token']}"}

    # 10% discount blocked when limit is 0%
    blocked = c.post(
        "/api/v1/sales",
        headers=ch,
        json={
            "lines": [{"item_id": item["item_id"], "quantity": "1", "unit_price": "1000", "discount": "100"}],
            "payments": [{"method": "CASH", "amount": "900"}],
            "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert blocked.status_code == 400
    assert "Discount limit exceeded" in blocked.text
    assert "Admin approval required" in blocked.text

    # Admin raises discount limit to 15% via PUT /admin/users/{id}
    upd = c.put(
        f"/api/v1/admin/users/{cashier_id}",
        params={"admin_password": PASSWORD_ADMIN},
        headers=ctx["A"],
        json={
            "version": cashier_data["version"],
            "display_name": "Disc Cashier",
            "discount_limit_percent": 15,
            "is_active": True,
            "must_change_password": False,
        },
    )
    assert upd.status_code == 200, upd.text
    assert D(str(upd.json()["discount_limit_percent"])) == D("15")

    # /auth/me reflects updated limit
    me = c.get("/api/v1/auth/me", headers=ch)
    assert me.status_code == 200
    assert D(str(me.json()["discount_limit_percent"])) == D("15")

    # Audit log captured before/after
    with get_session_factory()() as db:
        audit = db.scalar(
            select(AuditLog)
            .where(AuditLog.entity_id == uuid.UUID(cashier_id), AuditLog.action_type == "USER_UPDATED")
            .order_by(AuditLog.timestamp.desc())
        )
        assert audit is not None
        assert D(str(audit.before_json["discount_limit_percent"])) == D("0")
        assert D(str(audit.after_json["discount_limit_percent"])) == D("15")

    # 10% discount now allowed; 20% discount blocked
    ok = c.post(
        "/api/v1/sales",
        headers=ch,
        json={
            "lines": [{"item_id": item["item_id"], "quantity": "1", "unit_price": "1000", "discount": "100"}],
            "payments": [{"method": "CASH", "amount": "900"}],
            "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert ok.status_code == 200, ok.text

    still_blocked = c.post(
        "/api/v1/sales",
        headers=ch,
        json={
            "lines": [{"item_id": item["item_id"], "quantity": "1", "unit_price": "1000", "discount": "200"}],
            "payments": [{"method": "CASH", "amount": "800"}],
            "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert still_blocked.status_code == 400
    assert "Discount limit exceeded" in still_blocked.text


def test_fix4_purchase_list_items_summary(ctx):
    c = ctx["c"]
    item1 = _make_item(ctx, desc=f"AlphaDisplay-{uuid.uuid4().hex[:5]}", price=5000)
    item2 = _make_item(ctx, desc=f"BetaBattery-{uuid.uuid4().hex[:5]}", price=2000)
    ref = f"PO16P-{uuid.uuid4().hex[:6]}"
    p_r = c.post(
        "/api/v1/purchases",
        headers=ctx["A"],
        json={
            "purchase_date": today_local().isoformat(),
            "reference_no": ref,
            "lines": [
                {"item_id": item1["item_id"], "quantity": "2", "unit_cost": "3000"},
                {"item_id": item2["item_id"], "quantity": "1", "unit_cost": "1000"},
            ],
            "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert p_r.status_code == 200, p_r.text

    # Search by invoice ref still works and returns items_summary + first_item_code
    listed = c.get(f"/api/v1/purchases?q={ref}", headers=ctx["A"])
    assert listed.status_code == 200, listed.text
    rows = listed.json()
    assert len(rows) == 1
    assert rows[0]["reference_no"] == ref
    assert rows[0]["first_item_code"] == item1["item_code"]
    assert rows[0]["items_summary"] == f"{item1['description']} +1 more"


def test_fix8_repair_discount_reduces_final_outstanding_ledger_and_profit(ctx):
    c = ctx["c"]
    _ensure_day(ctx)
    part = _make_item(ctx, desc=f"DiscPart-{uuid.uuid4().hex[:5]}", price=2000, kind="REPAIR")
    _purchase_item(ctx, part["item_id"], 3, 1000)

    rep = c.post("/api/v1/repairs", headers=ctx["A"], json={
        "device_brand": "Samsung",
        "model": "A55",
        "reported_fault": "Display damaged",
        "customer_name": "Discount Repair Test",
    }).json()
    rid = rep["repair_id"]

    pr = c.post(f"/api/v1/repairs/{rid}/part", headers=ctx["A"], json={
        "item_id": part["item_id"], "quantity": 1, "charge_amount": 2000,
    })
    assert pr.status_code == 200, pr.text

    d = c.get(f"/api/v1/repairs/{rid}", headers=ctx["A"]).json()

    # Negative discount rejected
    bad = c.post(f"/api/v1/repairs/{rid}/finalize", headers=ctx["A"], json={
        "version": d["version"], "labour_amount": 500, "discount_amount": -50, "final_amount": 2550,
    })
    assert bad.status_code == 422

    # Final = Parts(2000) + Labour(500) - Discount(300) = 2200
    fin = c.post(f"/api/v1/repairs/{rid}/finalize", headers=ctx["A"], json={
        "version": d["version"], "labour_amount": 500, "discount_amount": 300, "final_amount": 2200,
    })
    assert fin.status_code == 200, fin.text
    assert D(str(fin.json()["discount_amount"])) == D("300.00")

    d = c.get(f"/api/v1/repairs/{rid}", headers=ctx["A"]).json()
    assert D(str(d["discount_amount"])) == D("300.00")
    assert D(str(d["final_amount"])) == D("2200.00")
    assert D(str(d["outstanding"])) == D("2200.00")  # discount is NOT a payment

    tl = c.get(f"/api/v1/repairs/{rid}/timeline", headers=ctx["A"]).json()
    assert any("Discount: Rs. 300.00" in (e.get("detail") or "") for e in tl)

    # Deliver repair (admin override allows unpaid delivery)
    assert c.post(f"/api/v1/repairs/{rid}/status", headers=ctx["A"], json={
        "status": "READY", "version": d["version"],
    }).status_code == 200
    d = c.get(f"/api/v1/repairs/{rid}", headers=ctx["A"]).json()
    deliv = c.post(f"/api/v1/repairs/{rid}/deliver?version={d['version']}", headers=ctx["A"], json={
        "hand_over_date": today_local().isoformat(),
        "warranty_period": "NONE",
    })
    assert deliv.status_code == 200, deliv.text

    # Ledger REVENUE == 2200 (net of discount), COGS == 1000
    with get_session_factory()() as db:
        entries = db.scalars(select(LedgerEntry).where(
            LedgerEntry.source_type == "REPAIR",
            LedgerEntry.source_id == uuid.UUID(rid),
        )).all()
        by_kind = {e.movement_kind: D(str(e.amount)) for e in entries}
        assert by_kind["REVENUE"] == D("2200.00")
        assert by_kind["COGS"] == D("1000.00")

        rep_obj = db.get(Repair, uuid.UUID(rid))
        assert rep_obj is not None
        branch_id = rep_obj.branch_id
        today = today_local()
        ps = ProfitSeparationService(db).build(branch_id=branch_id, date_from=today, date_to=today)
        assert D(ps.repair.revenue) >= D("2200.00")
        rep_metrics_inc, rep_metrics_prof = ReportService(db)._repair_metrics(branch_id=branch_id, start=today, end=today)
        assert rep_metrics_inc >= D("2200.00")
        assert rep_metrics_inc - rep_metrics_prof >= D("1000.00")
