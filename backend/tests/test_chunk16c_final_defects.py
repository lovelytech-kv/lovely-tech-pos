"""Chunk 16c — Part C: GET /sales/{id} ownership + permission tests."""
from __future__ import annotations

import uuid

import pytest

from app.db.session import get_session_factory
from app.models.master import Role, User
from app.security.passwords import hash_password
from app.services.role_seed import CASHIER_PERMISSION_CODES
from sqlalchemy import func, select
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
CASHIER_PW = "Chunk16cCashier#2026"


def _make_cashier(ctx, *, include_return: bool = False):  # noqa: F811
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
        username = f"ch16c_cashier_{uuid.uuid4().hex[:8]}"
        user = User(
            username=username,
            password_hash=hash_password(CASHIER_PW),
            display_name="CH16C Cashier",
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
    res = ctx["c"].post(f"{API}/auth/login", json={"username": username, "password": CASHIER_PW})
    assert res.status_code == 200, res.text
    return {"Authorization": f"Bearer {res.json()['access_token']}"}


def test_part_c_cashier_without_return_create_can_view_own_sale_detail(ctx):  # noqa: F811
    c = ctx["c"]
    _ensure_day(ctx)
    item = _new_item(ctx)
    _purchase(ctx, item["item_id"], 3, 100)

    cashier = _make_cashier(ctx, include_return=False)
    own_sale = _sale(ctx, cashier, item["item_id"], 450).json()

    detail = c.get(f"{API}/sales/{own_sale['sale_id']}", headers=cashier)
    assert detail.status_code == 200, detail.text
    body = detail.json()
    assert body["sale_id"] == own_sale["sale_id"]
    assert len(body["lines"]) == 1

    # Also works by invoice number (used by Sales History modal).
    by_invoice = c.get(f"{API}/sales/{own_sale['invoice_no']}", headers=cashier)
    assert by_invoice.status_code == 200, by_invoice.text


def test_part_c_cashier_without_return_create_cannot_view_other_sale_or_return(ctx):  # noqa: F811
    c = ctx["c"]
    _ensure_day(ctx)
    item = _new_item(ctx)
    _purchase(ctx, item["item_id"], 4, 100)

    cashier_a = _make_cashier(ctx, include_return=False)
    cashier_b = _make_cashier(ctx, include_return=False)
    sale_a = _sale(ctx, cashier_a, item["item_id"], 500).json()
    admin_sale = _sale(ctx, ctx["A"], item["item_id"], 500).json()

    # Other cashier's sale -> 403.
    other_res = c.get(f"{API}/sales/{sale_a['sale_id']}", headers=cashier_b)
    assert other_res.status_code == 403, other_res.text
    admin_sale_res = c.get(f"{API}/sales/{admin_sale['sale_id']}", headers=cashier_a)
    assert admin_sale_res.status_code == 403, admin_sale_res.text

    # Admin can view any sale in the branch.
    assert c.get(f"{API}/sales/{sale_a['sale_id']}", headers=ctx["A"]).status_code == 200
    assert c.get(f"{API}/sales/{admin_sale['sale_id']}", headers=ctx["A"]).status_code == 200

    # Cashier without RETURN_CREATE still cannot POST /returns even for own sale.
    line_id = c.get(f"{API}/sales/{sale_a['sale_id']}", headers=cashier_a).json()["lines"][0]["sale_line_id"]
    ret_res = c.post(
        f"{API}/returns",
        headers=cashier_a,
        json={
            "original_sale_id": sale_a["sale_id"],
            "lines": [{"sale_line_id": line_id, "quantity": "1", "condition": "GOOD"}],
            "return_charge": "0",
            "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert ret_res.status_code == 403, ret_res.text
