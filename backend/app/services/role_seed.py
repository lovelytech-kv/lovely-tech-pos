"""Canonical security baseline for a Lovely Tech POS install.

Both the first-run setup wizard (``POST /api/v1/setup/initialize``) and the
standalone ``scripts/bootstrap_security.py`` helper seed roles from here, so a
fresh install and a scripted bootstrap can never drift apart again.

The functions are idempotent: existing roles and permission rows are reused and
only missing links are inserted.  Nothing is deleted except the historical
``CREDIT_SETTLE`` cashier grant, which the security baseline deliberately keeps
Admin-only.  ``RETURN_CREATE`` is no longer part of the default cashier seed
(returns/exchanges are explicitly grantable); existing historical grants and
per-user overrides are intentionally left untouched.
"""
from __future__ import annotations

from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from app.models.master import Permission, Role, RolePermission

# (code, display name, description)
PERMISSIONS: list[tuple[str, str, str]] = [
    ('SALE_CREATE', 'Create Sale', 'Complete normal POS sales'),
    ('RETURN_CREATE', 'Create Return', 'Process returns/exchanges'),
    ('REPAIR_CREATE', 'Create Repair', 'Create repair jobs'),
    ('REPAIR_UPDATE', 'Update Repair', 'Change repair status/final amounts'),
    ('REPAIR_PAYMENT', 'Repair Payment', 'Record repair payments'),
    ('WARRANTY_CREATE', 'Create Warranty Claim', 'Create warranty claims'),
    ('WARRANTY_DECIDE', 'Decide Warranty Claim', 'Admin warranty decision'),
    ('DAY_MANAGE', 'Manage Business Day', 'Start/continue/shift-end/day-end'),
    ('APPROVAL_REQUEST', 'Request Approval', 'Submit approval requests'),
    ('APPROVAL_REVIEW', 'Review Approval', 'Approve/reject requests'),
    ('CREDIT_SETTLE', 'Credit Settlement', 'Record customer credit settlements'),
    ('REPORT_VIEW', 'View Reports', 'View sales/profit/report data'),
    ('STOCK_VIEW', 'View Stock', 'View stock information'),
    ('STOCK_ADJUST', 'Adjust Stock', 'Admin stock adjustment'),
    ('PURCHASE_ENTRY', 'Purchase Entry', 'Enter purchase quantity'),
    ('ITEM_VIEW', 'View Items', 'Read the item master and stock lists'),
    ('ITEM_ADD', 'Add Item', 'Create item master records'),
    ('ITEM_EDIT', 'Item Master Edit', 'Create and edit item master records and barcodes'),
    ('ITEM_DELETE', 'Delete Item', 'Deactivate an item master record'),
    ('ITEM_CATEGORY_MANAGE', 'Manage Categories & Brands', 'Create, edit and delete item categories, types, brands and phone models'),
    ('ITEM_WARRANTY_MANAGE', 'Manage Item Warranty', 'Set or edit default warranty rules on items'),
    ('PURCHASE_COST', 'Purchase Cost', 'Enter/edit buy cost'),
    ('PURCHASE_SUPPLIER_VIEW', 'View & Assign Suppliers', 'View supplier list, purchase supplier info, and assign suppliers on purchases'),
    ('TARGET_MANAGE', 'Manage Targets', 'Create/update daily, weekly, monthly and yearly targets'),
    ('ADMIN_PANEL', 'Admin Panel', 'Manage users, roles and settings'),
    ('EXPENSE_ENTRY', 'Expense Entry', 'Enter shop expenses'),
    ('OTHER_INCOME_ENTRY', 'Other Income Entry', 'Enter other income'),
    ('BACKUP_MANAGE', 'Backup/Restore', 'Create and manage backups'),
    ('DOCUMENT_REPRINT', 'Document Reprint', 'Search and reprint documents'),
    ('CASH_HANDS_VIEW', 'Cash In Hands', 'View cash-in-hands projection'),
    ('RELOAD_SIM_VIEW', 'Reload & SIM View', 'View the Reload & SIM tab and add entries'),
    ('RELOAD_SIM_EDIT', 'Reload & SIM Edit', 'Edit Reload & SIM entries and view profit'),
    ('RELOAD_SIM_BRAND_MANAGE', 'Manage Reload & SIM Brands', 'Create, edit and delete Reload & SIM brands'),
]

# The standard POS permissions a cashier receives.  Buy cost, item master
# editing, stock adjustment, approvals, admin controls, returns/exchanges
# (RETURN_CREATE) and backups stay with Admin unless explicitly granted.
CASHIER_PERMISSION_CODES: frozenset[str] = frozenset({
    'SALE_CREATE',
    'REPAIR_CREATE',
    'REPAIR_UPDATE',
    'REPAIR_PAYMENT',
    'WARRANTY_CREATE',
    'DAY_MANAGE',
    'REPORT_VIEW',
    'STOCK_VIEW',
    'PURCHASE_ENTRY',
    'APPROVAL_REQUEST',
    'EXPENSE_ENTRY',
    'OTHER_INCOME_ENTRY',
    'DOCUMENT_REPRINT',
    'RELOAD_SIM_VIEW',
})


def _role(db: Session, code: str) -> Role | None:
    return db.scalar(select(Role).where(func.upper(Role.code) == code))


def ensure_permissions(db: Session) -> dict[str, Permission]:
    """Create any missing permission rows and return the full code map."""
    existing = {p.code: p for p in db.scalars(select(Permission))}
    for code, name, description in PERMISSIONS:
        permission = existing.get(code)
        if permission is None:
            permission = Permission(code=code, name=name, description=description)
            db.add(permission)
            existing[code] = permission
    db.flush()
    return existing


def ensure_admin_permissions(db: Session) -> dict[str, Permission]:
    """Ensure all canonical permissions exist and are granted to ADMIN.

    Unlike ``seed_default_roles``, this never modifies CASHIER role grants or
    per-user overrides, so it is safe to call from read endpoints on upgraded DBs.
    """
    permission_map = ensure_permissions(db)
    admin = _role(db, 'ADMIN')
    if admin is not None:
        existing_grants = {
            rp.permission_id
            for rp in db.scalars(select(RolePermission).where(RolePermission.role_id == admin.id))
        }
        for permission in permission_map.values():
            if permission.id not in existing_grants:
                db.add(RolePermission(role_id=admin.id, permission_id=permission.id))
        db.flush()
    return permission_map


def ensure_role(db: Session, code: str, name: str) -> Role:
    role = _role(db, code)
    if role is None:
        role = Role(code=code, name=name, is_system=True)
        db.add(role)
        db.flush()
    return role


def seed_default_roles(db: Session) -> tuple[Role, Role]:
    """Ensure ADMIN/CASHIER roles, permissions and grants exist.

    Safe to call repeatedly (setup retries, scripted bootstrap, tests).
    Returns ``(admin_role, cashier_role)``.
    """
    permission_map = ensure_permissions(db)
    admin = ensure_role(db, 'ADMIN', 'Administrator')
    cashier = ensure_role(db, 'CASHIER', 'Cashier')

    # Include any custom permissions already present in the database so ADMIN
    # keeps unrestricted access after an upgrade.
    all_permissions = {p.code: p for p in db.scalars(select(Permission))}
    existing_grants = {(rp.role_id, rp.permission_id) for rp in db.scalars(select(RolePermission))}

    for permission in all_permissions.values():
        if (admin.id, permission.id) not in existing_grants:
            db.add(RolePermission(role_id=admin.id, permission_id=permission.id))

    # Match the historical bootstrap: credit settlement is Admin-only.
    credit_settle = permission_map.get('CREDIT_SETTLE')
    if credit_settle is not None:
        db.execute(
            delete(RolePermission).where(
                RolePermission.role_id == cashier.id,
                RolePermission.permission_id == credit_settle.id,
            )
        )

    for code in sorted(CASHIER_PERMISSION_CODES):
        permission = permission_map.get(code)
        if permission is not None and (cashier.id, permission.id) not in existing_grants:
            db.add(RolePermission(role_id=cashier.id, permission_id=permission.id))

    db.flush()
    return admin, cashier
