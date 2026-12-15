"""Chunk 1 regression tests: security audit findings C-01..C-06 and B-01/B-02.

All database tests use the shared real PostgreSQL fixture (test DB) and are
skipped automatically when the test database is unreachable.
"""
from __future__ import annotations

import uuid
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal as D
from pathlib import Path

import pytest
from sqlalchemy import create_engine, func, select, text

from app.core.config import settings
from app.db.session import get_session_factory
from app.models.master import Item, ItemBarcode, Role, User
from app.security.passwords import hash_password
from app.services.role_seed import CASHIER_PERMISSION_CODES
from tests.test_e2e_requirements import (  # noqa: F401
    PASSWORD_ADMIN,
    _db_available,
    _ensure_day,
    _new_item,
    _purchase,
    _sale,
    ctx,
)

pytestmark = pytest.mark.skipif(not _db_available(), reason="PostgreSQL is not reachable")
API = "/api/v1"
ROOT = Path(__file__).resolve().parents[2]
BACKEND = ROOT / "backend"
PASSWORD_NEW = "Chunk1CashierPass#2026"


def _new_cashier(ctx, *, include_return: bool, exclude=()):  # noqa: F811
    db = get_session_factory()()
    try:
        admin = db.scalar(select(User).where(User.username == ctx["admin_user"]))
        role = db.scalar(select(Role).where(func.upper(Role.code) == "CASHIER"))
        assert admin is not None and role is not None
        permissions = set(CASHIER_PERMISSION_CODES) - set(exclude)
        if include_return:
            permissions.add("RETURN_CREATE")
        username = f"chunk1_cashier_{uuid.uuid4().hex[:10]}"
        user = User(
            username=username,
            password_hash=hash_password(PASSWORD_NEW),
            display_name="Chunk1 Cashier",
            role_id=role.id,
            branch_id=admin.branch_id,
            is_active=True,
            must_change_password=False,
            override_permissions=sorted(permissions),
        )
        db.add(user)
        db.commit()
    finally:
        db.close()
    login = ctx["c"].post(f"{API}/auth/login", json={"username": username, "password": PASSWORD_NEW})
    assert login.status_code == 200, login.text
    return {"Authorization": f"Bearer {login.json()['access_token']}"}


def _sale_detail(ctx, sale_id, headers):
    r = ctx["c"].get(f"{API}/sales/{sale_id}", headers=headers)
    assert r.status_code == 200, r.text
    return r.json()


def _stock(ctx, item):
    r = ctx["c"].get(f"{API}/inventory/items/search", params={"q": item["item_code"]}, headers=ctx["C"])
    assert r.status_code == 200, r.text
    row = next(x for x in r.json() if str(x["item_id"]) == str(item["item_id"]))
    return D(str(row.get("stock_quantity", row.get("quantity_on_hand", row.get("stock")))))


def _purchase_as_of_utc_today(ctx, item_id, qty, unit_cost):
    """Create a purchase dated UTC today so FIFO consumes it at any local hour."""
    c = ctx["c"]
    r = c.post(f"{API}/purchases", headers=ctx["C"], json={
        "purchase_date": datetime.now(timezone.utc).date().isoformat(),
        "reference_no": f"C1-{uuid.uuid4().hex[:6]}",
        "lines": [{"item_id": item_id, "quantity": str(qty)}],
        "idempotency_key": uuid.uuid4().hex,
    })
    assert r.status_code == 200, r.text
    pid = r.json()["purchase_id"]
    pending = [x for x in c.get(f"{API}/purchases/pending-costs", headers=ctx["A"]).json() if x["purchase_id"] == pid]
    assert len(pending) == 1
    line = pending[0]
    done = c.post(f"{API}/purchases/complete-cost", headers=ctx["A"], json={
        "purchase_id": pid, "purchase_line_id": line["purchase_line_id"], "unit_cost": str(unit_cost),
        "version": line["version"], "purchase_version": line["purchase_version"],
    })
    assert done.status_code == 200, done.text


def _return_body(sale_id, line_id, quantity="1", **extra):
    body = {
        "original_sale_id": sale_id,
        "lines": [{"sale_line_id": line_id, "quantity": quantity, "condition": "GOOD"}],
        "return_charge": "0",
        "idempotency_key": uuid.uuid4().hex,
    }
    body.update(extra)
    return body


# ---------------------------------------------------------------------------
# C-01 — FIFO repair cost leak
# ---------------------------------------------------------------------------
def test_c01_repair_fifo_cost_redacted_for_cashier_only(ctx):  # noqa: F811
    c = ctx["c"]
    _ensure_day(ctx)
    part = _new_item(ctx)
    _purchase_as_of_utc_today(ctx, part["item_id"], 5, 1500)
    rep = c.post(f"{API}/repairs", headers=ctx["C"], json={
        "device_brand": "Samsung", "model": "A15", "customer_name": "Cost Leak",
        "contact_no": "0771234567", "reported_fault": "Display", "estimated_amount": "5000",
    })
    assert rep.status_code == 200, rep.text
    rid = rep.json()["repair_id"]

    part_added = c.post(f"{API}/repairs/{rid}/part", headers=ctx["C"], json={
        "item_id": part["item_id"], "quantity": "1", "charge_amount": "4000",
    })
    assert part_added.status_code == 200, part_added.text
    assert part_added.json()["fifo_cost"] is None

    cashier_detail = c.get(f"{API}/repairs/{rid}", headers=ctx["C"])
    assert cashier_detail.status_code == 200, cashier_detail.text
    assert cashier_detail.json()["parts"][0]["fifo_cost"] is None

    admin_detail = c.get(f"{API}/repairs/{rid}", headers=ctx["A"])
    assert admin_detail.status_code == 200, admin_detail.text
    assert D(str(admin_detail.json()["parts"][0]["fifo_cost"])) == D("1500")

    # The persisted DB value is untouched; only the response is redacted.
    engine = create_engine(settings.database_url)
    with engine.connect() as conn:
        stored = conn.execute(
            text("SELECT fifo_cost FROM repair_parts WHERE repair_id = :id"), {"id": rid}
        ).scalar_one()
    assert D(str(stored)) == D("1500")

    admin_added = c.post(f"{API}/repairs/{rid}/part", headers=ctx["A"], json={
        "item_id": part["item_id"], "quantity": "1", "charge_amount": "4000",
    })
    assert admin_added.status_code == 200, admin_added.text
    assert D(str(admin_added.json()["fifo_cost"])) == D("1500")


# ---------------------------------------------------------------------------
# C-02 — Purchase supplier leak to cashier
# ---------------------------------------------------------------------------
def test_c02_purchase_supplier_hidden_from_cashier(ctx):  # noqa: F811
    c = ctx["c"]
    item = _new_item(ctx)
    supplier = c.post(f"{API}/admin/suppliers", headers=ctx["A"], json={"name": f"Sup {uuid.uuid4().hex[:8]}"})
    assert supplier.status_code == 200, supplier.text
    supplier_id = supplier.json()["supplier_id"]
    ref = f"SUPL-{uuid.uuid4().hex[:6]}"
    created = c.post(f"{API}/purchases", headers=ctx["A"], json={
        "purchase_date": date.today().isoformat(),
        "reference_no": ref,
        "supplier_id": supplier_id,
        "idempotency_key": uuid.uuid4().hex,
        "lines": [{"item_id": item["item_id"], "quantity": "1", "unit_cost": "100"}],
    })
    assert created.status_code == 200, created.text
    purchase_id = created.json()["purchase_id"]

    cashier_detail = c.get(f"{API}/purchases/{purchase_id}", headers=ctx["C"])
    assert cashier_detail.status_code == 200, cashier_detail.text
    assert cashier_detail.json()["supplier_id"] is None
    assert cashier_detail.json()["supplier_name"] is None

    cashier_list = c.get(f"{API}/purchases", params={"q": ref}, headers=ctx["C"])
    assert cashier_list.status_code == 200, cashier_list.text
    row = next(x for x in cashier_list.json() if x["purchase_id"] == purchase_id)
    assert row["supplier_id"] is None and row["supplier_name"] is None

    admin_detail = c.get(f"{API}/purchases/{purchase_id}", headers=ctx["A"])
    assert admin_detail.status_code == 200, admin_detail.text
    assert admin_detail.json()["supplier_id"] == supplier_id
    assert admin_detail.json()["supplier_name"] == supplier.json()["name"]


# ---------------------------------------------------------------------------
# C-03 — Cashier return permission + cross-cashier sale leak
# ---------------------------------------------------------------------------
def test_c03_return_create_not_in_default_cashier_seed():
    assert "RETURN_CREATE" not in CASHIER_PERMISSION_CODES


def test_c03_return_routes_require_return_create_permission(ctx):  # noqa: F811
    c = ctx["c"]
    _ensure_day(ctx)
    item = _new_item(ctx)
    _purchase(ctx, item["item_id"], 2, 100)
    sale = _sale(ctx, ctx["A"], item["item_id"], 300).json()
    line_id = _sale_detail(ctx, sale["sale_id"], ctx["A"])["lines"][0]["sale_line_id"]

    denied = _new_cashier(ctx, include_return=False)
    body = _return_body(sale["sale_id"], line_id)
    assert c.post(f"{API}/returns", headers=denied, json=body).status_code == 403
    exchange = c.post(f"{API}/exchanges/process", headers=denied, json={
        "original_sale_id": sale["sale_id"],
        "return_lines": [{"sale_line_id": line_id, "quantity": "1", "condition": "GOOD"}],
        "new_lines": [{"item_id": item["item_id"], "quantity": "1", "unit_price": "300"}],
        "reason": "exchange test",
        "idempotency_key": uuid.uuid4().hex,
    })
    assert exchange.status_code == 403
    assert c.get(f"{API}/exchanges", headers=denied).status_code == 403
    assert c.get(f"{API}/sales/exchange-search", params={"q": sale["invoice_no"]}, headers=denied).status_code == 403

    granted = _new_cashier(ctx, include_return=True)
    assert c.get(f"{API}/sales/exchange-search", params={"q": sale["invoice_no"]}, headers=granted).status_code == 200


def test_c03_cashier_cannot_read_other_cashiers_sale_or_exchange_search(ctx):  # noqa: F811
    c = ctx["c"]
    _ensure_day(ctx)
    item = _new_item(ctx)
    _purchase(ctx, item["item_id"], 4, 100)
    admin_sale = _sale(ctx, ctx["A"], item["item_id"], 500).json()
    cashier = _new_cashier(ctx, include_return=True)
    own_sale = _sale(ctx, cashier, item["item_id"], 500).json()

    assert c.get(f"{API}/sales/{admin_sale['sale_id']}", headers=cashier).status_code == 403
    assert c.get(f"{API}/sales/{admin_sale['sale_id']}", headers=ctx["A"]).status_code == 200
    assert c.get(f"{API}/sales/{own_sale['sale_id']}", headers=cashier).status_code == 200

    search_admin = c.get(f"{API}/sales/exchange-search", params={"q": admin_sale["invoice_no"]}, headers=cashier)
    assert search_admin.status_code == 200, search_admin.text
    assert all(x["sale_id"] != admin_sale["sale_id"] for x in search_admin.json())
    search_own = c.get(f"{API}/sales/exchange-search", params={"q": own_sale["invoice_no"]}, headers=cashier)
    assert any(x["sale_id"] == own_sale["sale_id"] for x in search_own.json())
    search_all = c.get(f"{API}/sales/exchange-search", params={"q": admin_sale["invoice_no"]}, headers=ctx["A"])
    assert any(x["sale_id"] == admin_sale["sale_id"] for x in search_all.json())


# ---------------------------------------------------------------------------
# C-04 — Duplicate line over-return
# ---------------------------------------------------------------------------
def test_c04_duplicate_sale_line_entries_cannot_over_return(ctx):  # noqa: F811
    c = ctx["c"]
    _ensure_day(ctx)
    item = _new_item(ctx)
    _purchase(ctx, item["item_id"], 3, 100)
    cashier = _new_cashier(ctx, include_return=True)
    sale = _sale(ctx, cashier, item["item_id"], 200, qty=2)
    assert sale.status_code == 200, sale.text
    sale_id = sale.json()["sale_id"]
    line_id = _sale_detail(ctx, sale_id, cashier)["lines"][0]["sale_line_id"]
    stock_after_sale = _stock(ctx, item)

    engine = create_engine(settings.database_url)

    def return_count():
        with engine.connect() as conn:
            return conn.execute(
                text("SELECT COUNT(*) FROM returns WHERE original_sale_id = :id"), {"id": sale_id}
            ).scalar_one()

    rejected = c.post(f"{API}/returns", headers=cashier, json={
        "original_sale_id": sale_id,
        "lines": [
            {"sale_line_id": line_id, "quantity": "2", "condition": "GOOD"},
            {"sale_line_id": line_id, "quantity": "2", "condition": "GOOD"},
        ],
        "return_charge": "0",
        "idempotency_key": uuid.uuid4().hex,
    })
    assert rejected.status_code in (400, 422), rejected.text
    assert _stock(ctx, item) == stock_after_sale
    assert return_count() == 0

    # Mixed conditions for one sale line are rejected rather than half-applied.
    mixed = c.post(f"{API}/returns", headers=cashier, json={
        "original_sale_id": sale_id,
        "lines": [
            {"sale_line_id": line_id, "quantity": "1", "condition": "GOOD"},
            {"sale_line_id": line_id, "quantity": "1", "condition": "DAMAGED"},
        ],
        "return_charge": "0",
        "idempotency_key": uuid.uuid4().hex,
    })
    assert mixed.status_code == 400, mixed.text
    assert _stock(ctx, item) == stock_after_sale
    assert return_count() == 0

    # Duplicate valid entries aggregate into one quantity and refund correctly.
    accepted = c.post(f"{API}/returns", headers=cashier, json={
        "original_sale_id": sale_id,
        "lines": [
            {"sale_line_id": line_id, "quantity": "1", "condition": "GOOD"},
            {"sale_line_id": line_id, "quantity": "1", "condition": "GOOD"},
        ],
        "return_charge": "0",
        "idempotency_key": uuid.uuid4().hex,
    })
    assert accepted.status_code == 200, accepted.text
    assert D(str(accepted.json()["refund_total"])) == D("400")
    assert _stock(ctx, item) == stock_after_sale + D("2")


# ---------------------------------------------------------------------------
# C-05 — Return/exchange timestamp bypass
# ---------------------------------------------------------------------------
def test_c05_cashier_timestamp_is_server_authoritative_and_future_rejected(ctx):  # noqa: F811
    c = ctx["c"]
    _ensure_day(ctx)
    item = _new_item(ctx)
    _purchase(ctx, item["item_id"], 4, 100)
    cashier = _new_cashier(ctx, include_return=True)
    sale = _sale(ctx, cashier, item["item_id"], 300, qty=2).json()
    line_id = _sale_detail(ctx, sale["sale_id"], cashier)["lines"][0]["sale_line_id"]
    past = (datetime.now(timezone.utc) - timedelta(days=2)).isoformat()
    future = (datetime.now(timezone.utc) + timedelta(days=2)).isoformat()

    before = datetime.now(timezone.utc)
    ret = c.post(f"{API}/returns", headers=cashier, json=_return_body(
        sale["sale_id"], line_id, return_datetime=past,
    ))
    assert ret.status_code == 200, ret.text
    return_id = ret.json()["return_id"]
    after = datetime.now(timezone.utc)
    engine = create_engine(settings.database_url)
    with engine.connect() as conn:
        stamped = conn.execute(
            text("SELECT return_datetime FROM returns WHERE id = :id"), {"id": return_id}
        ).scalar_one()
    if stamped.tzinfo is None:
        stamped = stamped.replace(tzinfo=timezone.utc)
    assert before - timedelta(minutes=1) <= stamped <= after + timedelta(minutes=1)

    rejected = c.post(f"{API}/returns", headers=cashier, json=_return_body(
        sale["sale_id"], line_id, return_datetime=future,
    ))
    assert rejected.status_code == 400, rejected.text


def test_c05_admin_timestamp_override_requires_reason_and_is_audited(ctx):  # noqa: F811
    c = ctx["c"]
    _ensure_day(ctx)
    item = _new_item(ctx)
    _purchase(ctx, item["item_id"], 4, 100)
    cashier = _new_cashier(ctx, include_return=True)
    sale = _sale(ctx, cashier, item["item_id"], 300, qty=2).json()
    line_id = _sale_detail(ctx, sale["sale_id"], cashier)["lines"][0]["sale_line_id"]
    backdated = (datetime.now(timezone.utc) - timedelta(days=2)).replace(microsecond=0)

    missing_reason = c.post(f"{API}/returns", headers=ctx["A"], json=_return_body(
        sale["sale_id"], line_id, return_datetime=backdated.isoformat(), admin_override=True,
    ))
    assert missing_reason.status_code == 400, missing_reason.text

    ok = c.post(f"{API}/returns", headers=ctx["A"], json=_return_body(
        sale["sale_id"], line_id, return_datetime=backdated.isoformat(),
        admin_override=True, reason="backdated invoice",
    ))
    assert ok.status_code == 200, ok.text
    return_id = ok.json()["return_id"]
    engine = create_engine(settings.database_url)
    with engine.connect() as conn:
        stamped = conn.execute(
            text("SELECT return_datetime FROM returns WHERE id = :id"), {"id": return_id}
        ).scalar_one()
        audit = conn.execute(
            text(
                "SELECT before_json, after_json FROM audit_log "
                "WHERE action_type = 'RETURN_ADMIN_OVERRIDE' AND entity_id = :id"
            ),
            {"id": return_id},
        ).first()
    if stamped.tzinfo is None:
        stamped = stamped.replace(tzinfo=timezone.utc)
    assert abs((stamped - backdated).total_seconds()) < 1
    assert audit is not None
    assert "return_datetime" in audit[0] and "return_datetime" in audit[1]


def test_c05_exchange_timestamps_are_server_authoritative_and_future_rejected(ctx):  # noqa: F811
    c = ctx["c"]
    _ensure_day(ctx)
    item = _new_item(ctx)
    _purchase(ctx, item["item_id"], 4, 100)
    cashier = _new_cashier(ctx, include_return=True)
    sale = _sale(ctx, cashier, item["item_id"], 300, qty=2).json()
    line_id = _sale_detail(ctx, sale["sale_id"], cashier)["lines"][0]["sale_line_id"]
    future = (datetime.now(timezone.utc) + timedelta(days=2)).isoformat()
    past = (datetime.now(timezone.utc) - timedelta(days=2)).isoformat()

    rejected = c.post(f"{API}/exchanges/process", headers=cashier, json={
        "original_sale_id": sale["sale_id"],
        "return_lines": [{"sale_line_id": line_id, "quantity": "1", "condition": "GOOD"}],
        "new_lines": [{"item_id": item["item_id"], "quantity": "1", "unit_price": "300"}],
        "reason": "future exchange",
        "exchange_datetime": future,
        "idempotency_key": uuid.uuid4().hex,
    })
    assert rejected.status_code == 400, rejected.text

    ok = c.post(f"{API}/exchanges/process", headers=cashier, json={
        "original_sale_id": sale["sale_id"],
        "return_lines": [{"sale_line_id": line_id, "quantity": "1", "condition": "GOOD"}],
        "new_lines": [{"item_id": item["item_id"], "quantity": "1", "unit_price": "300"}],
        "reason": "normal exchange",
        "exchange_datetime": past,
        "sale_datetime": past,
        "idempotency_key": uuid.uuid4().hex,
    })
    assert ok.status_code == 200, ok.text
    engine = create_engine(settings.database_url)
    with engine.connect() as conn:
        sale_dt = conn.execute(
            text("SELECT sale_datetime FROM sales WHERE id = :id"), {"id": ok.json()["sale_id"]}
        ).scalar_one()
    if sale_dt.tzinfo is None:
        sale_dt = sale_dt.replace(tzinfo=timezone.utc)
    assert sale_dt >= datetime.now(timezone.utc) - timedelta(minutes=2)


# ---------------------------------------------------------------------------
# C-06 — Refund amount override
# ---------------------------------------------------------------------------
def test_c06_default_refund_ignores_client_amount_and_caps_remaining_value(ctx):  # noqa: F811
    c = ctx["c"]
    _ensure_day(ctx)
    item = _new_item(ctx)
    _purchase(ctx, item["item_id"], 6, 100)
    cashier = _new_cashier(ctx, include_return=True)
    sale = _sale(ctx, cashier, item["item_id"], 200, qty=2).json()
    line_id = _sale_detail(ctx, sale["sale_id"], cashier)["lines"][0]["sale_line_id"]

    first = c.post(f"{API}/returns", headers=cashier, json={
        "original_sale_id": sale["sale_id"],
        "lines": [{"sale_line_id": line_id, "quantity": "1", "condition": "GOOD", "refund_amount": "1"}],
        "return_charge": "0",
        "idempotency_key": uuid.uuid4().hex,
    })
    assert first.status_code == 200, first.text
    assert D(str(first.json()["refund_total"])) == D("200")

    # Admin override made the first refund larger than half the line; the
    # automatic second refund is capped to the remaining line value.
    sale2 = _sale(ctx, cashier, item["item_id"], 200, qty=2).json()
    line2 = _sale_detail(ctx, sale2["sale_id"], cashier)["lines"][0]["sale_line_id"]
    big = c.post(f"{API}/returns", headers=ctx["A"], json={
        "original_sale_id": sale2["sale_id"],
        "lines": [{"sale_line_id": line2, "quantity": "1", "condition": "GOOD", "refund_amount": "300"}],
        "return_charge": "0",
        "reason": "goodwill partial refund",
        "admin_override": True,
        "admin_password": PASSWORD_ADMIN,
        "idempotency_key": uuid.uuid4().hex,
    })
    assert big.status_code == 200, big.text
    assert D(str(big.json()["refund_total"])) == D("300")
    second = c.post(f"{API}/returns", headers=cashier, json=_return_body(sale2["sale_id"], line2))
    assert second.status_code == 200, second.text
    assert D(str(second.json()["refund_total"])) == D("100")


def test_c06_refund_override_requires_admin_reauth_reason_and_cap(ctx):  # noqa: F811
    c = ctx["c"]
    _ensure_day(ctx)
    item = _new_item(ctx)
    _purchase(ctx, item["item_id"], 4, 100)
    cashier = _new_cashier(ctx, include_return=True)
    sale = _sale(ctx, cashier, item["item_id"], 200, qty=2).json()
    line_id = _sale_detail(ctx, sale["sale_id"], cashier)["lines"][0]["sale_line_id"]

    base = {
        "original_sale_id": sale["sale_id"],
        "lines": [{"sale_line_id": line_id, "quantity": "1", "condition": "GOOD", "refund_amount": "50"}],
        "return_charge": "0",
        "idempotency_key": uuid.uuid4().hex,
    }
    # Non-admin cannot perform the refund override.
    cashier_with_return = _new_cashier(ctx, include_return=True)
    denied = c.post(f"{API}/returns", headers=cashier_with_return, json={
        **base, "reason": "cashier override", "admin_override": True, "admin_password": PASSWORD_NEW,
    })
    assert denied.status_code == 403, denied.text

    # Admin override with custom refund needs a reason and a valid re-auth.
    assert c.post(f"{API}/returns", headers=ctx["A"], json={
        **base, "admin_override": True, "admin_password": PASSWORD_ADMIN,
    }).status_code == 400
    assert c.post(f"{API}/returns", headers=ctx["A"], json={
        **base, "reason": "custom refund", "admin_override": True,
    }).status_code == 401
    assert c.post(f"{API}/returns", headers=ctx["A"], json={
        **base, "reason": "custom refund", "admin_override": True, "admin_password": "wrong",
    }).status_code == 401

    over_cap = c.post(f"{API}/returns", headers=ctx["A"], json={
        "original_sale_id": sale["sale_id"],
        "lines": [{"sale_line_id": line_id, "quantity": "1", "condition": "GOOD", "refund_amount": "500"}],
        "return_charge": "0",
        "reason": "too much",
        "admin_override": True,
        "admin_password": PASSWORD_ADMIN,
        "idempotency_key": uuid.uuid4().hex,
    })
    assert over_cap.status_code == 400, over_cap.text

    ok = c.post(f"{API}/returns", headers=ctx["A"], json={
        **base, "reason": "goodwill partial refund", "admin_override": True,
        "admin_password": PASSWORD_ADMIN,
    })
    assert ok.status_code == 200, ok.text
    assert D(str(ok.json()["refund_total"])) == D("50")
    engine = create_engine(settings.database_url)
    with engine.connect() as conn:
        audit = conn.execute(
            text(
                "SELECT before_json, after_json FROM audit_log "
                "WHERE action_type = 'RETURN_ADMIN_OVERRIDE' AND entity_id = :id"
            ),
            {"id": ok.json()["return_id"]},
        ).first()
    assert audit is not None
    assert audit[0]["refund_total"] != audit[1]["refund_total"]
    assert audit[1]["refund_overridden"] is True


# ---------------------------------------------------------------------------
# B-01 — Items admin list cap (>200) + barcode search
# ---------------------------------------------------------------------------
def test_b01_admin_list_is_not_capped_at_200_and_searches_barcodes(ctx):  # noqa: F811
    c = ctx["c"]
    tag = uuid.uuid4().hex[:8]
    prefix = f"B01-{tag}"
    db = get_session_factory()()
    try:
        old_time = datetime.now(timezone.utc) - timedelta(days=1)
        for index in range(205):
            db.add(Item(
                item_code=f"B01{tag}{index:03d}",
                description=f"{prefix}-{index:03d}",
                category_id=uuid.UUID(str(ctx["cat"])),
                item_type_id=uuid.UUID(str(ctx["ity"])),
                item_kind="POS",
                is_active=True,
                created_at=old_time,
                updated_at=old_time,
            ))
        db.flush()
        batch_item = db.scalar(select(Item).where(Item.description == f"{prefix}-100"))
        barcode = f"BC{tag}{uuid.uuid4().hex[:6]}"
        db.add(ItemBarcode(item_id=batch_item.id, barcode=barcode, is_primary=False))
        db.commit()
        batch_item_id = str(batch_item.id)
    finally:
        db.close()

    newest = _new_item(ctx, headers=ctx["A"])
    # Rename the newest item's description to the same prefix via direct DB.
    db = get_session_factory()()
    try:
        row = db.get(Item, uuid.UUID(newest["item_id"]))
        row.description = f"{prefix}-newest"
        db.commit()
    finally:
        db.close()

    listed = c.get(f"{API}/items/admin-list", params={"kind": "POS", "q": prefix}, headers=ctx["A"])
    assert listed.status_code == 200, listed.text
    rows = listed.json()
    assert isinstance(rows, list)
    ids = {str(x["item_id"]) for x in rows}
    assert len(rows) == 206
    assert newest["item_id"] in ids and batch_item_id in ids
    assert str(rows[0]["item_id"]) == newest["item_id"]

    by_barcode = c.get(f"{API}/items/admin-list", params={"q": barcode}, headers=ctx["A"])
    assert by_barcode.status_code == 200, by_barcode.text
    assert [str(x["item_id"]) for x in by_barcode.json()] == [batch_item_id]

    page1 = c.get(f"{API}/items/admin-list", params={"kind": "POS", "q": prefix, "limit": 7, "offset": 0}, headers=ctx["A"])
    page2 = c.get(f"{API}/items/admin-list", params={"kind": "POS", "q": prefix, "limit": 7, "offset": 7}, headers=ctx["A"])
    assert len(page1.json()) == 7 and len(page2.json()) == 7
    assert not ({x["item_id"] for x in page1.json()} & {x["item_id"] for x in page2.json()})


# ---------------------------------------------------------------------------
# B-02 — Purchase edit save persistence + modal feedback contract
# ---------------------------------------------------------------------------
def test_b02_supplier_assignment_persists_and_bumps_purchase_version(ctx):  # noqa: F811
    c = ctx["c"]
    item = _new_item(ctx)
    supplier = c.post(f"{API}/admin/suppliers", headers=ctx["A"], json={"name": f"B02 Sup {uuid.uuid4().hex[:6]}"})
    assert supplier.status_code == 200, supplier.text
    supplier_id = supplier.json()["supplier_id"]
    created = c.post(f"{API}/purchases", headers=ctx["A"], json={
        "purchase_date": date.today().isoformat(),
        "reference_no": f"B02-{uuid.uuid4().hex[:6]}",
        "idempotency_key": uuid.uuid4().hex,
        "lines": [{"item_id": item["item_id"], "quantity": "1", "unit_cost": "100"}],
    })
    assert created.status_code == 200, created.text
    purchase_id = created.json()["purchase_id"]
    before = c.get(f"{API}/purchases/{purchase_id}", headers=ctx["A"]).json()
    assert before["supplier_id"] is None

    wrong = c.put(f"{API}/purchases/{purchase_id}/supplier", headers=ctx["A"], params={
        "supplier_id": supplier_id, "version": before["version"], "admin_password": "wrong",
    })
    assert wrong.status_code == 401, wrong.text
    assert c.put(f"{API}/purchases/{purchase_id}/supplier", headers=ctx["C"], params={
        "supplier_id": supplier_id, "version": before["version"], "admin_password": PASSWORD_ADMIN,
    }).status_code == 403

    saved = c.put(f"{API}/purchases/{purchase_id}/supplier", headers=ctx["A"], params={
        "supplier_id": supplier_id, "version": before["version"], "admin_password": PASSWORD_ADMIN,
    })
    assert saved.status_code == 200, saved.text
    after = c.get(f"{API}/purchases/{purchase_id}", headers=ctx["A"]).json()
    assert after["supplier_id"] == supplier_id
    assert after["supplier_name"] == supplier.json()["name"]
    assert after["version"] == before["version"] + 1

    # Stale version from before the save is now rejected.
    stale = c.put(f"{API}/purchases/{purchase_id}/supplier", headers=ctx["A"], params={
        "supplier_id": supplier_id, "version": before["version"], "admin_password": PASSWORD_ADMIN,
    })
    assert stale.status_code == 409, stale.text


def test_b02_purchase_correction_modal_shows_inline_feedback_and_refreshes():
    frontend = (BACKEND.parent / "frontend" / "src" / "features" / "purchases" / "Purchases.tsx").read_text(encoding="utf-8")
    route = (BACKEND / "app" / "api" / "routes" / "purchases.py").read_text(encoding="utf-8")
    assert "correctionError" in frontend and "correctionSuccess" in frontend
    assert "role=\"alert\"" in frontend and "role=\"status\"" in frontend
    assert "Enter your Admin account password" in frontend
    assert "await reloadDetail(correction.purchaseId)" in frontend
    assert "require_admin_reauth" in route
    assert "purchase.version += 1" in route
