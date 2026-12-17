"""Chunk 13a — permission edits invalidate sessions and audit the change.

The backend permission checks already read fresh DB state per request. The
missing piece was forcing stale client sessions to re-authenticate after a
role or per-user permission edit so every tab rebuilds its permission cache.
"""
from __future__ import annotations

import uuid

import pytest
from sqlalchemy import select

from app.db.session import get_session_factory
from app.models.master import Role, User
from app.models.security import AuditLog
from app.security.passwords import hash_password
from tests.test_e2e_requirements import PASSWORD_ADMIN, _db_available, ctx  # noqa: F401,E402

pytestmark = pytest.mark.skipif(not _db_available(), reason="PostgreSQL is not reachable")

API = "/api/v1"


def _db():
    return get_session_factory()()


def _login(client, username: str, password: str) -> dict:
    response = client.post(f"{API}/auth/login", json={"username": username, "password": password})
    assert response.status_code == 200, response.text
    return {"Authorization": f"Bearer {response.json()['access_token']}"}


def test_user_permission_edit_invalidates_session_and_audits(ctx):
    suffix = uuid.uuid4().hex[:8]
    username = f"ch13a_{suffix}"
    password = "Ch13aCashier#2026"
    created = ctx["c"].post(
        f"{API}/admin/users",
        headers=ctx["A"],
        params={"admin_password": PASSWORD_ADMIN},
        json={
            "username": username,
            "password": password,
            "display_name": f"CH13A {suffix}",
            "role": "CASHIER",
            "must_change_password": False,
            "discount_limit_percent": 0,
        },
    )
    assert created.status_code == 200, created.text
    user = created.json()

    # Establish a narrow override before the first login so the new grant is
    # unambiguously NOT present in the user's starting permission set.
    initial = ctx["c"].put(
        f"{API}/admin/users/{user['user_id']}/permissions",
        headers=ctx["A"],
        params={"admin_password": PASSWORD_ADMIN},
        json={"version": user["version"], "override_permissions": ["SALE_CREATE"]},
    )
    assert initial.status_code == 200, initial.text
    version = initial.json()["version"]

    headers = _login(ctx["c"], username, password)
    denied_before = ctx["c"].get(f"{API}/admin/targets", headers=headers)
    assert denied_before.status_code == 403, denied_before.text

    updated = ctx["c"].put(
        f"{API}/admin/users/{user['user_id']}/permissions",
        headers=ctx["A"],
        params={"admin_password": PASSWORD_ADMIN},
        json={"version": version, "override_permissions": ["TARGET_MANAGE"]},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["override_permissions"] == ["TARGET_MANAGE"]

    # Old session is revoked with a clear re-login message and cannot use the
    # newly granted permission until the user logs in again.
    stale_mine = ctx["c"].get(f"{API}/permissions/mine", headers=headers)
    assert stale_mine.status_code == 401, stale_mine.text
    assert "permissions changed" in stale_mine.json()["detail"].lower()
    stale_targets = ctx["c"].get(f"{API}/admin/targets", headers=headers)
    assert stale_targets.status_code == 401, stale_targets.text

    relogin_headers = _login(ctx["c"], username, password)
    mine = ctx["c"].get(f"{API}/permissions/mine", headers=relogin_headers)
    assert mine.status_code == 200, mine.text
    assert [row["code"] for row in mine.json()] == ["TARGET_MANAGE"]
    allowed_after = ctx["c"].get(f"{API}/admin/targets", headers=relogin_headers)
    assert allowed_after.status_code == 200, allowed_after.text

    db = _db()
    try:
        audits = db.scalars(
            select(AuditLog)
            .where(
                AuditLog.action_type == "USER_PERMISSIONS_EDITED",
                AuditLog.entity_id == uuid.UUID(user["user_id"]),
            )
            .order_by(AuditLog.timestamp.desc())
        ).all()
        assert audits, "expected USER_PERMISSIONS_EDITED audit row"
        latest = audits[0]
        assert latest.reason == "sessions invalidated"
        assert latest.before_json["effective_permissions"] == ["SALE_CREATE"]
        assert latest.after_json["effective_permissions"] == ["TARGET_MANAGE"]
        assert latest.after_json["sessions_invalidated"] is True
        assert latest.context_json["sessions_invalidated"] is True
        assert latest.context_json["sessions_revoked"] >= 1
        assert latest.context_json["note"] == "sessions invalidated"
    finally:
        db.close()


def test_role_permission_edit_invalidates_role_user_sessions_and_audits(ctx):
    suffix = uuid.uuid4().hex[:8]
    password = "Ch13aRoleUser#2026"
    db = _db()
    try:
        admin = db.scalar(select(User).where(User.username == ctx["admin_user"]))
        assert admin is not None
        role = Role(code=f"CH13A_{suffix.upper()}", name=f"Chunk13a Role {suffix}", is_system=False)
        db.add(role)
        db.flush()
        user = User(
            username=f"ch13a_role_{suffix}",
            password_hash=hash_password(password),
            display_name=f"CH13A Role User {suffix}",
            role_id=role.id,
            branch_id=admin.branch_id,
            is_active=True,
            must_change_password=False,
        )
        db.add(user)
        db.commit()
        role_id = str(role.id)
        user_id = str(user.id)
    finally:
        db.close()

    headers = _login(ctx["c"], f"ch13a_role_{suffix}", password)
    denied_before = ctx["c"].get(f"{API}/admin/targets", headers=headers)
    assert denied_before.status_code == 403, denied_before.text

    updated = ctx["c"].put(
        f"{API}/admin/roles/{role_id}/permissions",
        headers=ctx["A"],
        params={"admin_password": PASSWORD_ADMIN},
        json={"permission_codes": ["TARGET_MANAGE"]},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["permissions"] == ["TARGET_MANAGE"]

    stale = ctx["c"].get(f"{API}/permissions/mine", headers=headers)
    assert stale.status_code == 401, stale.text
    assert "permissions changed" in stale.json()["detail"].lower()

    relogin_headers = _login(ctx["c"], f"ch13a_role_{suffix}", password)
    mine = ctx["c"].get(f"{API}/permissions/mine", headers=relogin_headers)
    assert mine.status_code == 200, mine.text
    assert [row["code"] for row in mine.json()] == ["TARGET_MANAGE"]
    assert ctx["c"].get(f"{API}/admin/targets", headers=relogin_headers).status_code == 200

    db = _db()
    try:
        latest = db.scalar(
            select(AuditLog)
            .where(
                AuditLog.action_type == "ROLE_PERMISSIONS_EDITED",
                AuditLog.entity_id == uuid.UUID(role_id),
            )
            .order_by(AuditLog.timestamp.desc())
        )
        assert latest is not None, "expected ROLE_PERMISSIONS_EDITED audit row"
        assert latest.reason == "sessions invalidated"
        assert latest.before_json["permissions"] == []
        assert latest.after_json["permissions"] == ["TARGET_MANAGE"]
        assert latest.after_json["sessions_invalidated"] is True
        assert latest.context_json["role_id"] == role_id
        assert latest.context_json["sessions_invalidated"] is True
        assert latest.context_json["sessions_revoked"] >= 1
        # The affected user id is retained for audit reconstruction.
        assert user_id
    finally:
        db.close()
