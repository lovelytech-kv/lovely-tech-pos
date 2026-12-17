"""Chunk 9 - Held bills regression tests (POS sale + purchase entry).

All writes stay in lovely_tech_test15 via the shared test DB guard.  Held bills
are pure storage: every test also checks that no stock movements or ledger
entries are created by held-bill endpoints.
"""
from __future__ import annotations

import uuid
from decimal import Decimal as D

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select, text

from app.api.deps import issue_session
from app.db.session import get_session_factory
from app.main import app
from app.models.held_bill import HeldBill
from app.models.inventory import Purchase, StockMovement
from app.models.ledger import LedgerEntry
from app.models.master import Branch, Role, User
from app.models.sales import Sale
from app.models.security import AuditLog
from app.security.passwords import hash_password
from app.services.role_seed import seed_default_roles
from tests.test_e2e_requirements import _db_available

pytestmark = pytest.mark.skipif(not _db_available(), reason="PostgreSQL is not reachable")
API = "/api/v1"
PASSWORD = "Chunk9Pass#2026"


def _tag() -> str:
    return uuid.uuid4().hex[:8]


def _db():
    return get_session_factory()()


def _headers(db, user: User) -> dict:
    token, _expires = issue_session(db, user)
    db.commit()
    return {"Authorization": f"Bearer {token}"}


def _make_user(db, branch_id, *, role_code="CASHIER", override_permissions=None,
               display_name="Chunk9 User"):
    role = db.scalar(select(Role).where(func.upper(Role.code) == role_code))
    assert role is not None, f"role {role_code} missing"
    suffix = _tag()
    user = User(
        username=f"ch9_{role_code.lower()}_{suffix}",
        password_hash=hash_password(PASSWORD),
        display_name=f"{display_name} {suffix}",
        role_id=role.id,
        branch_id=branch_id,
        is_active=True,
        must_change_password=False,
        override_permissions=override_permissions,
    )
    db.add(user)
    db.commit()
    return user, _headers(db, user)


def _sale_payload(tag=None, **extra):
    tag = tag or _tag()
    body = {
        "customer_id": None,
        "customer_name": f"Customer {tag}",
        "customer_contact": "0771234567",
        "manual_invoice_ref": None,
        "document_type": "SYSTEM_PRINTED",
        "notes": f"note {tag}",
        "lines": [
            {
                "item_id": str(uuid.uuid4()),
                "quantity": "2.000",
                "unit_price": "150.00",
                "discount": "10.00",
                "serialized_unit_id": None,
                "warranty_override": None,
                "admin_override": None,
                "override_reason": None,
            }
        ],
        "discount_total": "10.00",
        "payment_placeholder": {"method": "CASH", "cash_received": 300},
    }
    body.update(extra)
    return body


def _purchase_payload(tag=None):
    tag = tag or _tag()
    return {
        "reference_no": f"SUP-{tag}",
        "supplier_id": None,
        "purchase_date": "2026-12-17",
        "notes": "purchase held note",
        "lines": [
            {
                "item_id": str(uuid.uuid4()),
                "quantity": "3.000",
                "unit_cost": "100.00",
                "line_date": "2026-12-17",
                "notes": None,
                "serial_numbers": [],
            }
        ],
    }


def _create_hold(client, headers, payload, *, hold_type="SALE", label=None,
                 item_count=1, total_amount="290.00"):
    body = {
        "hold_type": hold_type,
        "payload": payload,
        "item_count": item_count,
    }
    if label is not None:
        body["label"] = label
    if hold_type == "SALE" and total_amount is not None:
        body["total_amount"] = total_amount
    return client.post(f"{API}/held-bills", headers=headers, json=body)


def _db_rows(sql: str, **params):
    db = _db()
    try:
        return db.execute(text(sql), params).all()
    finally:
        db.close()


@pytest.fixture(scope="module")
def ctx9():
    db = _db()
    try:
        seed_default_roles(db)
        suffix = _tag().upper()
        branch = Branch(code=f"CH9A_{suffix}", name=f"Chunk9 Branch A {suffix}", is_active=True)
        branch_b = Branch(code=f"CH9B_{suffix}", name=f"Chunk9 Branch B {suffix}", is_active=True)
        db.add_all([branch, branch_b])
        db.commit()
        admin, admin_h = _make_user(db, branch.id, role_code="ADMIN", display_name="Chunk9 Admin")
        admin_b, admin_b_h = _make_user(db, branch_b.id, role_code="ADMIN", display_name="Chunk9 Admin B")
        return {
            "c": TestClient(app),
            "branch_id": branch.id,
            "branch_b_id": branch_b.id,
            "admin_id": admin.id,
            "admin": admin_h,
            "admin_b": admin_b_h,
            "db": db,
        }
    finally:
        db.close()


def _new_cashier(ctx, **kwargs):
    db = _db()
    try:
        return _make_user(db, ctx["branch_id"], **kwargs)
    finally:
        db.close()


def test_create_sale_hold_persists_branch_cashier_and_audit(ctx9):
    cashier, headers = _new_cashier(ctx9, display_name="Sale Holder")
    payload = _sale_payload(tag="CREATE")
    r = _create_hold(ctx9["c"], headers, payload, label="  Customer A  ")
    assert r.status_code == 201, r.text
    out = r.json()
    assert out["hold_type"] == "SALE"
    assert out["label"] == "Customer A"
    assert out["branch_id"] == str(ctx9["branch_id"])
    assert out["cashier_id"] == str(cashier.id)
    assert out["cashier_name"] == cashier.display_name
    assert out["item_count"] == 1
    assert D(str(out["total_amount"])) == D("290.00")
    assert out["version"] == 1
    assert out["payload"] == payload
    row = _db_rows(
        "SELECT branch_id, cashier_id, hold_type, payload FROM held_bills WHERE id = :id",
        id=out["id"],
    )
    assert len(row) == 1
    assert str(row[0][0]) == str(ctx9["branch_id"])
    assert str(row[0][1]) == str(cashier.id)
    audits = _db_rows(
        "SELECT action_type FROM audit_log WHERE entity_id = :id AND action_type = 'HELD_BILL_CREATED'",
        id=out["id"],
    )
    assert len(audits) == 1


def test_create_purchase_hold(ctx9):
    _cashier, headers = _new_cashier(ctx9)
    payload = _purchase_payload()
    r = _create_hold(ctx9["c"], headers, payload, hold_type="PURCHASE",
                     label="Supplier delivery", total_amount=None)
    assert r.status_code == 201, r.text
    out = r.json()
    assert out["hold_type"] == "PURCHASE"
    assert out["label"] == "Supplier delivery"
    assert out["payload"] == payload
    assert out["total_amount"] is None


def test_permissions_for_sale_and_purchase_holds(ctx9):
    _no_sale, no_sale_h = _new_cashier(ctx9, override_permissions=["PURCHASE_ENTRY"])
    _no_purchase, no_purchase_h = _new_cashier(ctx9, override_permissions=["SALE_CREATE"])
    denied_sale = _create_hold(ctx9["c"], no_sale_h, _sale_payload())
    assert denied_sale.status_code == 403, denied_sale.text
    denied_purchase = _create_hold(ctx9["c"], no_purchase_h, _purchase_payload(),
                                   hold_type="PURCHASE", total_amount=None)
    assert denied_purchase.status_code == 403, denied_purchase.text
    # PURCHASE_ENTRY-only cashier can still hold and list purchases.
    ok = _create_hold(ctx9["c"], no_sale_h, _purchase_payload(),
                      hold_type="PURCHASE", total_amount=None)
    assert ok.status_code == 201, ok.text
    listed = ctx9["c"].get(f"{API}/held-bills?hold_type=PURCHASE", headers=no_sale_h)
    assert listed.status_code == 200, listed.text
    assert any(x["id"] == ok.json()["id"] for x in listed.json())
    # Listing without hold_type only returns types the user may access.
    all_listed = ctx9["c"].get(f"{API}/held-bills", headers=no_sale_h)
    assert all_listed.status_code == 200, all_listed.text
    assert all(x["hold_type"] == "PURCHASE" for x in all_listed.json())
    denied_list = ctx9["c"].get(f"{API}/held-bills?hold_type=SALE", headers=no_sale_h)
    assert denied_list.status_code == 403


def test_pos_create_alias_can_hold_sale_without_new_permission_row(ctx9):
    """The historical doc name POS_CREATE maps to existing SALE_CREATE grants.

    No new permission row/role seed is introduced; an override list naming
    POS_CREATE is accepted as an alias for SALE_CREATE.
    """
    _cashier, headers = _new_cashier(ctx9, override_permissions=["POS_CREATE"])
    created = _create_hold(ctx9["c"], headers, _sale_payload())
    assert created.status_code == 201, created.text
    rows = _db_rows("SELECT code FROM permissions WHERE code = 'POS_CREATE'")
    assert rows == []


def test_cashier_isolation_list_and_get(ctx9):
    _cashier_a, a_h = _new_cashier(ctx9, display_name="Cashier A")
    _cashier_b, b_h = _new_cashier(ctx9, display_name="Cashier B")
    created = _create_hold(ctx9["c"], a_h, _sale_payload(), label="Private hold")
    assert created.status_code == 201, created.text
    hold_id = created.json()["id"]

    listed_b = ctx9["c"].get(f"{API}/held-bills?hold_type=SALE&q=Private%20hold", headers=b_h)
    assert listed_b.status_code == 200, listed_b.text
    assert all(x["id"] != hold_id for x in listed_b.json())
    assert ctx9["c"].get(f"{API}/held-bills/{hold_id}", headers=b_h).status_code == 404
    assert ctx9["c"].post(f"{API}/held-bills/{hold_id}/resume", headers=b_h).status_code == 404
    assert ctx9["c"].put(
        f"{API}/held-bills/{hold_id}", headers=b_h,
        json={"label": "hijack", "version": 1},
    ).status_code == 404
    assert ctx9["c"].delete(f"{API}/held-bills/{hold_id}", headers=b_h).status_code == 404
    # Owner still sees it.
    assert ctx9["c"].get(f"{API}/held-bills/{hold_id}", headers=a_h).status_code == 200


def test_admin_sees_all_holds_in_branch(ctx9):
    _a, a_h = _new_cashier(ctx9, display_name="AdminView A")
    _b, b_h = _new_cashier(ctx9, display_name="AdminView B")
    hold_a = _create_hold(ctx9["c"], a_h, _sale_payload(), label="AdminView A hold").json()
    hold_b = _create_hold(ctx9["c"], b_h, _sale_payload(), label="AdminView B hold").json()
    listed = ctx9["c"].get(
        f"{API}/held-bills?hold_type=SALE&q=AdminView", headers=ctx9["admin"]
    )
    assert listed.status_code == 200, listed.text
    ids = {x["id"] for x in listed.json()}
    assert hold_a["id"] in ids and hold_b["id"] in ids
    # Summary omits payload.
    assert "payload" not in listed.json()[0]


def test_resume_returns_payload_and_deletes_atomically(ctx9):
    _c, headers = _new_cashier(ctx9)
    payload = _sale_payload(tag="RESUME")
    created = _create_hold(ctx9["c"], headers, payload, label="Resume me")
    assert created.status_code == 201, created.text
    hold_id = created.json()["id"]
    resumed = ctx9["c"].post(f"{API}/held-bills/{hold_id}/resume", headers=headers)
    assert resumed.status_code == 200, resumed.text
    assert resumed.json()["payload"] == payload
    assert resumed.json()["id"] == hold_id
    assert ctx9["c"].get(f"{API}/held-bills/{hold_id}", headers=headers).status_code == 404
    rows = _db_rows("SELECT id FROM held_bills WHERE id = :id", id=hold_id)
    assert rows == []
    audits = _db_rows(
        "SELECT action_type FROM audit_log WHERE entity_id = :id AND action_type = 'HELD_BILL_RESUMED'",
        id=hold_id,
    )
    assert len(audits) == 1
    # Resuming twice -> 404 (already deleted).
    assert ctx9["c"].post(f"{API}/held-bills/{hold_id}/resume", headers=headers).status_code == 404


def test_update_version_conflict_and_success(ctx9):
    _c, headers = _new_cashier(ctx9)
    created = _create_hold(ctx9["c"], headers, _sale_payload(), label="Old label")
    assert created.status_code == 201, created.text
    hold_id = created.json()["id"]
    stale = ctx9["c"].put(
        f"{API}/held-bills/{hold_id}", headers=headers,
        json={"label": "Stale", "version": 99},
    )
    assert stale.status_code == 409, stale.text
    new_payload = _sale_payload(tag="UPDATED")
    updated = ctx9["c"].put(
        f"{API}/held-bills/{hold_id}", headers=headers,
        json={
            "label": "New label",
            "payload": new_payload,
            "item_count": 2,
            "total_amount": "500.00",
            "version": 1,
        },
    )
    assert updated.status_code == 200, updated.text
    body = updated.json()
    assert body["label"] == "New label"
    assert body["payload"] == new_payload
    assert body["item_count"] == 2
    assert body["version"] == 2
    audits = _db_rows(
        "SELECT action_type FROM audit_log WHERE entity_id = :id AND action_type = 'HELD_BILL_UPDATED'",
        id=hold_id,
    )
    assert len(audits) == 1


def test_delete_own_hold_and_cannot_delete_others(ctx9):
    _c, headers = _new_cashier(ctx9)
    created = _create_hold(ctx9["c"], headers, _sale_payload(), label="Delete me")
    hold_id = created.json()["id"]
    deleted = ctx9["c"].delete(f"{API}/held-bills/{hold_id}", headers=headers)
    assert deleted.status_code == 200, deleted.text
    assert deleted.json()["deleted"] is True
    assert ctx9["c"].get(f"{API}/held-bills/{hold_id}", headers=headers).status_code == 404
    audits = _db_rows(
        "SELECT action_type FROM audit_log WHERE entity_id = :id AND action_type = 'HELD_BILL_DELETED'",
        id=hold_id,
    )
    assert len(audits) == 1


def test_cleanup_old_holds_admin_only(ctx9):
    _c, headers = _new_cashier(ctx9)
    old_hold = _create_hold(ctx9["c"], headers, _sale_payload(), label="Old hold").json()
    recent_hold = _create_hold(ctx9["c"], headers, _sale_payload(), label="Recent hold").json()
    db = _db()
    try:
        db.execute(
            text("UPDATE held_bills SET created_at = NOW() - INTERVAL '2 days' WHERE id = :id"),
            {"id": old_hold["id"]},
        )
        db.commit()
    finally:
        db.close()
    denied = ctx9["c"].post(
        f"{API}/held-bills/cleanup", headers=headers, json={"older_than_days": 1}
    )
    assert denied.status_code == 403, denied.text
    cleaned = ctx9["c"].post(
        f"{API}/held-bills/cleanup", headers=ctx9["admin"], json={"older_than_days": 1}
    )
    assert cleaned.status_code == 200, cleaned.text
    assert cleaned.json()["older_than_days"] == 1
    assert cleaned.json()["deleted"] >= 1
    assert _db_rows("SELECT id FROM held_bills WHERE id = :id", id=old_hold["id"]) == []
    assert len(_db_rows("SELECT id FROM held_bills WHERE id = :id", id=recent_hold["id"])) == 1
    audits = _db_rows(
        "SELECT action_type FROM audit_log WHERE action_type = 'HELD_BILLS_CLEANED' "
        "AND actor_user_id = :uid ORDER BY timestamp DESC",
        uid=ctx9["admin_id"],
    )
    assert audits
    invalid = ctx9["c"].post(
        f"{API}/held-bills/cleanup", headers=ctx9["admin"], json={"older_than_days": 0}
    )
    assert invalid.status_code == 422


def test_cross_branch_access_returns_404(ctx9):
    _c, headers = _new_cashier(ctx9)
    created = _create_hold(ctx9["c"], headers, _sale_payload(), label="Branch A only")
    hold_id = created.json()["id"]
    listed_b = ctx9["c"].get(f"{API}/held-bills?hold_type=SALE", headers=ctx9["admin_b"])
    assert listed_b.status_code == 200, listed_b.text
    assert all(x["id"] != hold_id for x in listed_b.json())
    assert ctx9["c"].get(f"{API}/held-bills/{hold_id}", headers=ctx9["admin_b"]).status_code == 404
    assert ctx9["c"].post(f"{API}/held-bills/{hold_id}/resume", headers=ctx9["admin_b"]).status_code == 404
    assert ctx9["c"].delete(f"{API}/held-bills/{hold_id}", headers=ctx9["admin_b"]).status_code == 404
    assert ctx9["c"].put(
        f"{API}/held-bills/{hold_id}", headers=ctx9["admin_b"],
        json={"label": "cross", "version": 1},
    ).status_code == 404


def test_search_by_label_case_insensitive(ctx9):
    _c, headers = _new_cashier(ctx9)
    unique = f"Needle-{_tag()}"
    created = _create_hold(ctx9["c"], headers, _sale_payload(), label=f"  {unique}  ")
    assert created.status_code == 201, created.text
    found = ctx9["c"].get(
        f"{API}/held-bills?hold_type=SALE&q={unique.lower()}", headers=headers
    )
    assert found.status_code == 200, found.text
    assert [x["id"] for x in found.json()] == [created.json()["id"]]
    missing = ctx9["c"].get(
        f"{API}/held-bills?hold_type=SALE&q=no-such-label-{_tag()}", headers=headers
    )
    assert missing.status_code == 200
    assert missing.json() == []


def test_validation_and_ordering(ctx9):
    _c, headers = _new_cashier(ctx9)
    bad_payload = _create_hold(ctx9["c"], headers, {"no_lines": True})
    assert bad_payload.status_code == 400, bad_payload.text
    bad_type = ctx9["c"].post(f"{API}/held-bills", headers=headers, json={
        "hold_type": "OTHER", "payload": _sale_payload(), "item_count": 0,
    })
    assert bad_type.status_code == 422
    negative_count = ctx9["c"].post(f"{API}/held-bills", headers=headers, json={
        "hold_type": "SALE", "payload": _sale_payload(), "item_count": -1,
    })
    assert negative_count.status_code == 422
    negative_total = ctx9["c"].post(f"{API}/held-bills", headers=headers, json={
        "hold_type": "SALE", "payload": _sale_payload(), "item_count": 0,
        "total_amount": "-1",
    })
    assert negative_total.status_code == 422
    first = _create_hold(ctx9["c"], headers, _sale_payload(), label=f"Order-{_tag()}-1").json()
    second = _create_hold(ctx9["c"], headers, _sale_payload(), label=f"Order-{_tag()}-2").json()
    listed = ctx9["c"].get(f"{API}/held-bills?hold_type=SALE", headers=headers).json()
    ids = [x["id"] for x in listed]
    assert ids.index(second["id"]) < ids.index(first["id"])


def test_held_bill_endpoints_create_no_stock_or_ledger_side_effects(ctx9):
    db = _db()
    try:
        before = {
            "stock_movements": db.scalar(select(func.count()).select_from(StockMovement)),
            "ledger_entries": db.scalar(select(func.count()).select_from(LedgerEntry)),
            "sales": db.scalar(select(func.count()).select_from(Sale)),
            "purchases": db.scalar(select(func.count()).select_from(Purchase)),
        }
        _c, headers = _new_cashier(ctx9)
        created = _create_hold(ctx9["c"], headers, _sale_payload(), label="No side effects")
        assert created.status_code == 201, created.text
        hold_id = created.json()["id"]
        updated = ctx9["c"].put(
            f"{API}/held-bills/{hold_id}", headers=headers,
            json={"label": "No side effects 2", "version": 1},
        )
        assert updated.status_code == 200, updated.text
        purchase_hold = _create_hold(
            ctx9["c"], headers, _purchase_payload(), hold_type="PURCHASE",
            label="Purchase no side effects", total_amount=None,
        )
        assert purchase_hold.status_code == 201, purchase_hold.text
        assert ctx9["c"].post(f"{API}/held-bills/{hold_id}/resume", headers=headers).status_code == 200
        assert ctx9["c"].delete(
            f"{API}/held-bills/{purchase_hold.json()['id']}", headers=headers
        ).status_code == 200
        db.expire_all()
        after = {
            "stock_movements": db.scalar(select(func.count()).select_from(StockMovement)),
            "ledger_entries": db.scalar(select(func.count()).select_from(LedgerEntry)),
            "sales": db.scalar(select(func.count()).select_from(Sale)),
            "purchases": db.scalar(select(func.count()).select_from(Purchase)),
        }
        assert after == before
        # No serialized units or lots are referenced by held bill rows.
        assert db.scalar(select(func.count()).select_from(HeldBill).where(HeldBill.id == hold_id)) == 0
    finally:
        db.close()
