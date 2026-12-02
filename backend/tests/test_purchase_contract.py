"""Purchase entry contract.

Contract history
----------------
Purchase entry originally had no buy-cost field: every cashier purchase line
started with ``unit_cost = NULL`` and an Admin completed the cost later
(``PENDING_COST`` workflow).  Commit c62fdd0 added an optional ``unit_cost`` to
``PurchaseLineCreateIn`` so an Admin can enter the cost in the same step and
receive stock with a FIFO lot immediately.

The security boundary did not move: the service only honours ``unit_cost`` when
the caller is on the admin side; a cashier value is discarded server-side (see
``PurchaseService.create_purchase``).  The old assertion
``not hasattr(payload.lines[0], "unit_cost")`` described the pre-c62fdd0 schema
and is obsolete.  The tests below pin the real contract:

* the schema accepts an optional ``unit_cost`` (defaults to ``None``);
* a Cashier POST that includes ``unit_cost`` stores ``NULL`` server-side;
* an Admin POST that includes ``unit_cost`` stores it and completes the line.

The API-level tests use the shared E2E fixture (real PostgreSQL, test15).
"""
import os
from datetime import date
from decimal import Decimal
from pathlib import Path
from uuid import uuid4

import pytest

# Load the real backend settings even when pytest is started from the repo root.
# app/core/config.py resolves ".env" relative to the CURRENT working directory,
# so a repo-root run would otherwise fall back to the built-in
# lovely_tech_pos/change_me default and send test traffic to production-like data.
os.environ.setdefault("LTPOS_ENV_FILE", str(Path(__file__).resolve().parents[1] / ".env"))

from sqlalchemy.engine import make_url  # noqa: E402

from app.core.config import settings  # noqa: E402
from app.schemas.purchases import PurchaseCreateIn, PurchaseLineCreateIn  # noqa: E402
from app.schemas.items import ItemCreateIn, ItemUpdateIn  # noqa: E402

# Safety: never even import the E2E fixture (it connects at import time) unless
# the configured database is a *test* database.  A repo-root pytest run resolves
# ".env" from the CWD and would otherwise point at lovely_tech_pos.
try:
    _DATABASE_NAME = (make_url(settings.database_url).database or "").lower()
except Exception:  # noqa: BLE001
    _DATABASE_NAME = ""
_TARGET_IS_TEST_DB = "test" in _DATABASE_NAME

if _TARGET_IS_TEST_DB:
    from tests.test_e2e_requirements import _db_available, _new_item, ctx  # noqa: F401,E402

    _DB_TESTS_ENABLED = _db_available()
else:
    _new_item = None
    ctx = None
    _DB_TESTS_ENABLED = False


def test_purchase_entry_has_optional_cost_field():
    item_id = uuid4()
    payload = PurchaseCreateIn(
        purchase_date=date(2026, 9, 23),
        lines=[PurchaseLineCreateIn(item_id=item_id, quantity=Decimal("2"))],
    )
    assert payload.lines[0].quantity == Decimal("2")
    # Omitted cost is None; the service decides whether the caller may set it.
    assert payload.lines[0].unit_cost is None


def test_item_master_accepts_optional_sale_price_and_barcode():
    p = ItemCreateIn(description="USB Cable", category_id=uuid4(), item_type_id=uuid4(), master_sale_price=Decimal("750.00"), barcode="955123")
    assert p.master_sale_price == Decimal("750.00")
    assert p.barcode == "955123"


def test_item_update_requires_version_for_stale_edit_protection():
    p = ItemUpdateIn(description="USB Cable", category_id=uuid4(), item_type_id=uuid4(), version=4)
    assert p.version == 4


def test_admin_purchase_payload_accepts_optional_supplier():
    supplier_id = uuid4()
    payload = PurchaseCreateIn(
        purchase_date=date(2026, 9, 23),
        supplier_id=supplier_id,
        lines=[PurchaseLineCreateIn(item_id=uuid4(), quantity=Decimal("2"))],
    )
    assert payload.supplier_id == supplier_id


@pytest.mark.skipif(not _DB_TESTS_ENABLED, reason="test database not reachable or DATABASE_URL is not a test DB")
def test_cashier_purchase_ignores_unit_cost(ctx):  # noqa: F811 - fixture
    """A cashier may send unit_cost, but the service must store NULL."""
    item = _new_item(ctx, headers=ctx["A"])
    response = ctx["c"].post("/api/v1/purchases", headers=ctx["C"], json={
        "purchase_date": date.today().isoformat(),
        "idempotency_key": uuid4().hex,
        "lines": [{"item_id": item["item_id"], "quantity": "2", "unit_cost": "9999.00"}],
    })
    assert response.status_code == 200, response.text
    detail = ctx["c"].get(f"/api/v1/purchases/{response.json()['purchase_id']}", headers=ctx["A"])
    assert detail.status_code == 200, detail.text
    body = detail.json()
    assert body["status"] == "PENDING_COST"
    assert body["lines"][0]["unit_cost"] is None


@pytest.mark.skipif(not _DB_TESTS_ENABLED, reason="test database not reachable or DATABASE_URL is not a test DB")
def test_admin_purchase_stores_unit_cost(ctx):  # noqa: F811 - fixture
    """The admin one-step cost entry path still stores the cost and completes."""
    item = _new_item(ctx, headers=ctx["A"])
    response = ctx["c"].post("/api/v1/purchases", headers=ctx["A"], json={
        "purchase_date": date.today().isoformat(),
        "idempotency_key": uuid4().hex,
        "lines": [{"item_id": item["item_id"], "quantity": "2", "unit_cost": "1500.00"}],
    })
    assert response.status_code == 200, response.text
    assert response.json()["status"] == "COMPLETED"
    detail = ctx["c"].get(f"/api/v1/purchases/{response.json()['purchase_id']}", headers=ctx["A"])
    assert detail.status_code == 200, detail.text
    stored = detail.json()["lines"][0]["unit_cost"]
    assert Decimal(str(stored)) == Decimal("1500")
