"""Chunk 16g tests for GET /api/v1/returns list endpoint and enriched GET /returns/{id}."""
from __future__ import annotations

import uuid

import pytest
from sqlalchemy import func, select

from app.db.session import get_session_factory
from app.models.master import Role, User
from app.security.passwords import hash_password
from app.services.role_seed import CASHIER_PERMISSION_CODES
from tests.test_e2e_requirements import (  # noqa: F401
    _db_available,
    _ensure_day,
    _new_item,
    _purchase,
    _sale,
    ctx,
)

pytestmark = pytest.mark.skipif(not _db_available(), reason="PostgreSQL is not reachable")
API = "/api/v1"
CASHIER_PW = "Chunk16gCashier#2026"


def _login(client, username: str, password: str) -> dict[str, str]:
    res = client.post(f"{API}/auth/login", json={"username": username, "password": password})
    assert res.status_code == 200, res.text
    return {"Authorization": f"Bearer {res.json()['access_token']}"}


def _new_cashier_headers(ctx, *, include_return: bool) -> dict[str, str]:  # noqa: F811
    db = get_session_factory()()
    try:
        admin = db.scalar(select(User).where(User.username == ctx["admin_user"]))
        role = db.scalar(select(Role).where(func.upper(Role.code) == "CASHIER"))
        assert admin is not None and role is not None
        perms = set(CASHIER_PERMISSION_CODES)
        if include_return:
            perms.add("RETURN_CREATE")
        else:
            perms.discard("RETURN_CREATE")
        username = f"chunk16g_c_{uuid.uuid4().hex[:10]}"
        user = User(
            username=username,
            password_hash=hash_password(CASHIER_PW),
            display_name="Chunk16g Cashier",
            role_id=role.id,
            branch_id=admin.branch_id,
            is_active=True,
            must_change_password=False,
            override_permissions=sorted(perms),
        )
        db.add(user)
        db.commit()
    finally:
        db.close()
    return _login(ctx["c"], username, CASHIER_PW)


def test_list_returns_permission_filter_and_enriched_detail(ctx):  # noqa: F811
    client = ctx["c"]
    admin_headers = ctx["A"]
    _ensure_day(ctx)

    denied_headers = _new_cashier_headers(ctx, include_return=False)
    denied = client.get(f"{API}/returns", headers=denied_headers)
    assert denied.status_code == 403

    item = _new_item(ctx)
    _purchase(ctx, item["item_id"], qty="5", unit_cost="400.00")
    sale_res = _sale(ctx, admin_headers, item["item_id"], "1000.00", qty=2)
    assert sale_res.status_code == 200, sale_res.text
    sale = sale_res.json()
    line_id = sale["lines"][0]["sale_line_id"]
    tag = uuid.uuid4().hex[:8]
    reason = f"Chunk16g defect {tag}"

    created = client.post(
        f"{API}/returns",
        headers=admin_headers,
        json={
            "idempotency_key": str(uuid.uuid4()),
            "original_sale_id": sale["sale_id"],
            "lines": [{"sale_line_id": line_id, "quantity": "1", "condition": "GOOD"}],
            "return_charge": "0",
            "reason": reason,
        },
    )
    assert created.status_code == 200, created.text
    ret_id = created.json()["return_id"]
    ret_no = created.json()["return_no"]

    # Initially UNPAID
    listed = client.get(f"{API}/returns?q={tag}&refund_status=UNPAID&entry_type=RETURN", headers=admin_headers)
    assert listed.status_code == 200, listed.text
    body = listed.json()
    assert body["total"] == 1
    assert len(body["items"]) == 1
    row = body["items"][0]
    assert row["return_no"] == ret_no
    assert row["invoice_no"] == sale["invoice_no"]
    assert row["entry_type"] == "RETURN"
    assert row["refund_status"] == "UNPAID"
    assert row["reason"] == reason
    assert float(row["remaining_refund"]) == 1000.0

    # Cashier with RETURN_CREATE can also view the list
    allowed_headers = _new_cashier_headers(ctx, include_return=True)
    allowed = client.get(f"{API}/returns?q={tag}", headers=allowed_headers)
    assert allowed.status_code == 200, allowed.text
    assert allowed.json()["total"] == 1

    # Partial refund transitions refund_status -> PARTIAL
    pay1 = client.post(
        f"{API}/returns/{ret_id}/refund-payment",
        headers=admin_headers,
        json={
            "idempotency_key": str(uuid.uuid4()),
            "payment_method": "CASH",
            "amount": "400.00",
        },
    )
    assert pay1.status_code == 200, pay1.text
    partial = client.get(f"{API}/returns?q={tag}&refund_status=PARTIAL", headers=admin_headers)
    assert partial.status_code == 200, partial.text
    assert partial.json()["total"] == 1
    assert float(partial.json()["items"][0]["paid_total"]) == 400.0
    assert float(partial.json()["items"][0]["remaining_refund"]) == 600.0

    # Full remaining refund transitions refund_status -> PAID
    pay2 = client.post(
        f"{API}/returns/{ret_id}/refund-payment",
        headers=admin_headers,
        json={
            "idempotency_key": str(uuid.uuid4()),
            "payment_method": "CARD",
            "amount": "600.00",
        },
    )
    assert pay2.status_code == 200, pay2.text
    paid = client.get(f"{API}/returns?q={tag}&refund_status=PAID", headers=admin_headers)
    assert paid.status_code == 200, paid.text
    assert paid.json()["total"] == 1
    assert paid.json()["items"][0]["refund_status"] == "PAID"
    assert set(paid.json()["items"][0]["refund_methods"]) == {"CASH", "CARD"}

    # Enriched detail endpoint keeps existing fields and adds invoice_no/cashier_name/entry_type
    detail = client.get(f"{API}/returns/{ret_id}", headers=admin_headers)
    assert detail.status_code == 200, detail.text
    d = detail.json()
    assert d["invoice_no"] == sale["invoice_no"]
    assert d["entry_type"] == "RETURN"
    assert d["cashier_name"]
    assert len(d["lines"]) == 1
