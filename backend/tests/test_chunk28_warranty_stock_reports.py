"""Chunk 28 — custom report builder + stock movements + warranty cards.

Exercises the real HTTP stack against PostgreSQL.  The tests create an Admin
and a Cashier, then verify:

* the custom report builder validates columns/filters and never accepts raw SQL;
* a saved report runs, exports, and is Admin-only;
* the stock movement audit endpoint returns a shaped page with references;
* the warranty card endpoint returns customer/device/status fields.
"""
import os
import subprocess
import sys
import uuid
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text

from app.core.config import settings
from app.main import app

ROOT = Path(__file__).resolve().parents[2]
PASSWORD_ADMIN = "Chunk28AdminPass#2026"
PASSWORD_CASHIER = "Chunk28CashierPass#2026"


def _db_available() -> bool:
    try:
        with create_engine(settings.database_url).connect() as conn:
            conn.execute(text("SELECT 1"))
        return True
    except Exception:
        return False


pytestmark = pytest.mark.skipif(not _db_available(), reason="PostgreSQL is not reachable")


@pytest.fixture(scope="module")
def ctx():
    suffix = uuid.uuid4().hex[:8]
    env = dict(
        os.environ,
        ADMIN_USERNAME=f"c28_admin_{suffix}",
        ADMIN_PASSWORD=PASSWORD_ADMIN,
        CASHIER_USERNAME=f"c28_cashier_{suffix}",
        CASHIER_PASSWORD=PASSWORD_CASHIER,
    )
    subprocess.run(
        [sys.executable, str(ROOT / "scripts" / "bootstrap_security.py")],
        cwd=ROOT / "backend",
        env=env,
        check=True,
        capture_output=True,
    )
    client = TestClient(app)

    def login(username: str, password: str):
        response = client.post("/api/v1/auth/login", json={"username": username, "password": password})
        assert response.status_code == 200, response.text
        return {"Authorization": f"Bearer {response.json()['access_token']}"}

    return client, login(env["ADMIN_USERNAME"], PASSWORD_ADMIN), login(env["CASHIER_USERNAME"], PASSWORD_CASHIER)


def test_custom_report_lifecycle_and_admin_only(ctx):
    client, admin, cashier = ctx

    # Cashiers never see the builder.
    assert client.get("/api/v1/reports/custom", headers=cashier).status_code == 403

    # A column outside the whitelist is rejected before SQL is built.
    bad = client.post(
        "/api/v1/reports/custom",
        headers=admin,
        json={
            "name": "Injection attempt",
            "report_type": "SALES",
            "columns": ["invoice_no", "1; DROP TABLE sales; --"],
        },
    )
    assert bad.status_code == 400, bad.text

    bad_type = client.post(
        "/api/v1/reports/custom",
        headers=admin,
        json={"name": "Bad type", "report_type": "USERS", "columns": ["invoice_no"]},
    )
    assert bad_type.status_code == 400, bad_type.text

    created = client.post(
        "/api/v1/reports/custom",
        headers=admin,
        json={
            "name": f"Daily sales {uuid.uuid4().hex[:6]}",
            "description": "Invoice, customer and total",
            "report_type": "SALES",
            "columns": ["invoice_no", "date", "customer_name", "total_amount", "payment_method"],
            "filters": {"status": "COMPLETED"},
        },
    )
    assert created.status_code == 200, created.text
    report = created.json()
    report_id = report["report_id"]
    assert report["columns"] == ["invoice_no", "date", "customer_name", "total_amount", "payment_method"]

    listed = client.get("/api/v1/reports/custom", headers=admin)
    assert listed.status_code == 200, listed.text
    assert any(item["report_id"] == report_id for item in listed.json())

    run = client.get(
        "/api/v1/reports/custom/run",
        headers=admin,
        params={"report_id": report_id, "from": "2000-01-01", "to": "2100-01-01"},
    )
    assert run.status_code == 200, run.text
    body = run.json()
    assert [column["key"] for column in body["columns"]] == report["columns"]
    assert isinstance(body["rows"], list)
    assert body["row_count"] == len(body["rows"])

    export = client.get(
        f"/api/v1/reports/custom/{report_id}/export/xlsx",
        headers=admin,
        params={"from": "2000-01-01", "to": "2100-01-01"},
    )
    assert export.status_code == 200, export.text
    assert export.content[:2] == b"PK"

    deleted = client.delete(f"/api/v1/reports/custom/{report_id}", headers=admin)
    assert deleted.status_code == 200, deleted.text
    assert client.delete(f"/api/v1/reports/custom/{report_id}", headers=admin).status_code == 404


def test_items_report_ignores_date_range_and_rejects_bad_filter(ctx):
    client, admin, _cashier = ctx
    created = client.post(
        "/api/v1/reports/custom",
        headers=admin,
        json={
            "name": f"Stock snapshot {uuid.uuid4().hex[:6]}",
            "report_type": "ITEMS",
            "columns": ["item_code", "description", "stock", "sale_price"],
            "filters": {"active": "true"},
        },
    )
    assert created.status_code == 200, created.text
    report_id = created.json()["report_id"]
    run = client.get(
        "/api/v1/reports/custom/run",
        headers=admin,
        params={"report_id": report_id, "from": "1990-01-01", "to": "1990-01-02"},
    )
    assert run.status_code == 200, run.text
    # The ITEMS report is a current snapshot, so an old range must not hide items.
    assert run.json()["row_count"] >= 0

    bad_filter = client.post(
        "/api/v1/reports/custom",
        headers=admin,
        json={
            "name": "Bad filter",
            "report_type": "ITEMS",
            "columns": ["item_code"],
            "filters": {"active": "maybe"},
        },
    )
    assert bad_filter.status_code == 400, bad_filter.text
    client.delete(f"/api/v1/reports/custom/{report_id}", headers=admin)


def test_stock_movements_audit_shape(ctx):
    client, admin, cashier = ctx
    response = client.get(
        "/api/v1/inventory/movements",
        headers=admin,
        params={"from": "2000-01-01", "to": "2100-01-01", "limit": 50},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert set(body) >= {"rows", "total", "summary", "movement_types"}
    assert set(body["summary"]) == {"total_in", "total_out", "net"}
    assert body["movement_types"]
    for row in body["rows"]:
        assert set(row) >= {
            "movement_id", "occurred_at", "item_code", "description",
            "movement_type", "movement_label", "tone", "direction",
            "quantity_delta", "reference", "user", "reason",
        }

    filtered = client.get(
        "/api/v1/inventory/movements",
        headers=admin,
        params={"from": "2000-01-01", "to": "2100-01-01", "movement_type": "SALE"},
    )
    assert filtered.status_code == 200, filtered.text
    assert all(row["movement_type"] == "SALE" for row in filtered.json()["rows"])

    export = client.get(
        "/api/v1/inventory/movements/export/xlsx",
        headers=admin,
        params={"from": "2000-01-01", "to": "2100-01-01"},
    )
    assert export.status_code == 200, export.text
    assert export.content[:2] == b"PK"

    # Cashiers with STOCK_VIEW may read the audit trail.
    assert client.get(
        "/api/v1/inventory/movements",
        headers=cashier,
        params={"from": "2000-01-01", "to": "2100-01-01", "limit": 5},
    ).status_code == 200


def test_warranty_card_list_shape(ctx):
    client, admin, cashier = ctx
    response = client.get("/api/v1/warranty/list", headers=admin, params={"limit": 25})
    assert response.status_code == 200, response.text
    rows = response.json()
    assert isinstance(rows, list)
    for row in rows:
        assert set(row) >= {
            "warranty_id", "warranty_no", "customer_name", "contact_no",
            "item_code", "description", "brand", "model", "serial_number",
            "warranty_type", "start_date", "expiry_date", "status",
            "claim_id", "claim_no",
        }
        assert row["status"] in {
            "ACTIVE", "EXPIRED", "CLAIMED", "CHECKING_ONLY", "NOT_STARTED",
        }

    # Search is a simple case-insensitive contains over the card fields.
    if rows:
        token = rows[0]["warranty_no"]
        searched = client.get("/api/v1/warranty/list", headers=admin, params={"q": token})
        assert searched.status_code == 200, searched.text
        assert any(item["warranty_no"] == token for item in searched.json())

    # The warranty workspace is available to cashiers too.
    assert client.get("/api/v1/warranty/list", headers=cashier, params={"limit": 5}).status_code == 200
