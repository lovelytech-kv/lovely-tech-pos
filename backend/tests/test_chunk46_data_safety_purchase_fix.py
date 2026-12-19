"""Chunk 46 — legacy Item Types without a category + purchase date correction.

The source/schema tests always run. The API/DB tests use the shared real
PostgreSQL fixture and are skipped automatically when the test database is not
reachable.
"""
from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal

import pytest
from sqlalchemy import create_engine, text

from app.core.config import settings
from app.schemas.purchases import PurchaseUpdateIn
from tests.test_e2e_requirements import (
    PASSWORD_ADMIN,
    _db_available,
    _ensure_day,
    _new_item,
    ctx,  # noqa: F401,E402 - pytest fixture
)

_DB_TESTS_ENABLED = _db_available()


def test_purchase_update_schema_accepts_date_aliases():
    purchase_date = date(2026, 12, 10)
    by_header = PurchaseUpdateIn(purchase_date=purchase_date, reason="invoice date fix", version=2)
    assert by_header.purchase_date == purchase_date

    # The UI/history edit path historically sent the field as ``date``.
    by_alias = PurchaseUpdateIn(date=purchase_date, reason="invoice date fix", version=2)
    assert by_alias.purchase_date == purchase_date

    with pytest.raises(ValueError):
        PurchaseUpdateIn(reason="missing date")


def test_purchase_service_and_route_write_header_date():
    from pathlib import Path

    service = (Path(__file__).parents[1] / "app" / "services" / "purchases.py").read_text(encoding="utf-8")
    route = (Path(__file__).parents[1] / "app" / "api" / "routes" / "purchases.py").read_text(encoding="utf-8")

    assert "def update_purchase_date" in service
    assert "purchase.purchase_date = new_date" in service
    assert "PURCHASE_DATE_CORRECTED" in service
    assert "@router.put('/{purchase_id}')" in route
    assert "PurchaseUpdateIn" in route


def test_category_manager_surfaces_uncategorized_legacy_types():
    from pathlib import Path

    frontend = (Path(__file__).parents[2] / "frontend" / "src" / "features" / "items" / "CategoryTypeManager.tsx").read_text(encoding="utf-8")
    assert "Uncategorized" in frontend
    assert "category-manager-tag--warning" in frontend
    assert "Uncategorized item types" in frontend
    assert "!type.category_id" in frontend


@pytest.mark.skipif(not _DB_TESTS_ENABLED, reason="test database not reachable")
def test_legacy_item_type_without_category_is_listed_and_can_be_assigned(ctx):  # noqa: F811
    tag = uuid.uuid4().hex[:8]
    created = ctx["c"].post(
        "/api/v1/items/item-types",
        headers=ctx["A"],
        json={"code": f"LEG{tag}", "name": f"Legacy type {tag}", "is_serialized": False, "category_id": ctx["cat"]},
    )
    assert created.status_code == 200, created.text
    type_id = created.json()["id"]

    # Simulate pre-Chunk-42 data: the type exists but has no category.
    engine = create_engine(settings.database_url)
    with engine.begin() as conn:
        conn.execute(text("UPDATE item_types SET category_id = NULL WHERE id = :id"), {"id": type_id})

    masters = ctx["c"].get("/api/v1/items/masters", headers=ctx["A"])
    assert masters.status_code == 200, masters.text
    row = next(t for t in masters.json()["item_types"] if t["id"] == type_id)
    assert row["category_id"] is None

    # The Add Item form can still use the legacy type without crashing.
    item = ctx["c"].post(
        "/api/v1/items",
        headers=ctx["A"],
        json={"description": f"Legacy item {tag}", "category_id": ctx["cat"], "item_type_id": type_id},
    )
    assert item.status_code == 200, item.text

    # Admin can edit the legacy type and assign a category.
    updated = ctx["c"].put(
        f"/api/v1/items/item-types/{type_id}",
        headers=ctx["A"],
        json={"code": f"LEG{tag}", "name": f"Legacy type {tag}", "is_serialized": False, "category_id": ctx["cat"]},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["category_id"] == ctx["cat"]


@pytest.mark.skipif(not _DB_TESTS_ENABLED, reason="test database not reachable")
def test_purchase_date_edit_updates_database_and_audit(ctx):  # noqa: F811
    item = _new_item(ctx)
    original = "2026-01-05"
    corrected = "2026-02-10"
    created = ctx["c"].post(
        "/api/v1/purchases",
        headers=ctx["A"],
        json={
            "purchase_date": original,
            "reference_no": f"CH46-{uuid.uuid4().hex[:6]}",
            "idempotency_key": uuid.uuid4().hex,
            "lines": [{"item_id": item["item_id"], "quantity": "2", "unit_cost": "150.00"}],
        },
    )
    assert created.status_code == 200, created.text
    purchase_id = created.json()["purchase_id"]

    detail = ctx["c"].get(f"/api/v1/purchases/{purchase_id}", headers=ctx["A"])
    assert detail.status_code == 200, detail.text
    version = detail.json()["version"]

    edited = ctx["c"].put(
        f"/api/v1/purchases/{purchase_id}",
        headers=ctx["A"],
        params={"admin_password": PASSWORD_ADMIN},
        json={"date": corrected, "purchase_date": corrected, "version": version, "reason": "Supplier invoice date corrected"},
    )
    assert edited.status_code == 200, edited.text
    assert edited.json()["purchase_date"] == corrected

    # API detail and history both show the corrected document date.
    detail = ctx["c"].get(f"/api/v1/purchases/{purchase_id}", headers=ctx["A"])
    assert detail.json()["purchase_date"] == corrected
    assert all(line["line_date"] == corrected for line in detail.json()["lines"])

    history = ctx["c"].get("/api/v1/purchases/history", headers=ctx["A"])
    assert history.status_code == 200, history.text
    assert any(row["purchase_id"] == purchase_id and row["purchase_date"] == corrected for row in history.json())

    # Real database proof: the purchases row itself moved, not just the response.
    engine = create_engine(settings.database_url)
    with engine.connect() as conn:
        stored = conn.execute(
            text("SELECT purchase_date FROM purchases WHERE id = :id"), {"id": purchase_id}
        ).scalar_one()
        audit = conn.execute(
            text(
                "SELECT before_json, after_json FROM audit_log "
                "WHERE action_type = 'PURCHASE_DATE_CORRECTED' AND entity_type = 'PURCHASE' AND entity_id = :id"
            ),
            {"id": purchase_id},
        ).first()
    assert str(stored) == corrected
    assert audit is not None
    assert audit[0]["purchase_date"] == original
    assert audit[1]["purchase_date"] == corrected


@pytest.mark.skipif(not _DB_TESTS_ENABLED, reason="test database not reachable")
def test_line_date_correction_also_updates_purchase_header(ctx):  # noqa: F811
    """The Purchase History Date action edits a line; the document header must move too."""
    item = _new_item(ctx)
    original = "2026-03-01"
    corrected = "2026-03-15"
    created = ctx["c"].post(
        "/api/v1/purchases",
        headers=ctx["A"],
        json={
            "purchase_date": original,
            "reference_no": f"CH46L-{uuid.uuid4().hex[:6]}",
            "idempotency_key": uuid.uuid4().hex,
            "lines": [{"item_id": item["item_id"], "quantity": "1", "unit_cost": "99.00"}],
        },
    )
    assert created.status_code == 200, created.text
    purchase_id = created.json()["purchase_id"]

    detail = ctx["c"].get(f"/api/v1/purchases/{purchase_id}", headers=ctx["A"]).json()
    line = detail["lines"][0]
    edited = ctx["c"].post(
        "/api/v1/purchases/correct-date",
        headers=ctx["A"],
        params={"admin_password": PASSWORD_ADMIN},
        json={
            "purchase_line_id": line["purchase_line_id"],
            "version": line["version"],
            "line_date": corrected,
            "reason": "Wrong date entered on purchase",
        },
    )
    assert edited.status_code == 200, edited.text

    detail = ctx["c"].get(f"/api/v1/purchases/{purchase_id}", headers=ctx["A"]).json()
    assert detail["purchase_date"] == corrected
    assert detail["lines"][0]["line_date"] == corrected

    engine = create_engine(settings.database_url)
    with engine.connect() as conn:
        stored = conn.execute(
            text("SELECT purchase_date FROM purchases WHERE id = :id"), {"id": purchase_id}
        ).scalar_one()
        audit = conn.execute(
            text(
                "SELECT COUNT(*) FROM audit_log "
                "WHERE action_type = 'PURCHASE_DATE_CORRECTED' AND entity_type = 'PURCHASE' AND entity_id = :id"
            ),
            {"id": purchase_id},
        ).scalar_one()
    assert str(stored) == corrected
    assert audit == 1


@pytest.mark.skipif(not _DB_TESTS_ENABLED, reason="test database not reachable")
def test_purchase_date_correction_replays_fifo_and_refreshes_sale_cost(ctx):  # noqa: F811
    """A date change can reorder lots, so FIFO/profit must be recalculated (Req. 05)."""
    item = _new_item(ctx)
    _ensure_day(ctx)

    def buy(purchase_date: str, cost: str) -> str:
        response = ctx["c"].post(
            "/api/v1/purchases",
            headers=ctx["A"],
            json={
                "purchase_date": purchase_date,
                "idempotency_key": uuid.uuid4().hex,
                "lines": [{"item_id": item["item_id"], "quantity": "10", "unit_cost": cost}],
            },
        )
        assert response.status_code == 200, response.text
        return response.json()["purchase_id"]

    first_purchase = buy("2026-04-10", "100.00")
    buy("2026-04-20", "200.00")
    first_detail = ctx["c"].get(f"/api/v1/purchases/{first_purchase}", headers=ctx["A"]).json()
    first_line = first_detail["lines"][0]

    sale = ctx["c"].post(
        "/api/v1/sales",
        headers=ctx["A"],
        json={
            "lines": [{"item_id": item["item_id"], "quantity": "12", "unit_price": "300.00"}],
            "payments": [{"method": "CASH", "amount": "3600.00"}],
            "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert sale.status_code == 200, sale.text
    sale_id = sale.json()["sale_id"]
    assert Decimal(str(sale.json()["total_cost"])) == Decimal("1400")  # 10 @100 + 2 @200

    # Move the older, cheaper lot after the newer one: FIFO order flips.
    corrected = ctx["c"].post(
        "/api/v1/purchases/correct-date",
        headers=ctx["A"],
        params={"admin_password": PASSWORD_ADMIN},
        json={
            "purchase_line_id": first_line["purchase_line_id"],
            "version": first_line["version"],
            "line_date": "2026-04-25",
            "reason": "Invoice date was entered one lot late",
        },
    )
    assert corrected.status_code == 200, corrected.text

    engine = create_engine(settings.database_url)
    with engine.connect() as conn:
        purchase_date = conn.execute(
            text("SELECT purchase_date FROM purchases WHERE id = :id"), {"id": first_purchase}
        ).scalar_one()
        total_cost = conn.execute(
            text("SELECT total_cost FROM sales WHERE id = :id"), {"id": sale_id}
        ).scalar_one()
    assert str(purchase_date) == "2026-04-25"
    # 10 @200 + 2 @100 = 2200 after the replay.
    assert Decimal(str(total_cost)) == Decimal("2200")


