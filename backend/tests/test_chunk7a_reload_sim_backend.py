"""Chunk 7a - Reload & SIM backend foundation regressions.

Covers migration/API foundation: permissions, brands, reload topups, reload
customer sales, SIM buys/sales, dashboards, wallet balance and Day End
expected-cash integration.  All writes stay in lovely_tech_test15; each test
uses a unique brand and business date so repeated runs never collide.
"""
from __future__ import annotations

import uuid
from datetime import date, timedelta
from decimal import Decimal as D

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from app.api.deps import issue_session
from app.db.session import get_session_factory
from app.main import app
from app.models.finance import DaySession
from app.models.ledger import LedgerEntry
from app.models.master import Branch, Role, User
from app.models.reload_sim import (
    ReloadCustomerSale,
    ReloadSimBrand,
    ReloadTopup,
    SimBuy,
    SimSale,
)
from app.models.security import AuditLog
from app.security.passwords import hash_password
from app.services.day_finance import DayFinanceService
from app.services.ledger_reports import build_summary as build_ledger_summary
from app.services.role_seed import seed_default_roles
from tests.test_e2e_requirements import _db_available

pytestmark = pytest.mark.skipif(not _db_available(), reason="PostgreSQL is not reachable")

API = "/api/v1"
ADMIN_PASSWORD = "Chunk7aAdmin#2026"
CASHIER_PASSWORD = "Chunk7aCashier#2026"


def _db():
    return get_session_factory()()


def _tag() -> str:
    return uuid.uuid4().hex[:8]


def _unique_date(offset: int = 0) -> date:
    base = date(2050, 1, 1) + timedelta(days=uuid.uuid4().int % 100000)
    return base + timedelta(days=offset)


def _headers(db, user: User) -> dict:
    token, _expires = issue_session(db, user)
    db.commit()
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture(scope="module")
def ctx7a():
    db = _db()
    try:
        seed_default_roles(db)
        suffix = _tag().upper()
        branch = Branch(code=f"CH7A_{suffix}", name=f"Chunk7a Branch {suffix}", is_active=True)
        db.add(branch)
        db.flush()
        admin_role = db.scalar(select(Role).where(Role.code == "ADMIN"))
        cashier_role = db.scalar(select(Role).where(Role.code == "CASHIER"))
        assert admin_role is not None and cashier_role is not None
        admin = User(
            username=f"ch7a_admin_{suffix.lower()}",
            password_hash=hash_password(ADMIN_PASSWORD),
            display_name="Chunk7a Admin",
            role_id=admin_role.id,
            branch_id=branch.id,
            is_active=True,
            must_change_password=False,
        )
        cashier = User(
            username=f"ch7a_cashier_{suffix.lower()}",
            password_hash=hash_password(CASHIER_PASSWORD),
            display_name="Chunk7a Cashier",
            role_id=cashier_role.id,
            branch_id=branch.id,
            is_active=True,
            must_change_password=False,
        )
        db.add_all([admin, cashier])
        db.commit()
        admin_headers = _headers(db, admin)
        cashier_headers = _headers(db, cashier)
        return {
            "c": TestClient(app),
            "A": admin_headers,
            "C": cashier_headers,
            "branch_id": branch.id,
            "admin_user_id": admin.id,
            "cashier_user_id": cashier.id,
            "admin_password": ADMIN_PASSWORD,
        }
    finally:
        db.close()


def _new_brand(ctx, *, prefix: str = "Brand", **extra) -> dict:
    name = extra.pop("name", f"RS-{prefix}-{_tag()}")
    r = ctx["c"].post(
        f"{API}/reload-sim/brands",
        headers=ctx["A"],
        json={"name": name, **extra},
    )
    assert r.status_code in (200, 201), r.text
    return r.json()


def _new_topup(ctx, brand_id: str, *, amount="100", source="DRAWER", day=None, headers=None):
    body = {
        "brand_id": brand_id,
        "amount": str(amount),
        "source": source,
        "business_date": (day or _unique_date()).isoformat(),
    }
    return ctx["c"].post(f"{API}/reload-sim/topups", headers=headers or ctx["C"], json=body)


def _new_customer_sale(
    ctx, brand_id: str, *, amount="200", payment_method="CASH", day=None, headers=None
):
    body = {
        "brand_id": brand_id,
        "amount": str(amount),
        "payment_method": payment_method,
        "business_date": (day or _unique_date()).isoformat(),
    }
    return ctx["c"].post(
        f"{API}/reload-sim/customer-sales", headers=headers or ctx["C"], json=body
    )


def _new_sim_buy(
    ctx,
    brand_id: str,
    *,
    unit_buy_price="100",
    quantity=2,
    drawer_effect=True,
    day=None,
    headers=None,
    **extra,
):
    body = {
        "brand_id": brand_id,
        "unit_buy_price": str(unit_buy_price),
        "quantity": quantity,
        "drawer_effect": drawer_effect,
        "business_date": (day or _unique_date()).isoformat(),
        **extra,
    }
    return ctx["c"].post(
        f"{API}/reload-sim/sim-buys", headers=headers or ctx["C"], json=body
    )


def _new_sim_sale(
    ctx,
    brand_id: str,
    *,
    unit_sale_price="150",
    quantity=2,
    payment_method="CASH",
    day=None,
    headers=None,
    **extra,
):
    body = {
        "brand_id": brand_id,
        "unit_sale_price": str(unit_sale_price),
        "quantity": quantity,
        "payment_method": payment_method,
        "business_date": (day or _unique_date()).isoformat(),
        **extra,
    }
    return ctx["c"].post(
        f"{API}/reload-sim/sim-sales", headers=headers or ctx["C"], json=body
    )


def _create_cashier_via_admin(ctx, *, override_permissions=None):
    suffix = _tag()
    username = f"ch7a_user_{suffix}"
    password = "Chunk7aUser#2026"
    response = ctx["c"].post(
        f"{API}/admin/users",
        headers=ctx["A"],
        params={"admin_password": ctx["admin_password"]},
        json={
            "username": username,
            "password": password,
            "display_name": f"Chunk7a User {suffix}",
            "role": "CASHIER",
            "must_change_password": False,
            "discount_limit_percent": 0,
        },
    )
    assert response.status_code == 200, response.text
    user = response.json()
    if override_permissions is not None:
        updated = ctx["c"].put(
            f"{API}/admin/users/{user['user_id']}/permissions",
            headers=ctx["A"],
            params={"admin_password": ctx["admin_password"]},
            json={"version": user["version"], "override_permissions": override_permissions},
        )
        assert updated.status_code == 200, updated.text
        user = updated.json()
    login = ctx["c"].post(
        f"{API}/auth/login", json={"username": username, "password": password}
    )
    assert login.status_code == 200, login.text
    return user, {"Authorization": f"Bearer {login.json()['access_token']}"}


def _expected_cash(ctx, day: date) -> D:
    db = _db()
    try:
        row = db.scalar(
            select(DaySession)
            .where(
                DaySession.branch_id == ctx["branch_id"],
                DaySession.business_date == day,
            )
            .order_by(DaySession.created_at.desc())
        )
        assert row is not None
        return D(str(DayFinanceService(db).expected_cash(row)))
    finally:
        db.close()


# ---------------------------------------------------------------------------
# Part B - permissions
# ---------------------------------------------------------------------------
def test_chunk7a_permission_catalog_defaults(ctx7a):
    admin_codes = {
        row["code"]
        for row in ctx7a["c"].get(f"{API}/permissions/mine", headers=ctx7a["A"]).json()
    }
    cashier_codes = {
        row["code"]
        for row in ctx7a["c"].get(f"{API}/permissions/mine", headers=ctx7a["C"]).json()
    }
    for code in ("RELOAD_SIM_VIEW", "RELOAD_SIM_EDIT", "RELOAD_SIM_BRAND_MANAGE"):
        assert code in admin_codes
    assert "RELOAD_SIM_VIEW" in cashier_codes
    assert "RELOAD_SIM_EDIT" not in cashier_codes
    assert "RELOAD_SIM_BRAND_MANAGE" not in cashier_codes


def test_chunk7a_cashier_without_edit_gets_403_on_edit_routes(ctx7a):
    brand = _new_brand(ctx7a)
    topup = _new_topup(ctx7a, brand["id"]).json()
    sale = _new_customer_sale(ctx7a, brand["id"]).json()
    buy = _new_sim_buy(ctx7a, brand["id"]).json()
    sim_sale = _new_sim_sale(ctx7a, brand["id"]).json()
    for path, version in (
        (f"/reload-sim/topups/{topup['id']}", topup["version"]),
        (f"/reload-sim/customer-sales/{sale['id']}", sale["version"]),
        (f"/reload-sim/sim-buys/{buy['id']}", buy["version"]),
        (f"/reload-sim/sim-sales/{sim_sale['id']}", sim_sale["version"]),
    ):
        denied = ctx7a["c"].put(
            f"{API}{path}", headers=ctx7a["C"], json={"version": version, "notes": "x"}
        )
        assert denied.status_code == 403, (path, denied.text)


def test_chunk7a_cashier_without_brand_manage_gets_403_on_brand_crud(ctx7a):
    brand = _new_brand(ctx7a)
    create = ctx7a["c"].post(
        f"{API}/reload-sim/brands",
        headers=ctx7a["C"],
        json={"name": f"Denied-{_tag()}"},
    )
    assert create.status_code == 403, create.text
    update = ctx7a["c"].put(
        f"{API}/reload-sim/brands/{brand['id']}",
        headers=ctx7a["C"],
        json={"name": f"Denied-{_tag()}"},
    )
    assert update.status_code == 403, update.text
    delete = ctx7a["c"].delete(
        f"{API}/reload-sim/brands/{brand['id']}", headers=ctx7a["C"]
    )
    assert delete.status_code == 403, delete.text


def test_chunk7a_cashier_without_view_gets_403_on_tab_data_endpoints(ctx7a):
    _user, headers = _create_cashier_via_admin(ctx7a, override_permissions=["SALE_CREATE"])
    brand = _new_brand(ctx7a)
    for path in (
        "/reload-sim/brands",
        "/reload-sim/topups",
        "/reload-sim/customer-sales",
        "/reload-sim/sim-buys",
        "/reload-sim/sim-sales",
        "/reload-sim/dashboard",
        "/reload-sim/wallet-balance",
    ):
        response = ctx7a["c"].get(f"{API}{path}", headers=headers)
        assert response.status_code == 403, (path, response.text)
    post = ctx7a["c"].post(
        f"{API}/reload-sim/topups",
        headers=headers,
        json={
            "brand_id": brand["id"],
            "amount": "10",
            "source": "OWNER",
            "business_date": _unique_date().isoformat(),
        },
    )
    assert post.status_code == 403, post.text


def test_chunk7a_permission_grant_and_revoke_via_existing_users_mechanism(ctx7a):
    brand = _new_brand(ctx7a, reload_profit_percent="10")
    user, headers = _create_cashier_via_admin(
        ctx7a, override_permissions=["RELOAD_SIM_VIEW"]
    )
    created = _new_topup(ctx7a, brand["id"], headers=headers)
    assert created.status_code == 201, created.text
    entry = created.json()
    denied = ctx7a["c"].put(
        f"{API}/reload-sim/topups/{entry['id']}",
        headers=headers,
        json={"version": entry["version"], "notes": "cashier edit"},
    )
    assert denied.status_code == 403, denied.text

    granted = ctx7a["c"].put(
        f"{API}/admin/users/{user['user_id']}/permissions",
        headers=ctx7a["A"],
        params={"admin_password": ctx7a["admin_password"]},
        json={
            "version": user["version"],
            "override_permissions": ["RELOAD_SIM_VIEW", "RELOAD_SIM_EDIT"],
        },
    )
    assert granted.status_code == 200, granted.text
    # Chunk 13a — the permission edit invalidated the cashier's old session.
    assert ctx7a["c"].get(f"{API}/permissions/mine", headers=headers).status_code == 401
    relogin = ctx7a["c"].post(
        f"{API}/auth/login",
        json={"username": user["username"], "password": "Chunk7aUser#2026"},
    )
    assert relogin.status_code == 200, relogin.text
    headers = {"Authorization": f"Bearer {relogin.json()['access_token']}"}
    allowed = ctx7a["c"].put(
        f"{API}/reload-sim/topups/{entry['id']}",
        headers=headers,
        json={"version": entry["version"], "notes": "cashier edit"},
    )
    assert allowed.status_code == 200, allowed.text
    day = _unique_date()
    _new_customer_sale(
        ctx7a, brand["id"], amount="100", day=day, headers=headers
    )
    dashboard = ctx7a["c"].get(
        f"{API}/reload-sim/dashboard",
        headers=headers,
        params={"date_from": day.isoformat(), "date_to": day.isoformat()},
    )
    assert dashboard.status_code == 200, dashboard.text
    assert "profit" in dashboard.json()["reload"]["per_brand"][0]

    revoked = ctx7a["c"].put(
        f"{API}/admin/users/{user['user_id']}/permissions",
        headers=ctx7a["A"],
        params={"admin_password": ctx7a["admin_password"]},
        json={"version": granted.json()["version"], "override_permissions": ["RELOAD_SIM_VIEW"]},
    )
    assert revoked.status_code == 200, revoked.text
    assert ctx7a["c"].get(f"{API}/permissions/mine", headers=headers).status_code == 401
    relogin2 = ctx7a["c"].post(
        f"{API}/auth/login",
        json={"username": user["username"], "password": "Chunk7aUser#2026"},
    )
    assert relogin2.status_code == 200, relogin2.text
    headers = {"Authorization": f"Bearer {relogin2.json()['access_token']}"}
    denied_again = ctx7a["c"].put(
        f"{API}/reload-sim/topups/{entry['id']}",
        headers=headers,
        json={"version": allowed.json()["version"], "notes": "cashier edit 2"},
    )
    assert denied_again.status_code == 403, denied_again.text
    dashboard2 = ctx7a["c"].get(
        f"{API}/reload-sim/dashboard",
        headers=headers,
        params={"date_from": day.isoformat(), "date_to": day.isoformat()},
    )
    assert dashboard2.status_code == 200, dashboard2.text
    assert "profit" not in dashboard2.json()["reload"]["per_brand"][0]


# ---------------------------------------------------------------------------
# Part C - brands API
# ---------------------------------------------------------------------------
def test_chunk7a_brand_crud_dedup_profit_validation_delete_and_audit(ctx7a):
    tag = _tag()
    name = f"Dialog-{tag}"
    created = ctx7a["c"].post(
        f"{API}/reload-sim/brands",
        headers=ctx7a["A"],
        json={"name": name, "reload_profit_percent": "5.50"},
    )
    assert created.status_code in (200, 201), created.text
    brand = created.json()
    assert D(str(brand["reload_profit_percent"])) == D("5.50")

    # Case-insensitive dedup on create and update.
    dup = ctx7a["c"].post(
        f"{API}/reload-sim/brands",
        headers=ctx7a["A"],
        json={"name": name.upper()},
    )
    assert dup.status_code == 409, dup.text
    other = _new_brand(ctx7a)
    rename_dup = ctx7a["c"].put(
        f"{API}/reload-sim/brands/{other['id']}",
        headers=ctx7a["A"],
        json={"name": name.lower()},
    )
    assert rename_dup.status_code == 409, rename_dup.text

    # Profit percent bounds and null allowed.
    for bad in ("-0.01", "100.01", "abc"):
        bad_create = ctx7a["c"].post(
            f"{API}/reload-sim/brands",
            headers=ctx7a["A"],
            json={"name": f"BadProfit-{tag}-{bad}", "reload_profit_percent": bad},
        )
        assert bad_create.status_code == 400, (bad, bad_create.text)
    bad_update = ctx7a["c"].put(
        f"{API}/reload-sim/brands/{brand['id']}",
        headers=ctx7a["A"],
        json={"reload_profit_percent": "101"},
    )
    assert bad_update.status_code == 400, bad_update.text
    cleared = ctx7a["c"].put(
        f"{API}/reload-sim/brands/{brand['id']}",
        headers=ctx7a["A"],
        json={"reload_profit_percent": None},
    )
    assert cleared.status_code == 200, cleared.text
    assert cleared.json()["reload_profit_percent"] is None

    updated = ctx7a["c"].put(
        f"{API}/reload-sim/brands/{brand['id']}",
        headers=ctx7a["A"],
        json={
            "name": f"Dialog Updated-{tag}",
            "is_active": False,
            "reload_profit_percent": "7.25",
        },
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["is_active"] is False
    assert D(str(updated.json()["reload_profit_percent"])) == D("7.25")

    active_only = ctx7a["c"].get(
        f"{API}/reload-sim/brands", headers=ctx7a["A"], params={"q": tag}
    )
    assert active_only.status_code == 200, active_only.text
    assert brand["id"] not in {row["id"] for row in active_only.json()}
    all_rows = ctx7a["c"].get(
        f"{API}/reload-sim/brands",
        headers=ctx7a["A"],
        params={"q": tag, "include_inactive": "true"},
    )
    assert brand["id"] in {row["id"] for row in all_rows.json()}

    # Cashier list does not expose profit percent and cannot include inactive.
    cashier_rows = ctx7a["c"].get(
        f"{API}/reload-sim/brands",
        headers=ctx7a["C"],
        params={"q": tag, "include_inactive": "true"},
    )
    assert cashier_rows.status_code == 200, cashier_rows.text
    assert brand["id"] not in {row["id"] for row in cashier_rows.json()}
    assert all("reload_profit_percent" not in row for row in cashier_rows.json())

    deleted = ctx7a["c"].delete(
        f"{API}/reload-sim/brands/{brand['id']}", headers=ctx7a["A"]
    )
    assert deleted.status_code == 200 and deleted.json()["deleted"] is True
    deleted_unused = ctx7a["c"].delete(
        f"{API}/reload-sim/brands/{other['id']}", headers=ctx7a["A"]
    )
    assert deleted_unused.status_code == 200, deleted_unused.text

    db = _db()
    try:
        actions = [
            row[0]
            for row in db.execute(
                select(AuditLog.action_type)
                .where(AuditLog.entity_id == uuid.UUID(brand["id"]))
                .order_by(AuditLog.timestamp)
            ).all()
        ]
    finally:
        db.close()
    assert "RELOAD_SIM_BRAND_CREATED" in actions
    assert "RELOAD_SIM_BRAND_UPDATED" in actions
    assert "RELOAD_SIM_BRAND_DELETED" in actions


def test_chunk7a_brand_delete_blocked_when_used(ctx7a):
    brand = _new_brand(ctx7a)
    assert _new_topup(ctx7a, brand["id"]).status_code == 201
    topup_brand = _new_brand(ctx7a)
    assert _new_topup(ctx7a, topup_brand["id"]).status_code == 201
    blocked = ctx7a["c"].delete(
        f"{API}/reload-sim/brands/{topup_brand['id']}", headers=ctx7a["A"]
    )
    assert blocked.status_code == 409, blocked.text
    assert "deactivate" in blocked.json()["detail"].lower()

    sale_brand = _new_brand(ctx7a)
    assert _new_customer_sale(ctx7a, sale_brand["id"]).status_code == 201
    assert (
        ctx7a["c"].delete(
            f"{API}/reload-sim/brands/{sale_brand['id']}", headers=ctx7a["A"]
        ).status_code
        == 409
    )

    buy_brand = _new_brand(ctx7a)
    assert _new_sim_buy(ctx7a, buy_brand["id"]).status_code == 201
    assert (
        ctx7a["c"].delete(
            f"{API}/reload-sim/brands/{buy_brand['id']}", headers=ctx7a["A"]
        ).status_code
        == 409
    )

    sim_sale_brand = _new_brand(ctx7a)
    assert _new_sim_sale(ctx7a, sim_sale_brand["id"]).status_code == 201
    assert (
        ctx7a["c"].delete(
            f"{API}/reload-sim/brands/{sim_sale_brand['id']}", headers=ctx7a["A"]
        ).status_code
        == 409
    )


# ---------------------------------------------------------------------------
# Part D - reload topups API
# ---------------------------------------------------------------------------
def test_chunk7a_topups_create_validation_list_detail_and_audit(ctx7a):
    brand = _new_brand(ctx7a)
    day = _unique_date()
    created = _new_topup(
        ctx7a, brand["id"], amount="250.50", source="DRAWER", day=day
    )
    assert created.status_code == 201, created.text
    row = created.json()
    assert D(str(row["amount"])) == D("250.50")
    assert row["source"] == "DRAWER"
    assert row["business_date"] == day.isoformat()
    assert row["version"] == 1

    detail = ctx7a["c"].get(
        f"{API}/reload-sim/topups/{row['id']}", headers=ctx7a["C"]
    )
    assert detail.status_code == 200 and detail.json()["id"] == row["id"]
    listed = ctx7a["c"].get(
        f"{API}/reload-sim/topups",
        headers=ctx7a["C"],
        params={
            "date_from": day.isoformat(),
            "date_to": day.isoformat(),
            "brand_id": brand["id"],
        },
    )
    assert listed.status_code == 200, listed.text
    assert [x["id"] for x in listed.json()] == [row["id"]]

    bad_amount = _new_topup(ctx7a, brand["id"], amount="0", day=day)
    assert bad_amount.status_code == 400, bad_amount.text
    neg_amount = _new_topup(ctx7a, brand["id"], amount="-5", day=day)
    assert neg_amount.status_code == 400, neg_amount.text
    bad_source = _new_topup(ctx7a, brand["id"], source="CARD", day=day)
    assert bad_source.status_code == 400, bad_source.text

    inactive = _new_brand(ctx7a)
    ctx7a["c"].put(
        f"{API}/reload-sim/brands/{inactive['id']}",
        headers=ctx7a["A"],
        json={"is_active": False},
    )
    inactive_create = _new_topup(ctx7a, inactive["id"], day=day)
    assert inactive_create.status_code == 400, inactive_create.text

    # Admin edit: wrong version 409; success increments version + audit.
    stale = ctx7a["c"].put(
        f"{API}/reload-sim/topups/{row['id']}",
        headers=ctx7a["A"],
        json={"version": 99, "amount": "300"},
    )
    assert stale.status_code == 409, stale.text
    edited = ctx7a["c"].put(
        f"{API}/reload-sim/topups/{row['id']}",
        headers=ctx7a["A"],
        json={"version": 1, "amount": "300", "notes": "corrected"},
    )
    assert edited.status_code == 200, edited.text
    edited_row = edited.json()
    assert D(str(edited_row["amount"])) == D("300")
    assert edited_row["version"] == 2
    assert edited_row["notes"] == "corrected"

    db = _db()
    try:
        audit_rows = db.scalars(
            select(AuditLog.action_type).where(
                AuditLog.entity_id == uuid.UUID(row["id"])
            )
        ).all()
    finally:
        db.close()
    assert "RELOAD_TOPUP_CREATED" in audit_rows
    assert "RELOAD_TOPUP_UPDATED" in audit_rows


# ---------------------------------------------------------------------------
# Part E - reload customer sales API (day-end totals)
# ---------------------------------------------------------------------------
def test_chunk7a_customer_sales_duplicate_validation_edit_audit(ctx7a):
    brand = _new_brand(ctx7a)
    day = _unique_date()
    created = _new_customer_sale(
        ctx7a, brand["id"], amount="1200", payment_method="CASH", day=day
    )
    assert created.status_code == 201, created.text
    row = created.json()
    assert D(str(row["amount"])) == D("1200")

    duplicate = _new_customer_sale(
        ctx7a, brand["id"], amount="10", payment_method="CASH", day=day
    )
    assert duplicate.status_code == 409, duplicate.text
    assert "already exists" in duplicate.json()["detail"].lower()
    # Different payment method on same date is allowed.
    online = _new_customer_sale(
        ctx7a, brand["id"], amount="300", payment_method="ONLINE", day=day
    )
    assert online.status_code == 201, online.text

    for amount, payment in (("0", "CASH"), ("-1", "CASH"), ("10", "CARD")):
        bad = _new_customer_sale(
            ctx7a,
            brand["id"],
            amount=amount,
            payment_method=payment,
            day=_unique_date(),
        )
        assert bad.status_code == 400, (amount, payment, bad.text)

    detail = ctx7a["c"].get(
        f"{API}/reload-sim/customer-sales/{row['id']}", headers=ctx7a["C"]
    )
    assert detail.status_code == 200, detail.text
    listed = ctx7a["c"].get(
        f"{API}/reload-sim/customer-sales",
        headers=ctx7a["C"],
        params={"date_from": day.isoformat(), "date_to": day.isoformat(), "brand_id": brand["id"]},
    )
    assert listed.status_code == 200
    assert {x["id"] for x in listed.json()} == {row["id"], online.json()["id"]}

    denied = ctx7a["c"].put(
        f"{API}/reload-sim/customer-sales/{row['id']}",
        headers=ctx7a["C"],
        json={"version": 1, "amount": "1300"},
    )
    assert denied.status_code == 403, denied.text

    mismatch = ctx7a["c"].put(
        f"{API}/reload-sim/customer-sales/{row['id']}",
        headers=ctx7a["A"],
        json={"version": 5, "amount": "1300"},
    )
    assert mismatch.status_code == 409, mismatch.text
    edited = ctx7a["c"].put(
        f"{API}/reload-sim/customer-sales/{row['id']}",
        headers=ctx7a["A"],
        json={"version": 1, "amount": "1300", "notes": "day-end correction"},
    )
    assert edited.status_code == 200, edited.text
    assert D(str(edited.json()["amount"])) == D("1300")
    assert edited.json()["version"] == 2

    db = _db()
    try:
        audits = db.scalars(
            select(AuditLog.action_type).where(
                AuditLog.entity_id == uuid.UUID(row["id"])
            )
        ).all()
    finally:
        db.close()
    assert "RELOAD_CUSTOMER_SALE_CREATED" in audits
    assert "RELOAD_CUSTOMER_SALE_UPDATED" in audits


# ---------------------------------------------------------------------------
# Part F - SIM buys API
# ---------------------------------------------------------------------------
def test_chunk7a_sim_buys_create_validation_edit_audit(ctx7a):
    brand = _new_brand(ctx7a)
    day = _unique_date()
    created = _new_sim_buy(
        ctx7a,
        brand["id"],
        unit_buy_price="80.50",
        quantity=3,
        drawer_effect=True,
        day=day,
    )
    assert created.status_code == 201, created.text
    row = created.json()
    assert D(str(row["total_cost"])) == D("241.50")
    assert row["version"] == 1
    assert D(str(row["unit_buy_price"])) == D("80.50")  # cashier sees buy price

    detail = ctx7a["c"].get(
        f"{API}/reload-sim/sim-buys/{row['id']}", headers=ctx7a["C"]
    )
    assert detail.status_code == 200 and D(str(detail.json()["total_cost"])) == D("241.50")
    listed = ctx7a["c"].get(
        f"{API}/reload-sim/sim-buys",
        headers=ctx7a["C"],
        params={"date_from": day.isoformat(), "date_to": day.isoformat(), "brand_id": brand["id"]},
    )
    assert listed.status_code == 200
    assert [x["id"] for x in listed.json()] == [row["id"]]
    assert "unit_buy_price" in listed.json()[0]

    bad_qty = _new_sim_buy(
        ctx7a, brand["id"], quantity=0, day=_unique_date()
    )
    assert bad_qty.status_code == 400, bad_qty.text
    bad_price = _new_sim_buy(
        ctx7a, brand["id"], unit_buy_price="0", day=_unique_date()
    )
    assert bad_price.status_code == 400, bad_price.text
    mismatch = _new_sim_buy(
        ctx7a,
        brand["id"],
        unit_buy_price="100",
        quantity=2,
        total_cost="150",
        day=_unique_date(),
    )
    assert mismatch.status_code == 400, mismatch.text
    bad_drawer = _new_sim_buy(
        ctx7a, brand["id"], drawer_effect="yes", day=_unique_date()
    )
    assert bad_drawer.status_code == 400, bad_drawer.text

    denied = ctx7a["c"].put(
        f"{API}/reload-sim/sim-buys/{row['id']}",
        headers=ctx7a["C"],
        json={"version": 1, "quantity": 4},
    )
    assert denied.status_code == 403, denied.text
    stale = ctx7a["c"].put(
        f"{API}/reload-sim/sim-buys/{row['id']}",
        headers=ctx7a["A"],
        json={"version": 7, "quantity": 4},
    )
    assert stale.status_code == 409, stale.text
    edited = ctx7a["c"].put(
        f"{API}/reload-sim/sim-buys/{row['id']}",
        headers=ctx7a["A"],
        json={"version": 1, "unit_buy_price": "90", "quantity": 4, "notes": "fix"},
    )
    assert edited.status_code == 200, edited.text
    assert D(str(edited.json()["total_cost"])) == D("360")
    assert edited.json()["version"] == 2

    db = _db()
    try:
        audits = db.scalars(
            select(AuditLog.action_type).where(
                AuditLog.entity_id == uuid.UUID(row["id"])
            )
        ).all()
    finally:
        db.close()
    assert "SIM_BUY_CREATED" in audits
    assert "SIM_BUY_UPDATED" in audits


# ---------------------------------------------------------------------------
# Part G - SIM sales API
# ---------------------------------------------------------------------------
def test_chunk7a_sim_sales_create_validation_edit_audit(ctx7a):
    brand = _new_brand(ctx7a)
    day = _unique_date()
    created = _new_sim_sale(
        ctx7a,
        brand["id"],
        unit_sale_price="120",
        quantity=5,
        payment_method="CASH",
        day=day,
    )
    assert created.status_code == 201, created.text
    row = created.json()
    assert D(str(row["total_amount"])) == D("600")

    detail = ctx7a["c"].get(
        f"{API}/reload-sim/sim-sales/{row['id']}", headers=ctx7a["C"]
    )
    assert detail.status_code == 200, detail.text
    listed = ctx7a["c"].get(
        f"{API}/reload-sim/sim-sales",
        headers=ctx7a["C"],
        params={"date_from": day.isoformat(), "date_to": day.isoformat(), "brand_id": brand["id"]},
    )
    assert listed.status_code == 200 and [x["id"] for x in listed.json()] == [row["id"]]

    bad_payment = _new_sim_sale(
        ctx7a,
        brand["id"],
        payment_method="CARD",
        day=_unique_date(),
    )
    assert bad_payment.status_code == 400, bad_payment.text
    bad_qty = _new_sim_sale(ctx7a, brand["id"], quantity=-1, day=_unique_date())
    assert bad_qty.status_code == 400, bad_qty.text
    mismatch = _new_sim_sale(
        ctx7a,
        brand["id"],
        unit_sale_price="100",
        quantity=2,
        total_amount="250",
        day=_unique_date(),
    )
    assert mismatch.status_code == 400, mismatch.text

    denied = ctx7a["c"].put(
        f"{API}/reload-sim/sim-sales/{row['id']}",
        headers=ctx7a["C"],
        json={"version": 1, "quantity": 6},
    )
    assert denied.status_code == 403, denied.text
    stale = ctx7a["c"].put(
        f"{API}/reload-sim/sim-sales/{row['id']}",
        headers=ctx7a["A"],
        json={"version": 9, "quantity": 6},
    )
    assert stale.status_code == 409, stale.text
    edited = ctx7a["c"].put(
        f"{API}/reload-sim/sim-sales/{row['id']}",
        headers=ctx7a["A"],
        json={"version": 1, "unit_sale_price": "130", "quantity": 6},
    )
    assert edited.status_code == 200, edited.text
    assert D(str(edited.json()["total_amount"])) == D("780")
    assert edited.json()["version"] == 2

    db = _db()
    try:
        audits = db.scalars(
            select(AuditLog.action_type).where(
                AuditLog.entity_id == uuid.UUID(row["id"])
            )
        ).all()
    finally:
        db.close()
    assert "SIM_SALE_CREATED" in audits
    assert "SIM_SALE_UPDATED" in audits


# ---------------------------------------------------------------------------
# Parts H & J - dashboard, wallet balance and date filtering
# ---------------------------------------------------------------------------
def test_chunk7a_dashboard_profit_visibility_and_calculations(ctx7a):
    brand = _new_brand(ctx7a, reload_profit_percent="10")
    day = _unique_date()
    iso = day.isoformat()
    assert _new_topup(ctx7a, brand["id"], amount="1000", source="DRAWER", day=day).status_code == 201
    assert _new_topup(ctx7a, brand["id"], amount="500", source="OWNER", day=day).status_code == 201
    assert _new_customer_sale(ctx7a, brand["id"], amount="600", payment_method="CASH", day=day).status_code == 201
    assert _new_customer_sale(ctx7a, brand["id"], amount="200", payment_method="ONLINE", day=day).status_code == 201
    assert _new_sim_buy(
        ctx7a, brand["id"], unit_buy_price="80", quantity=10, day=day
    ).status_code == 201
    assert _new_sim_sale(
        ctx7a, brand["id"], unit_sale_price="100", quantity=4, payment_method="CASH", day=day
    ).status_code == 201

    admin = ctx7a["c"].get(
        f"{API}/reload-sim/dashboard",
        headers=ctx7a["A"],
        params={"date_from": iso, "date_to": iso},
    )
    assert admin.status_code == 200, admin.text
    data = admin.json()
    reload_data = data["reload"]
    assert D(str(reload_data["total_topups_amount"])) == D("1500")
    assert D(str(reload_data["total_topups_drawer_amount"])) == D("1000")
    assert D(str(reload_data["total_topups_owner_amount"])) == D("500")
    assert D(str(reload_data["total_customer_sales_amount"])) == D("800")
    assert D(str(reload_data["total_customer_cash_amount"])) == D("600")
    assert D(str(reload_data["total_customer_online_amount"])) == D("200")
    rb = next(x for x in reload_data["per_brand"] if x["brand_id"] == brand["id"])
    assert D(str(rb["topups_amount"])) == D("1500")
    assert D(str(rb["customer_sales_amount"])) == D("800")
    assert D(str(rb["running_balance"])) == D("700")
    assert D(str(rb["profit"])) == D("80")

    sim_data = data["sim"]
    assert D(str(sim_data["total_buy_amount"])) == D("800")
    assert D(str(sim_data["total_sale_amount"])) == D("400")
    assert D(str(sim_data["profit"])) == D("-400")
    assert sim_data["total_stock_units"] == 6
    sb = next(x for x in sim_data["per_brand"] if x["brand_id"] == brand["id"])
    assert sb["buy_qty"] == 10 and sb["sale_qty"] == 4 and sb["stock_qty"] == 6
    assert D(str(sb["buy_amount"])) == D("800")
    assert D(str(sb["sale_amount"])) == D("400")
    assert D(str(sb["profit"])) == D("-400")

    # Cashier sees running balance + stock but no profit fields.
    cashier = ctx7a["c"].get(
        f"{API}/reload-sim/dashboard",
        headers=ctx7a["C"],
        params={"date_from": iso, "date_to": iso},
    )
    assert cashier.status_code == 200, cashier.text
    cdata = cashier.json()
    crb = next(x for x in cdata["reload"]["per_brand"] if x["brand_id"] == brand["id"])
    assert D(str(crb["running_balance"])) == D("700")
    assert "profit" not in crb
    csb = next(x for x in cdata["sim"]["per_brand"] if x["brand_id"] == brand["id"])
    assert csb["stock_qty"] == 6
    assert "profit" not in csb
    assert "profit" not in cdata["sim"]

    # Date filtering: an adjacent date has none of these rows.
    other = _unique_date()
    while other == day:
        other = _unique_date()
    filtered = ctx7a["c"].get(
        f"{API}/reload-sim/dashboard",
        headers=ctx7a["A"],
        params={"date_from": other.isoformat(), "date_to": other.isoformat()},
    )
    assert filtered.status_code == 200
    assert filtered.json()["reload"]["per_brand"] == []
    assert filtered.json()["sim"]["per_brand"] == []

    today_default = ctx7a["c"].get(f"{API}/reload-sim/dashboard", headers=ctx7a["A"])
    assert today_default.status_code == 200


def test_chunk7a_wallet_balance_updates_multiple_days_and_negative_allowed(ctx7a):
    brand = _new_brand(ctx7a)
    d1, d2, d3, d4 = (_unique_date(i) for i in range(4))
    assert _new_topup(ctx7a, brand["id"], amount="500", source="OWNER", day=d1).status_code == 201
    assert _new_customer_sale(ctx7a, brand["id"], amount="200", day=d2).status_code == 201
    r = ctx7a["c"].get(
        f"{API}/reload-sim/wallet-balance",
        headers=ctx7a["C"],
        params={"brand_id": brand["id"]},
    )
    assert r.status_code == 200, r.text
    assert D(str(r.json()["wallet_running_balance"])) == D("300")

    assert _new_topup(ctx7a, brand["id"], amount="100", source="DRAWER", day=d3).status_code == 201
    assert _new_customer_sale(ctx7a, brand["id"], amount="700", day=d4).status_code == 201
    r2 = ctx7a["c"].get(
        f"{API}/reload-sim/wallet-balance",
        headers=ctx7a["A"],
        params={"brand_id": brand["id"]},
    )
    assert r2.status_code == 200, r2.text
    assert D(str(r2.json()["wallet_running_balance"])) == D("-300")  # negative allowed

    listed = ctx7a["c"].get(
        f"{API}/reload-sim/wallet-balance", headers=ctx7a["C"]
    )
    assert listed.status_code == 200
    row = next(x for x in listed.json() if x["brand_id"] == brand["id"])
    assert D(str(row["wallet_running_balance"])) == D("-300")


# ---------------------------------------------------------------------------
# Part I - Day End expected_cash integration (no POS ledger entries)
# ---------------------------------------------------------------------------
def test_chunk7a_expected_cash_includes_drawer_reload_sim_only(ctx7a):
    brand = _new_brand(ctx7a)
    day = _unique_date()
    iso = day.isoformat()
    start = ctx7a["c"].post(
        f"{API}/day/start",
        headers=ctx7a["A"],
        json={
            "business_date": iso,
            "opening_cash": "1000",
            "denominations": {"1000": 1},
        },
    )
    assert start.status_code == 200, start.text
    day_session_id = start.json()["day_session_id"]

    db = _db()
    try:
        ledger_before = int(
            db.scalar(
                select(func.count(LedgerEntry.id)).where(
                    LedgerEntry.branch_id == ctx7a["branch_id"],
                    LedgerEntry.entry_date == day,
                )
            )
            or 0
        )
    finally:
        db.close()

    expected = _expected_cash(ctx7a, day)
    assert expected == D("1000")

    # Reload customer sales: CASH affects drawer, ONLINE does not.
    assert _new_customer_sale(ctx7a, brand["id"], amount="500", payment_method="CASH", day=day).status_code == 201
    assert _expected_cash(ctx7a, day) - expected == D("500")
    assert _new_customer_sale(ctx7a, brand["id"], amount="300", payment_method="ONLINE", day=day).status_code == 201
    assert _expected_cash(ctx7a, day) - expected == D("500")

    # Top-ups: DRAWER decreases drawer, OWNER does not.
    assert _new_topup(ctx7a, brand["id"], amount="200", source="DRAWER", day=day).status_code == 201
    assert _expected_cash(ctx7a, day) - expected == D("300")
    assert _new_topup(ctx7a, brand["id"], amount="100", source="OWNER", day=day).status_code == 201
    assert _expected_cash(ctx7a, day) - expected == D("300")

    # SIM buys: drawer_effect=true decreases drawer, false does not.
    assert _new_sim_buy(
        ctx7a, brand["id"], unit_buy_price="100", quantity=3, drawer_effect=True, day=day
    ).status_code == 201
    assert _expected_cash(ctx7a, day) - expected == D("0")
    assert _new_sim_buy(
        ctx7a, brand["id"], unit_buy_price="125", quantity=2, drawer_effect=False, day=day
    ).status_code == 201
    assert _expected_cash(ctx7a, day) - expected == D("0")

    # SIM sales: CASH increases drawer, ONLINE does not.
    assert _new_sim_sale(
        ctx7a, brand["id"], unit_sale_price="200", quantity=2, payment_method="CASH", day=day
    ).status_code == 201
    assert _expected_cash(ctx7a, day) - expected == D("400")
    assert _new_sim_sale(
        ctx7a, brand["id"], unit_sale_price="175", quantity=2, payment_method="ONLINE", day=day
    ).status_code == 201
    assert _expected_cash(ctx7a, day) - expected == D("400")
    assert _expected_cash(ctx7a, day) == D("1400")

    db = _db()
    try:
        # No ledger entries were created for reload/SIM.
        ledger_after = int(
            db.scalar(
                select(func.count(LedgerEntry.id)).where(
                    LedgerEntry.branch_id == ctx7a["branch_id"],
                    LedgerEntry.entry_date == day,
                )
            )
            or 0
        )
        assert ledger_after == ledger_before
        summary = build_ledger_summary(
            db, branch_id=ctx7a["branch_id"], date_from=day, date_to=day
        )
        opening = D(str(db.scalar(
            select(DaySession.opening_cash).where(DaySession.id == uuid.UUID(day_session_id))
        )))
        drawer = D(str(summary.cash_drawer.amount))
        reload_sim_net = (
            D("500")
            - D("200")
            - D("300")
            + D("400")
        )
        assert _expected_cash(ctx7a, day) == opening + drawer + reload_sim_net
        assert _expected_cash(ctx7a, day) >= opening + drawer
    finally:
        db.close()
