"""Every permission enforced by a route must be created by the security baseline,
and the Cashier role must receive the permissions the Requirements v2.0 baseline
grants it.

Chunk 36 moved the canonical list into ``app.services.role_seed`` so the setup
wizard and the standalone bootstrap script share one definition.
"""
import re
from pathlib import Path

from app.services.role_seed import CASHIER_PERMISSION_CODES, PERMISSIONS

ROOT = Path(__file__).resolve().parents[2]
BOOTSTRAP = ROOT / "scripts" / "bootstrap_security.py"
ROLE_SEED = ROOT / "backend" / "app" / "services" / "role_seed.py"


def _route_permission_codes():
    codes = set()
    for path in (ROOT / "backend" / "app").rglob("*.py"):
        codes.update(re.findall(r"require_permission\(['\"]([A-Z_]+)['\"]\)", path.read_text(encoding="utf-8")))
    return codes


def test_bootstrap_defines_every_route_permission():
    defined = {code for code, _name, _desc in PERMISSIONS}
    assert _route_permission_codes() <= defined


def test_bootstrap_script_uses_canonical_seed():
    text = BOOTSTRAP.read_text(encoding="utf-8")
    assert "from app.services.role_seed import seed_default_roles" in text
    assert "seed_default_roles(db)" in text
    assert ROLE_SEED.is_file()


def test_cashier_has_read_only_item_access():
    # Manager decision (Session 3A, C6 / Option A): Cashier can view the item
    # master but must not create or edit items.
    assert "ITEM_EDIT" not in CASHIER_PERMISSION_CODES
    assert "STOCK_VIEW" in CASHIER_PERMISSION_CODES
    assert "PURCHASE_ENTRY" in CASHIER_PERMISSION_CODES
    # ...and never cost entry or Admin controls.
    for forbidden in ("PURCHASE_COST", "STOCK_ADJUST", "ADMIN_PANEL", "BACKUP_MANAGE", "WARRANTY_DECIDE"):
        assert forbidden not in CASHIER_PERMISSION_CODES
