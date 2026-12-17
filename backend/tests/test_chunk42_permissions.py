"""Chunk 42 — Per-user permission overrides replace role defaults."""
from __future__ import annotations

import uuid

import pytest

from tests.test_e2e_requirements import PASSWORD_ADMIN, _db_available, ctx  # noqa: F401,E402

pytestmark = pytest.mark.skipif(not _db_available(), reason="PostgreSQL is not reachable")


def test_override_permissions_replace_and_reset_role_defaults(ctx):
    suffix = uuid.uuid4().hex[:8]
    username = f"ch42_{suffix}"
    password = "Ch42Cashier#2026"
    created = ctx["c"].post(
        "/api/v1/admin/users",
        headers=ctx["A"],
        params={"admin_password": PASSWORD_ADMIN},
        json={
            "username": username,
            "password": password,
            "display_name": f"CH42 {suffix}",
            "role": "CASHIER",
            "must_change_password": False,
            "discount_limit_percent": 0,
        },
    )
    assert created.status_code == 200, created.text
    user = created.json()
    assert user["override_permissions"] is None

    login = ctx["c"].post("/api/v1/auth/login", json={"username": username, "password": password})
    assert login.status_code == 200, login.text
    cashier_headers = {"Authorization": f"Bearer {login.json()['access_token']}"}

    mine = ctx["c"].get("/api/v1/permissions/mine", headers=cashier_headers)
    assert mine.status_code == 200, mine.text
    assert "SALE_CREATE" in {row["code"] for row in mine.json()}

    updated = ctx["c"].put(
        f"/api/v1/admin/users/{user['user_id']}/permissions",
        headers=ctx["A"],
        params={"admin_password": PASSWORD_ADMIN},
        json={"version": user["version"], "override_permissions": ["STOCK_VIEW"]},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["override_permissions"] == ["STOCK_VIEW"]

    # Chunk 13a — permission edits invalidate active sessions; the user must
    # sign in again to pick up the new effective permission set.
    stale = ctx["c"].get("/api/v1/permissions/mine", headers=cashier_headers)
    assert stale.status_code == 401, stale.text
    relogin = ctx["c"].post("/api/v1/auth/login", json={"username": username, "password": password})
    assert relogin.status_code == 200, relogin.text
    cashier_headers = {"Authorization": f"Bearer {relogin.json()['access_token']}"}

    mine = ctx["c"].get("/api/v1/permissions/mine", headers=cashier_headers)
    assert [row["code"] for row in mine.json()] == ["STOCK_VIEW"]
    # The override is complete: a role permission not in the list is denied.
    denied = ctx["c"].post(
        "/api/v1/reports/sales-summary",
        headers=cashier_headers,
        json={"start": "2026-01-01", "end": "2026-01-31"},
    )
    assert denied.status_code == 403, denied.text

    reset = ctx["c"].put(
        f"/api/v1/admin/users/{user['user_id']}/permissions",
        headers=ctx["A"],
        params={"admin_password": PASSWORD_ADMIN},
        json={"version": updated.json()["version"], "override_permissions": None},
    )
    assert reset.status_code == 200, reset.text
    assert reset.json()["override_permissions"] is None
    stale_again = ctx["c"].get("/api/v1/permissions/mine", headers=cashier_headers)
    assert stale_again.status_code == 401, stale_again.text
    relogin2 = ctx["c"].post("/api/v1/auth/login", json={"username": username, "password": password})
    assert relogin2.status_code == 200, relogin2.text
    cashier_headers = {"Authorization": f"Bearer {relogin2.json()['access_token']}"}
    mine = ctx["c"].get("/api/v1/permissions/mine", headers=cashier_headers)
    assert "SALE_CREATE" in {row["code"] for row in mine.json()}
