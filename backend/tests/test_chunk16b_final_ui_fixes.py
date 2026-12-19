"""Chunk 16b — regression tests for sale detail item_description (Part B)
and ITEM_CATEGORY_MANAGE permission enforcement (Part F).
"""
from __future__ import annotations

import uuid

import pytest
from sqlalchemy import select

from app.db.session import get_session_factory
from app.models.master import User
from app.services.role_seed import CASHIER_PERMISSION_CODES, PERMISSIONS
from tests.test_e2e_requirements import (  # noqa: F401
    PASSWORD_ADMIN,
    _db_available,
    _ensure_day,
    ctx,
)


def _login(client, username: str, password: str) -> dict[str, str]:
    res = client.post(
        f"{API}/auth/login",
        json={"username": username, "password": password},
    )
    assert res.status_code == 200, res.text
    token = res.json()["access_token"]
    return {"Authorization": f"Bearer {token}"}

pytestmark = pytest.mark.skipif(not _db_available(), reason="PostgreSQL is not reachable")
API = "/api/v1"


def _create_cashier(ctx, tag: str, password: str = "Cashier#12345"):
    c = ctx["c"]
    username = f"ch16b_{tag}"
    res = c.post(
        f"{API}/admin/users",
        params={"admin_password": PASSWORD_ADMIN},
        headers=ctx["A"],
        json={
            "username": username,
            "display_name": f"CH16B Cashier {tag}",
            "role": "CASHIER",
            "password": password,
        },
    )
    assert res.status_code in (200, 201), res.text
    user_id = res.json()["user_id"]
    db = get_session_factory()()
    try:
        user = db.get(User, uuid.UUID(user_id))
        assert user is not None
        user.must_change_password = False
        db.commit()
    finally:
        db.close()
    return user_id, username, password


def test_part_b_sale_detail_includes_item_description_and_code(ctx):  # noqa: F811
    _ensure_day(ctx)
    desc = f"CH16B-{uuid.uuid4().hex[:6]} USB Cable"
    item_res = ctx["c"].post(
        f"{API}/items",
        headers=ctx["A"],
        json={
            "description": desc,
            "category_id": ctx["cat"],
            "item_type_id": ctx["ity"],
        },
    )
    assert item_res.status_code == 200, item_res.text
    item = item_res.json()

    sale_res = ctx["c"].post(
        f"{API}/sales",
        headers=ctx["A"],
        json={
            "lines": [
                {
                    "item_id": item["item_id"],
                    "quantity": "3",
                    "unit_price": "400.00",
                    "discount": "0.00",
                }
            ],
            "payments": [{"method": "CASH", "amount": "1200.00"}],
            "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert sale_res.status_code == 200, sale_res.text
    invoice_no = sale_res.json()["invoice_no"]

    detail_res = ctx["c"].get(f"{API}/sales/{invoice_no}", headers=ctx["A"])
    assert detail_res.status_code == 200, detail_res.text
    line = detail_res.json()["lines"][0]
    assert line["description"] == desc
    assert line["item_description"] == desc
    assert line["item_code"] == item["item_code"]


def test_part_f_item_category_manage_in_catalogue_not_cashier_default():
    codes = {code for code, _name, _desc in PERMISSIONS}
    assert "ITEM_ADD" in codes
    assert "ITEM_EDIT" in codes
    assert "ITEM_CATEGORY_MANAGE" in codes
    assert "ITEM_CATEGORY_MANAGE" not in CASHIER_PERMISSION_CODES


def test_part_f_admin_permissions_endpoint_exposes_item_category_manage(ctx):  # noqa: F811
    res = ctx["c"].get(f"{API}/admin/permissions", headers=ctx["A"])
    assert res.status_code == 200, res.text
    codes = {row["code"] for row in res.json()}
    assert "ITEM_ADD" in codes
    assert "ITEM_EDIT" in codes
    assert "ITEM_CATEGORY_MANAGE" in codes


def test_part_f_category_brand_model_permission_gate_and_grant_flow(ctx):  # noqa: F811
    tag = uuid.uuid4().hex[:6]
    # Ensure new permission row exists on the test DB before overriding.
    assert ctx["c"].get(f"{API}/admin/permissions", headers=ctx["A"]).status_code == 200

    user_id, username, password = _create_cashier(ctx, tag)
    cashier_headers = _login(ctx["c"], username, password)

    # Even with ITEM_EDIT (but without ITEM_CATEGORY_MANAGE), category/brand/model writes are 403.
    override_res = ctx["c"].put(
        f"{API}/admin/users/{user_id}/permissions",
        params={"admin_password": PASSWORD_ADMIN},
        headers=ctx["A"],
        json={"override_permissions": ["ITEM_VIEW", "ITEM_EDIT"]},
    )
    assert override_res.status_code == 200, override_res.text
    # Chunk 13a: permission change invalidates active sessions; cashier must re-login.
    stale_check = ctx["c"].get(f"{API}/permissions/mine", headers=cashier_headers)
    assert stale_check.status_code == 401

    cashier_headers = _login(ctx["c"], username, password)
    for method, path, body in (
        ("post", f"{API}/items/categories", {"name": f"CH16B Denied {tag}"}),
        ("post", f"{API}/items/item-types", {"code": f"CH16BD{tag}", "name": f"Denied Type {tag}", "category_id": ctx["cat"]}),
        ("post", f"{API}/brands", {"name": f"CH16B Denied Brand {tag}"}),
        ("post", f"{API}/phone-models", {"brand_id": str(uuid.uuid4()), "name": f"CH16B Denied Model {tag}"}),
    ):
        denied_res = getattr(ctx["c"], method)(path, headers=cashier_headers, json=body)
        assert denied_res.status_code == 403, denied_res.text
        assert "ITEM_CATEGORY_MANAGE" in denied_res.text

    # Admin grants ITEM_CATEGORY_MANAGE -> after re-login, cashier can manage categories/brands/models.
    grant_res = ctx["c"].put(
        f"{API}/admin/users/{user_id}/permissions",
        params={"admin_password": PASSWORD_ADMIN},
        headers=ctx["A"],
        json={"override_permissions": ["ITEM_VIEW", "ITEM_CATEGORY_MANAGE"]},
    )
    assert grant_res.status_code == 200, grant_res.text

    cashier_headers = _login(ctx["c"], username, password)
    mine_codes = {row["code"] for row in ctx["c"].get(f"{API}/permissions/mine", headers=cashier_headers).json()}
    assert "ITEM_CATEGORY_MANAGE" in mine_codes

    cat_res = ctx["c"].post(
        f"{API}/items/categories",
        headers=cashier_headers,
        json={"name": f"CH16B Allowed {tag}"},
    )
    assert cat_res.status_code == 200, cat_res.text
    cat_id = cat_res.json()["id"]

    brand_res = ctx["c"].post(
        f"{API}/brands",
        headers=cashier_headers,
        json={"name": f"CH16B Brand {tag}"},
    )
    assert brand_res.status_code == 200, brand_res.text
    brand_id = brand_res.json()["id"]

    model_res = ctx["c"].post(
        f"{API}/phone-models",
        headers=cashier_headers,
        json={"brand_id": brand_id, "name": f"CH16B Model {tag}"},
    )
    assert model_res.status_code == 200, model_res.text
    model_id = model_res.json()["id"]

    # Clean up test records
    assert ctx["c"].delete(f"{API}/phone-models/{model_id}", headers=cashier_headers).status_code == 200
    assert ctx["c"].delete(f"{API}/brands/{brand_id}", headers=cashier_headers).status_code == 200
    assert ctx["c"].delete(f"{API}/items/categories/{cat_id}", headers=cashier_headers).status_code == 200
