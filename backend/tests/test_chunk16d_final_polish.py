"""Chunk 16d — Part A regression tests for ITEM_CATEGORY_MANAGE end-to-end flow:
grant -> revoke (401 permissions changed + 403 on write endpoints) -> re-grant
(no extra ApprovalRequest, works immediately) + role-level toggle + admin bypass.
"""
from __future__ import annotations

import uuid

import pytest
from sqlalchemy import func, select

from app.api.deps import PERMISSION_CHANGED_DETAIL
from app.db.session import get_session_factory
from app.models.master import User
from app.models.security import ApprovalRequest
from tests.test_e2e_requirements import (  # noqa: F401
    PASSWORD_ADMIN,
    _db_available,
    ctx,
)

pytestmark = pytest.mark.skipif(not _db_available(), reason="PostgreSQL is not reachable")
API = "/api/v1"


def _login(client, username: str, password: str) -> dict[str, str]:
    res = client.post(f"{API}/auth/login", json={"username": username, "password": password})
    assert res.status_code == 200, res.text
    return {"Authorization": f"Bearer {res.json()['access_token']}"}


def _create_cashier(ctx, tag: str, password: str = "Cashier#12345") -> tuple[str, str, str]:
    username = f"ch16d_{tag}"
    res = ctx["c"].post(
        f"{API}/admin/users",
        params={"admin_password": PASSWORD_ADMIN},
        headers=ctx["A"],
        json={
            "username": username,
            "display_name": f"CH16D Cashier {tag}",
            "role": "CASHIER",
            "password": password,
        },
    )
    assert res.status_code in (200, 201), res.text
    user_id = res.json()["user_id"]
    with get_session_factory()() as db:
        user = db.get(User, uuid.UUID(user_id))
        assert user is not None
        user.must_change_password = False
        db.commit()
    return user_id, username, password


def _approval_count() -> int:
    with get_session_factory()() as db:
        return int(db.scalar(select(func.count(ApprovalRequest.id))) or 0)


def test_item_category_manage_revoke_regrant_no_approval_needed(ctx):  # noqa: F811
    tag = uuid.uuid4().hex[:6]
    assert ctx["c"].get(f"{API}/admin/permissions", headers=ctx["A"]).status_code == 200
    approvals_before = _approval_count()

    user_id, username, password = _create_cashier(ctx, tag)
    cashier_headers = _login(ctx["c"], username, password)

    # 1. Grant ITEM_CATEGORY_MANAGE via per-user override.
    grant = ctx["c"].put(
        f"{API}/admin/users/{user_id}/permissions",
        params={"admin_password": PASSWORD_ADMIN},
        headers=ctx["A"],
        json={"override_permissions": ["ITEM_VIEW", "ITEM_CATEGORY_MANAGE"]},
    )
    assert grant.status_code == 200, grant.text

    # Existing session invalidated with exact Chunk 13a message.
    stale = ctx["c"].get(f"{API}/permissions/mine", headers=cashier_headers)
    assert stale.status_code == 401
    assert stale.json()["detail"] == PERMISSION_CHANGED_DETAIL

    # Re-login works immediately without any extra approval step.
    cashier_headers = _login(ctx["c"], username, password)
    cat_res = ctx["c"].post(
        f"{API}/items/categories",
        headers=cashier_headers,
        json={"name": f"CH16D Cat {tag}"},
    )
    assert cat_res.status_code == 200, cat_res.text
    cat_id = cat_res.json()["id"]

    brand_res = ctx["c"].post(
        f"{API}/brands",
        headers=cashier_headers,
        json={"name": f"CH16D Brand {tag}"},
    )
    assert brand_res.status_code == 200, brand_res.text
    brand_id = brand_res.json()["id"]

    model_res = ctx["c"].post(
        f"{API}/phone-models",
        headers=cashier_headers,
        json={"brand_id": brand_id, "name": f"CH16D Model {tag}"},
    )
    assert model_res.status_code == 200, model_res.text
    model_id = model_res.json()["id"]

    # 2. Revoke ITEM_CATEGORY_MANAGE -> existing session gets 401 permissions changed.
    revoke = ctx["c"].put(
        f"{API}/admin/users/{user_id}/permissions",
        params={"admin_password": PASSWORD_ADMIN},
        headers=ctx["A"],
        json={"override_permissions": ["ITEM_VIEW"]},
    )
    assert revoke.status_code == 200, revoke.text

    stale_after_revoke = ctx["c"].get(f"{API}/permissions/mine", headers=cashier_headers)
    assert stale_after_revoke.status_code == 401
    assert stale_after_revoke.json()["detail"] == PERMISSION_CHANGED_DETAIL

    # Re-login -> /permissions/mine excludes it, POST/PUT/DELETE all return 403.
    cashier_headers = _login(ctx["c"], username, password)
    mine_codes = {row["code"] for row in ctx["c"].get(f"{API}/permissions/mine", headers=cashier_headers).json()}
    assert "ITEM_CATEGORY_MANAGE" not in mine_codes

    for method, path, body in (
        ("put", f"{API}/items/categories/{cat_id}", {"name": f"CH16D Cat Blocked {tag}"}),
        ("delete", f"{API}/items/categories/{cat_id}", None),
        ("put", f"{API}/brands/{brand_id}", {"name": f"CH16D Brand Blocked {tag}"}),
        ("delete", f"{API}/brands/{brand_id}", None),
        ("put", f"{API}/phone-models/{model_id}", {"name": f"CH16D Model Blocked {tag}"}),
        ("delete", f"{API}/phone-models/{model_id}", None),
    ):
        kwargs = {"headers": cashier_headers}
        if body is not None:
            kwargs["json"] = body
        denied = getattr(ctx["c"], method)(path, **kwargs)
        assert denied.status_code == 403, f"{method.upper()} {path}: {denied.status_code} {denied.text}"
        assert "ITEM_CATEGORY_MANAGE" in denied.text

    # 3. Grant back -> still NO ApprovalRequest rows created; immediate access on re-login.
    regrant = ctx["c"].put(
        f"{API}/admin/users/{user_id}/permissions",
        params={"admin_password": PASSWORD_ADMIN},
        headers=ctx["A"],
        json={"override_permissions": ["ITEM_VIEW", "ITEM_CATEGORY_MANAGE"]},
    )
    assert regrant.status_code == 200, regrant.text
    assert _approval_count() == approvals_before

    cashier_headers = _login(ctx["c"], username, password)
    assert ctx["c"].delete(f"{API}/phone-models/{model_id}", headers=cashier_headers).status_code == 200
    assert ctx["c"].delete(f"{API}/brands/{brand_id}", headers=cashier_headers).status_code == 200
    assert ctx["c"].delete(f"{API}/items/categories/{cat_id}", headers=cashier_headers).status_code == 200


def test_item_category_manage_role_toggle_and_admin_bypass(ctx):  # noqa: F811
    tag = uuid.uuid4().hex[:6]
    roles_res = ctx["c"].get(f"{API}/admin/roles", headers=ctx["A"])
    assert roles_res.status_code == 200, roles_res.text
    cashier_role = next(r for r in roles_res.json() if r["code"] == "CASHIER")
    original_perms = list(cashier_role["permissions"])
    role_id = cashier_role["role_id"]

    _user_id, username, password = _create_cashier(ctx, f"role_{tag}")
    cashier_headers = _login(ctx["c"], username, password)

    try:
        # Grant ITEM_CATEGORY_MANAGE at the role level.
        granted_perms = sorted(set(original_perms) | {"ITEM_CATEGORY_MANAGE"})
        res_grant = ctx["c"].put(
            f"{API}/admin/roles/{role_id}/permissions",
            params={"admin_password": PASSWORD_ADMIN},
            headers=ctx["A"],
            json={"permission_codes": granted_perms},
        )
        assert res_grant.status_code == 200, res_grant.text

        stale = ctx["c"].get(f"{API}/permissions/mine", headers=cashier_headers)
        assert stale.status_code == 401
        assert stale.json()["detail"] == PERMISSION_CHANGED_DETAIL

        cashier_headers = _login(ctx["c"], username, password)
        mine_codes = {row["code"] for row in ctx["c"].get(f"{API}/permissions/mine", headers=cashier_headers).json()}
        assert "ITEM_CATEGORY_MANAGE" in mine_codes

        cat_res = ctx["c"].post(
            f"{API}/items/categories",
            headers=cashier_headers,
            json={"name": f"CH16D Role Cat {tag}"},
        )
        assert cat_res.status_code == 200, cat_res.text
        cat_id = cat_res.json()["id"]
        assert ctx["c"].delete(f"{API}/items/categories/{cat_id}", headers=cashier_headers).status_code == 200

        # Revoke ITEM_CATEGORY_MANAGE at the role level.
        revoked_perms = [p for p in original_perms if p != "ITEM_CATEGORY_MANAGE"]
        res_revoke = ctx["c"].put(
            f"{API}/admin/roles/{role_id}/permissions",
            params={"admin_password": PASSWORD_ADMIN},
            headers=ctx["A"],
            json={"permission_codes": revoked_perms},
        )
        assert res_revoke.status_code == 200, res_revoke.text

        stale2 = ctx["c"].get(f"{API}/permissions/mine", headers=cashier_headers)
        assert stale2.status_code == 401
        assert stale2.json()["detail"] == PERMISSION_CHANGED_DETAIL

        cashier_headers = _login(ctx["c"], username, password)
        denied = ctx["c"].post(
            f"{API}/items/categories",
            headers=cashier_headers,
            json={"name": f"CH16D Role Denied {tag}"},
        )
        assert denied.status_code == 403, denied.text

        # Admin bypass still works regardless of CASHIER role grants.
        admin_cat = ctx["c"].post(
            f"{API}/items/categories",
            headers=ctx["A"],
            json={"name": f"CH16D Admin Cat {tag}"},
        )
        assert admin_cat.status_code == 200, admin_cat.text
        assert ctx["c"].delete(f"{API}/items/categories/{admin_cat.json()['id']}", headers=ctx["A"]).status_code == 200
    finally:
        # Always restore exact original CASHIER role permissions on test15.
        restore = ctx["c"].put(
            f"{API}/admin/roles/{role_id}/permissions",
            params={"admin_password": PASSWORD_ADMIN},
            headers=ctx["A"],
            json={"permission_codes": original_perms},
        )
        assert restore.status_code == 200, restore.text
