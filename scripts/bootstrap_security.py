"""Create Lovely Tech system roles and the first admin/cashier users.

Usage (from backend):
  ADMIN_USERNAME=admin ADMIN_PASSWORD='...' [ADMIN_BRANCH_ID='uuid' | BRANCH_CODE=MAIN BRANCH_NAME='Lovely Tech'] \
  python ../scripts/bootstrap_security.py

Cashier is optional. No default passwords are embedded in source.
"""
from __future__ import annotations
import os, sys, uuid
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'backend'))
from sqlalchemy import select
from app.core.config import settings
from app.db.session import get_session_factory
from app.models.master import Branch, User, ExpenseCategory
from app.security.passwords import hash_password
from app.services.role_seed import seed_default_roles
from _db_safety import assert_safe_target, print_target

def env(name, required=True):
    v=os.getenv(name)
    if required and not v: raise SystemExit(f'Missing {name}')
    return v

def main() -> int:
    database_url = str(settings.database_url)
    print_target('bootstrap_security.py', database_url)
    assert_safe_target(database_url, script_name='bootstrap_security.py')
    factory = get_session_factory(); db = factory()
    try:
        raw_branch=os.getenv('ADMIN_BRANCH_ID')
        if raw_branch:
            branch=db.get(Branch, uuid.UUID(raw_branch))
            if not branch: raise SystemExit('Branch not found')
        else:
            # First-time install: create the shop branch (BRANCH_CODE/BRANCH_NAME optional).
            code=os.getenv('BRANCH_CODE','MAIN')
            branch=db.scalar(select(Branch).where(Branch.code==code))
            if branch is None:
                branch=Branch(code=code,name=os.getenv('BRANCH_NAME','Lovely Tech'),is_active=True)
                db.add(branch); db.flush()
        branch_id=branch.id
        print(f'Branch: {branch.code} ({branch_id})')
        have={c.name for c in db.scalars(select(ExpenseCategory))}
        for n in ['Electricity','Rent','Internet','Transport','Repair Tools','Packing','Tea/Food','Other','Salaries']:
            if n not in have: db.add(ExpenseCategory(name=n,is_system=True,is_active=True))
        admin, cashier = seed_default_roles(db)
        def ensure_user(prefix, role, required):
            if not required: return
            username=env(prefix+'_USERNAME'); password=env(prefix+'_PASSWORD'); display=env(prefix+'_DISPLAY_NAME',False) or username
            user=db.scalar(select(User).where(User.username==username))
            if user is None:
                db.add(User(username=username,password_hash=hash_password(password),display_name=display,role_id=role.id,branch_id=branch_id,must_change_password=False,is_active=True))
        ensure_user('ADMIN',admin,True)
        ensure_user('CASHIER',cashier,bool(os.getenv('CASHIER_USERNAME')))
        db.commit(); print('Security bootstrap complete.')
    finally:
        db.close()
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
