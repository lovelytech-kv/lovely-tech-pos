"""Admin dashboard widget preferences (Chunk 27).

Exercises the real HTTP stack against PostgreSQL: defaults are all-on, changes
persist per admin, unknown keys are ignored, and a cashier is denied.
"""
import os
import subprocess
import sys
import uuid
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text

from app.core.config import settings
from app.main import app

ROOT = Path(__file__).resolve().parents[2]
PASSWORD_ADMIN = "PrefsAdminPass#2026"
PASSWORD_CASHIER = "PrefsCashierPass#2026"


def _db_available() -> bool:
    try:
        with create_engine(settings.database_url).connect() as conn:
            conn.execute(text("SELECT 1"))
        return True
    except Exception:
        return False


pytestmark = pytest.mark.skipif(not _db_available(), reason="PostgreSQL is not reachable")


@pytest.fixture(scope="module")
def prefs_ctx():
    suffix = uuid.uuid4().hex[:8]
    env = dict(
        os.environ,
        ADMIN_USERNAME=f"prefs_admin_{suffix}",
        ADMIN_PASSWORD=PASSWORD_ADMIN,
        CASHIER_USERNAME=f"prefs_cashier_{suffix}",
        CASHIER_PASSWORD=PASSWORD_CASHIER,
    )
    subprocess.run(
        [sys.executable, str(ROOT / "scripts" / "bootstrap_security.py")],
        cwd=ROOT / "backend",
        env=env,
        check=True,
        capture_output=True,
    )
    client = TestClient(app)

    def login(username: str, password: str):
        response = client.post("/api/v1/auth/login", json={"username": username, "password": password})
        assert response.status_code == 200, response.text
        return {"Authorization": f"Bearer {response.json()['access_token']}"}

    return client, login(env["ADMIN_USERNAME"], PASSWORD_ADMIN), login(env["CASHIER_USERNAME"], PASSWORD_CASHIER)


def test_dashboard_widgets_default_on_persist_and_reject_cashier(prefs_ctx):
    client, admin, cashier = prefs_ctx

    response = client.get("/api/v1/preferences/dashboard", headers=admin)
    assert response.status_code == 200, response.text
    widgets = response.json()["widgets"]
    assert set(widgets) == {
        "today_sales",
        "pending_repairs",
        "low_stock",
        "target_progress",
        "recent_sales",
        "backup_status",
    }
    assert all(value is True for value in widgets.values())

    response = client.put(
        "/api/v1/preferences/dashboard",
        headers=admin,
        json={"widgets": {"low_stock": False, "unknown_widget": False}},
    )
    assert response.status_code == 200, response.text
    updated = response.json()["widgets"]
    assert updated["low_stock"] is False
    assert updated["today_sales"] is True
    assert "unknown_widget" not in updated

    response = client.get("/api/v1/preferences/dashboard", headers=admin)
    assert response.status_code == 200, response.text
    assert response.json()["widgets"]["low_stock"] is False

    assert client.get("/api/v1/preferences/dashboard", headers=cashier).status_code == 403
    assert client.put(
        "/api/v1/preferences/dashboard",
        headers=cashier,
        json={"widgets": {"today_sales": False}},
    ).status_code == 403


def test_pos_preferences_per_user_persist_and_validate(prefs_ctx):
    client, admin, cashier = prefs_ctx

    # Defaults for cashier
    res = client.get("/api/v1/preferences/pos", headers=cashier)
    assert res.status_code == 200, res.text
    assert res.json() == {
        "default_discount_method": "RS",
        "invoice_auto_print": True,
        "default_payment_method": "CASH",
    }

    # Cashier updates preferences
    res = client.put(
        "/api/v1/preferences/pos",
        headers=cashier,
        json={
            "default_discount_method": "PERCENT",
            "invoice_auto_print": False,
            "default_payment_method": "CARD",
        },
    )
    assert res.status_code == 200, res.text
    assert res.json() == {
        "default_discount_method": "PERCENT",
        "invoice_auto_print": False,
        "default_payment_method": "CARD",
    }

    # Reload persists for cashier
    assert client.get("/api/v1/preferences/pos", headers=cashier).json() == {
        "default_discount_method": "PERCENT",
        "invoice_auto_print": False,
        "default_payment_method": "CARD",
    }

    # Admin still sees their own independent defaults (per-user, not global)
    assert client.get("/api/v1/preferences/pos", headers=admin).json() == {
        "default_discount_method": "RS",
        "invoice_auto_print": True,
        "default_payment_method": "CASH",
    }

    # Partial update preserves other keys
    res = client.put(
        "/api/v1/preferences/pos",
        headers=cashier,
        json={"default_payment_method": "ONLINE"},
    )
    assert res.status_code == 200, res.text
    assert res.json() == {
        "default_discount_method": "PERCENT",
        "invoice_auto_print": False,
        "default_payment_method": "ONLINE",
    }

    # Invalid values rejected
    assert client.put(
        "/api/v1/preferences/pos",
        headers=cashier,
        json={"default_discount_method": "INVALID"},
    ).status_code == 422
    assert client.put(
        "/api/v1/preferences/pos",
        headers=cashier,
        json={"default_payment_method": "CRYPTO"},
    ).status_code == 422
