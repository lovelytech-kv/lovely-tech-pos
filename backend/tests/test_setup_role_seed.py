"""Fresh-install security baseline.

The setup wizard used to create only the ADMIN role, so the first attempt to
add a CASHIER user failed with "Role CASHIER not configured".  These tests pin
the shared seed service used by ``/setup/initialize``.
"""
import uuid

from fastapi.testclient import TestClient
from sqlalchemy import func, select

from app.main import app
from app.models.master import Branch, Permission, Role, RolePermission, User
from app.security.passwords import hash_password
from app.services.role_seed import CASHIER_PERMISSION_CODES, PERMISSIONS, seed_default_roles


def _db():
    from app.db.session import get_session_factory
    return get_session_factory()()


def _branch(db) -> Branch:
    code = f"SEED_{uuid.uuid4().hex[:8].upper()}"
    branch = Branch(code=code, name=f"Seed Test {code}", is_active=True)
    db.add(branch)
    db.flush()
    return branch


def _admin(db, branch, password="SeedAdminPass#2026"):
    admin_role = db.scalar(select(Role).where(func.upper(Role.code) == "ADMIN"))
    assert admin_role is not None
    user = User(
        username=f"seed_admin_{uuid.uuid4().hex[:8]}",
        password_hash=hash_password(password),
        display_name="Seed Test Admin",
        role_id=admin_role.id,
        branch_id=branch.id,
        is_active=True,
        must_change_password=False,
    )
    db.add(user)
    db.commit()
    return user


def _headers(db, user):
    from app.api.deps import issue_session
    token, _expires = issue_session(db, user)
    db.commit()
    return {"Authorization": f"Bearer {token}"}


def _grant_count(db, role_code: str) -> int:
    role = db.scalar(select(Role).where(func.upper(Role.code) == role_code))
    return int(db.scalar(
        select(func.count()).select_from(RolePermission).where(RolePermission.role_id == role.id)
    ) or 0)


def test_seed_creates_admin_and_cashier_roles_idempotently():
    db = _db()
    try:
        seed_default_roles(db)
        db.commit()

        all_permission_count = int(db.scalar(select(func.count()).select_from(Permission)) or 0)
        assert all_permission_count >= len(PERMISSIONS)
        assert _grant_count(db, "ADMIN") == all_permission_count
        assert _grant_count(db, "CASHIER") >= len(CASHIER_PERMISSION_CODES)

        cashier_codes = set(db.scalars(
            select(Permission.code)
            .join(RolePermission, RolePermission.permission_id == Permission.id)
            .join(Role, Role.id == RolePermission.role_id)
            .where(func.upper(Role.code) == "CASHIER")
        ).all())
        assert "SALE_CREATE" in cashier_codes
        assert "STOCK_VIEW" in cashier_codes
        for forbidden in ("PURCHASE_COST", "ADMIN_PANEL", "ITEM_EDIT", "CREDIT_SETTLE"):
            assert forbidden not in cashier_codes

        before = (_grant_count(db, "ADMIN"), _grant_count(db, "CASHIER"))
        seed_default_roles(db)
        db.commit()
        after = (_grant_count(db, "ADMIN"), _grant_count(db, "CASHIER"))
        assert after == before
    finally:
        db.close()


def test_after_setup_seed_a_cashier_user_can_be_created():
    db = _db()
    try:
        seed_default_roles(db)
        branch = _branch(db)
        admin = _admin(db, branch)
        headers = _headers(db, admin)

        username = f"seed_cashier_{uuid.uuid4().hex[:8]}"
        client = TestClient(app)
        response = client.post(
            "/api/v1/admin/users",
            params={"admin_password": "SeedAdminPass#2026"},
            headers=headers,
            json={
                "username": username,
                "password": "CashierPass#2026",
                "display_name": "Seed Test Cashier",
                "role": "CASHIER",
                "discount_limit_percent": "5",
                "must_change_password": True,
            },
        )
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["username"] == username
        assert body["role"] == "CASHIER"

        created = db.scalar(select(User).where(User.username == username))
        assert created is not None
        assert created.role.code == "CASHIER"
    finally:
        db.close()
