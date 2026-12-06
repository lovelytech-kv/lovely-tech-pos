"""Chunk 36 cashier audit - the standard POS role must not see profit or buy cost.

The UI already hid Admin-only report options, but several endpoints were still
reachable by a cashier because they only checked REPORT_VIEW / STOCK_VIEW /
DAY_MANAGE.  These tests lock the server-side boundary.
"""
import uuid
from datetime import date, timedelta

from fastapi.testclient import TestClient
from sqlalchemy import select

from app.main import app
from app.models.master import Branch, Role, User
from app.security.passwords import hash_password
from app.services.role_seed import seed_default_roles


def _db():
    from app.db.session import get_session_factory
    return get_session_factory()()


def _user(db, branch_id, role_code: str, password: str) -> User:
    role = db.scalar(select(Role).where(Role.code == role_code))
    assert role is not None, f"{role_code} role missing after seed"
    user = User(
        username=f"audit_{role_code.lower()}_{uuid.uuid4().hex[:8]}",
        password_hash=hash_password(password),
        display_name=f"Audit {role_code.title()}",
        role_id=role.id,
        branch_id=branch_id,
        is_active=True,
        must_change_password=False,
    )
    db.add(user)
    db.commit()
    return user


def _headers(db, user):
    from app.api.deps import issue_session
    token, _expires = issue_session(db, user)
    db.commit()
    return {"Authorization": f"Bearer {token}"}


def _fixture():
    db = _db()
    seed_default_roles(db)
    branch = Branch(code=f"AUDIT_{uuid.uuid4().hex[:8].upper()}", name="Audit Branch", is_active=True)
    db.add(branch)
    db.flush()
    cashier = _user(db, branch.id, "CASHIER", "AuditCashier#2026")
    admin = _user(db, branch.id, "ADMIN", "AuditAdmin#2026")
    return db, cashier, admin, _headers(db, cashier), _headers(db, admin)


def _range():
    end = date.today()
    return {"start": str(end - timedelta(days=7)), "end": str(end)}


def test_cashier_permission_set_is_pos_only():
    db, _cashier, _admin, cashier_headers, _admin_headers = _fixture()
    try:
        client = TestClient(app)
        response = client.get("/api/v1/permissions/mine", headers=cashier_headers)
        assert response.status_code == 200, response.text
        codes = {row["code"] for row in response.json()}
        # Required POS workflows.
        for allowed in ("SALE_CREATE", "DAY_MANAGE", "DOCUMENT_REPRINT", "REPORT_VIEW", "STOCK_VIEW"):
            assert allowed in codes
        # Admin / cost / master-data controls.
        for forbidden in ("PURCHASE_COST", "ADMIN_PANEL", "ITEM_EDIT", "STOCK_ADJUST", "CREDIT_SETTLE"):
            assert forbidden not in codes
    finally:
        db.close()


def test_cashier_cannot_read_profit_or_buy_cost_reports():
    db, _cashier, _admin, cashier_headers, admin_headers = _fixture()
    try:
        client = TestClient(app)
        payload = _range()

        # Sales comparison is used by the cashier's Sales report, but profit
        # fields must be absent.
        response = client.post("/api/v1/reports/comparison", json=payload, headers=cashier_headers)
        assert response.status_code == 200, response.text
        body = response.json()
        assert "gross_profit" not in body["current"]
        assert "net_profit" not in body["current"]
        assert "gross_profit" not in body["previous"]
        assert "net_profit" not in body["previous"]

        # Summary must null out every cost/profit field for a cashier.
        response = client.post("/api/v1/reports/sales-summary", json=payload, headers=cashier_headers)
        assert response.status_code == 200, response.text
        summary = response.json()
        for field in ("cost_total", "gross_profit", "net_profit", "repair_profit"):
            assert summary[field] is None

        # Admin-only report endpoints.
        for path in (
            "/api/v1/reports/purchases",
            "/api/v1/reports/stock-age",
            "/api/v1/reports/cash-drawer",
            "/api/v1/reports/cash-in-hands",
        ):
            denied = client.post(path, json=payload, headers=cashier_headers)
            assert denied.status_code == 403, f"{path} leaked to cashier: {denied.status_code}"

        denied = client.post(
            "/api/v1/reports/export/profit/xlsx", json=payload, headers=cashier_headers
        )
        assert denied.status_code == 403

        # ...while Admin gets the same report.
        allowed = client.post("/api/v1/reports/purchases", json=payload, headers=admin_headers)
        assert allowed.status_code == 200, allowed.text
    finally:
        db.close()


def test_cashier_cannot_reach_admin_settings_or_item_costs():
    db, _cashier, _admin, cashier_headers, _admin_headers = _fixture()
    try:
        client = TestClient(app)
        for path in ("/api/v1/admin/users", "/api/v1/admin/roles", "/api/v1/admin/permissions"):
            response = client.get(path, headers=cashier_headers)
            assert response.status_code == 403, f"{path} leaked to cashier: {response.status_code}"

        items = client.get("/api/v1/inventory/items/search?q=", headers=cashier_headers)
        assert items.status_code == 200, items.text
        for row in items.json():
            assert "buy_cost" not in row

        purchases = client.get("/api/v1/purchases", headers=cashier_headers)
        assert purchases.status_code == 200, purchases.text
        for row in purchases.json():
            assert row["total_cost"] is None
    finally:
        db.close()
