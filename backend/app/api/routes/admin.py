from datetime import datetime, timezone
import uuid
from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from sqlalchemy import select, delete, func, text, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from app.api.deps import db_session, require_any_permission, require_permission, effective_permission_codes
from app.models.auth import UserSession
from app.models.master import User, Role, Permission, RolePermission, Target
from app.security.session import invalidate_role_sessions, invalidate_user_sessions
from app.models.sales import Expense, OtherIncome
from app.models.master import ExpenseCategory
from app.models.security import AuditLog, IdempotencyKey, LoginEvent
from app.models.shop_identity import ShopIdentity
from app.schemas.api import ExpenseIn, OtherIncomeIn, TargetIn, TargetUpdateIn, RolePermissionUpdateIn, UserRoleUpdateIn, UserPermissionsUpdateIn, CashierResetIn, UserDiscountLimitIn, ReauthIn
from app.schemas.user_management import (
    UserCreateIn,
    UserManagedListOut,
    UserListItemOut,
    UserPasswordResetIn,
    UserUpdateIn,
)
from app.security.passwords import hash_password
from app.security.reauth import require_admin_reauth
from app.services.ledger import (
    build_expense_movements,
    build_other_income_movements,
    post_ledger_entries,
)
router=APIRouter(prefix='/admin', tags=['admin'])

def admin_user(user: User = Depends(require_permission('ADMIN_PANEL'))): return user

def _expense_request_hash(payload: ExpenseIn) -> str:
    import hashlib, json
    raw = json.dumps({
        "category_id": str(payload.category_id),
        "expense_date": str(payload.expense_date),
        "amount": str(payload.amount),
        "payment_method": payload.payment_method,
        "description": payload.description,
        "deduct_from_drawer": bool(payload.deduct_from_drawer),
    }, sort_keys=True, separators=(",", ":")).encode()
    return hashlib.sha256(raw).hexdigest()

def _other_income_request_hash(payload: OtherIncomeIn) -> str:
    import hashlib, json
    raw = json.dumps({
        "income_date": str(payload.income_date),
        "amount": str(payload.amount),
        "payment_method": payload.payment_method,
        "description": payload.description,
        "deduct_from_drawer": bool(payload.deduct_from_drawer),
    }, sort_keys=True, separators=(",", ":")).encode()
    return hashlib.sha256(raw).hexdigest()

def _expense_response(row: Expense) -> dict:
    return {"expense_id": str(row.id), "status": row.status, "version": row.version}

def _other_income_response(row: OtherIncome) -> dict:
    return {"other_income_id": str(row.id), "status": row.status, "version": row.version}

def _reserve_expense_idempotency(db: Session, *, key: str | None, user_id: uuid.UUID, request_hash: str, response: dict):
    if not key:
        return
    row = IdempotencyKey(key=key, user_id=user_id, request_hash=request_hash, created_at=datetime.now(timezone.utc), response_json=response, completed_at=datetime.now(timezone.utc))
    try:
        with db.begin_nested():
            db.add(row)
            db.flush()
    except IntegrityError:
        existing = db.scalar(select(IdempotencyKey).where(IdempotencyKey.key == key).with_for_update())
        if existing is None or existing.request_hash != request_hash:
            raise HTTPException(409, "Idempotency key was already used for a different request")
        raise HTTPException(409, "Idempotency request has already completed")

def _get_expense_idempotent_replay(db: Session, *, key: str | None, request_hash: str) -> dict | None:
    if not key:
        return None
    existing = db.scalar(select(IdempotencyKey).where(IdempotencyKey.key == key).with_for_update())
    if existing is None:
        return None
    if existing.request_hash != request_hash:
        raise HTTPException(409, "Idempotency key was already used for a different request")
    if not existing.completed_at or not existing.response_json:
        raise HTTPException(409, "The same request is currently being completed; retry after transaction finishes")
    return existing.response_json

@router.get('/users')
def users(user: User=Depends(admin_user), db: Session=Depends(db_session)):
    rows=db.scalars(select(User).where(User.branch_id==user.branch_id).order_by(User.username)).all()
    return [{'user_id':str(x.id),'username':x.username,'display_name':x.display_name,'role':x.role.code,'is_active':x.is_active,'version':x.version,'must_change_password':x.must_change_password,'discount_limit_percent':x.discount_limit_percent,'version':x.version} for x in rows]


@router.put('/users/{user_id}/discount-limit')
def update_discount_limit(user_id:str, payload:UserDiscountLimitIn, user:User=Depends(admin_user), db:Session=Depends(db_session)):
    target=db.scalar(select(User).where(User.id==user_id,User.branch_id==user.branch_id).with_for_update())
    if not target: raise HTTPException(404,'User not found')
    if payload.version is None: raise HTTPException(409,'User version is required; reload the record')
    if target.version != payload.version: raise HTTPException(409,'User changed; reload before editing')
    old=target.discount_limit_percent; target.discount_limit_percent=payload.discount_limit_percent; target.version += 1
    db.add(AuditLog(branch_id=user.branch_id,actor_user_id=user.id,action_type='USER_DISCOUNT_LIMIT_CHANGED',entity_type='USER',entity_id=target.id,timestamp=datetime.now(timezone.utc),before_json={'discount_limit_percent':str(old)},after_json={'discount_limit_percent':str(target.discount_limit_percent)},source_transaction_id=target.id))
    db.commit(); return {'user_id':str(target.id),'discount_limit_percent':target.discount_limit_percent}

@router.get('/roles')
def roles(user: User=Depends(admin_user), db: Session=Depends(db_session)):
    rows=db.scalars(select(Role).order_by(Role.code)).all()
    out=[]
    for r in rows:
        codes=db.scalars(select(Permission.code).join(RolePermission,RolePermission.permission_id==Permission.id).where(RolePermission.role_id==r.id).order_by(Permission.code)).all()
        out.append({'role_id':str(r.id),'code':r.code,'name':r.name,'permissions':codes})
    return out

@router.put('/roles/{role_id}/permissions')
def update_role_permissions(role_id:str,payload:RolePermissionUpdateIn,user:User=Depends(admin_user),db:Session=Depends(db_session),admin_password: str | None = None):
    require_admin_reauth(user=user,password=admin_password,db=db,action='permission changes')
    role=db.get(Role,role_id)
    if not role: raise HTTPException(404,'Role not found')
    if role.code.upper()=='ADMIN': raise HTTPException(400,'System Admin role permissions cannot be reduced')
    before_codes = sorted(db.scalars(
        select(Permission.code)
        .join(RolePermission, RolePermission.permission_id == Permission.id)
        .where(RolePermission.role_id == role.id)
    ).all())
    perms={p.code:p for p in db.scalars(select(Permission)).all()}
    unknown=[c for c in payload.permission_codes if c not in perms]
    if unknown: raise HTTPException(400,f'Unknown permissions: {", ".join(unknown)}')
    after_codes = sorted(set(payload.permission_codes))
    db.execute(delete(RolePermission).where(RolePermission.role_id==role.id))
    for code in after_codes:
        db.add(RolePermission(role_id=role.id,permission_id=perms[code].id))
    now = datetime.now(timezone.utc)
    revoked_count = invalidate_role_sessions(db, role.id, now=now)
    db.add(AuditLog(
        branch_id=user.branch_id, actor_user_id=user.id, action_type='ROLE_PERMISSIONS_EDITED',
        entity_type='ROLE', entity_id=role.id, timestamp=now, reason='sessions invalidated',
        before_json={'permissions': before_codes},
        after_json={'permissions': after_codes, 'sessions_invalidated': True},
        context_json={
            'role_id': str(role.id),
            'sessions_invalidated': True,
            'sessions_revoked': revoked_count,
            'note': 'sessions invalidated',
        },
        source_transaction_id=role.id,
    ))
    db.commit(); return {'role_id':str(role.id),'permissions':after_codes,'sessions_invalidated': True}

@router.put('/users/{user_id}/role')
def update_user_role(user_id:str,payload:UserRoleUpdateIn,admin_password:str|None=None,user:User=Depends(admin_user),db:Session=Depends(db_session)):
    require_admin_reauth(user=user, password=admin_password, db=db, action='role changes')
    target=db.scalar(select(User).where(User.id==user_id,User.branch_id==user.branch_id).with_for_update())
    role=db.scalar(select(Role).where(Role.code==payload.role_code.upper()))
    if not target or not role: raise HTTPException(404,'User or role not found')
    if payload.version is None: raise HTTPException(409,'User version is required; reload the record')
    if target.version != payload.version: raise HTTPException(409,'User changed; reload before editing')
    if target.id==user.id: raise HTTPException(400,'Admin cannot change own role')
    before=target.role.code
    before_codes = sorted(effective_permission_codes(target, db))
    target.role_id=role.id; target.version += 1
    after_codes = sorted(effective_permission_codes(target, db))
    now = datetime.now(timezone.utc)
    revoked_count = invalidate_user_sessions(db, target.id, now=now)
    db.add(AuditLog(
        branch_id=user.branch_id, actor_user_id=user.id, action_type='USER_ROLE_CHANGED',
        entity_type='USER', entity_id=target.id, timestamp=now, reason='sessions invalidated',
        before_json={'role':before,'permissions':before_codes},
        after_json={'role':role.code,'permissions':after_codes,'sessions_invalidated':True},
        context_json={'sessions_invalidated':True,'sessions_revoked':revoked_count,'note':'sessions invalidated'},
        source_transaction_id=target.id,
    ))
    db.commit(); return {'user_id':str(target.id),'role':role.code}

@router.put('/users/{user_id}/permissions', response_model=UserListItemOut)
def update_user_permissions(
    user_id: str,
    payload: UserPermissionsUpdateIn,
    admin_password: str | None = None,
    user: User = Depends(admin_user),
    db: Session = Depends(db_session),
):
    """Chunk 42 — per-user permission overrides.

    ``override_permissions: null`` resets the user to their role defaults;
    a list (including ``[]``) becomes the complete effective permission set.
    """
    require_admin_reauth(user=user, password=admin_password, db=db, action='user permission changes')
    target = db.scalar(
        select(User).where(User.id == user_id, User.branch_id == user.branch_id).with_for_update()
    )
    if target is None:
        raise HTTPException(404, 'User not found')
    if payload.version is not None and target.version != payload.version:
        raise HTTPException(409, 'This user was modified elsewhere, refresh and try again')
    if target.id == user.id and payload.override_permissions is not None:
        raise HTTPException(400, 'Admin cannot restrict their own permissions')

    codes = payload.override_permissions
    if codes is not None:
        valid = {p.code for p in db.scalars(select(Permission)).all()}
        unknown = [code for code in codes if code not in valid]
        if unknown:
            raise HTTPException(400, f'Unknown permissions: {", ".join(unknown)}')
        codes = sorted(set(codes))

    before_effective = sorted(effective_permission_codes(target, db))
    before = {
        'override_permissions': target.override_permissions if isinstance(target.override_permissions, list) else None,
        'effective_permissions': before_effective,
    }
    target.override_permissions = codes
    target.version += 1
    after_effective = sorted(effective_permission_codes(target, db))
    now = datetime.now(timezone.utc)
    revoked_count = invalidate_user_sessions(db, target.id, now=now)
    db.add(AuditLog(
        branch_id=user.branch_id, actor_user_id=user.id, action_type='USER_PERMISSIONS_EDITED',
        entity_type='USER', entity_id=target.id, timestamp=now, reason='sessions invalidated',
        before_json=before,
        after_json={
            'override_permissions': codes,
            'effective_permissions': after_effective,
            'sessions_invalidated': True,
        },
        context_json={
            'user_id': str(target.id),
            'sessions_invalidated': True,
            'sessions_revoked': revoked_count,
            'note': 'sessions invalidated',
        },
        source_transaction_id=target.id,
    ))
    db.commit()
    return _user_out(target, db)


@router.get('/permissions')
def permissions(user: User=Depends(admin_user), db: Session=Depends(db_session)):
    from app.services.role_seed import ensure_admin_permissions
    ensure_admin_permissions(db)
    db.commit()
    rows=db.scalars(select(Permission).order_by(Permission.code)).all()
    return [{'code':p.code,'name':p.name,'description':p.description} for p in rows]

@router.post('/expenses')
def expense(payload:ExpenseIn,user:User=Depends(require_permission('EXPENSE_ENTRY')),db:Session=Depends(db_session)):
    request_hash=_expense_request_hash(payload)
    replay=_get_expense_idempotent_replay(db, key=payload.idempotency_key, request_hash=request_hash)
    if replay is not None:
        return replay
    status='APPROVED' if user.role.code.upper()=='ADMIN' else 'PENDING_APPROVAL'
    row=Expense(branch_id=user.branch_id,category_id=payload.category_id,expense_date=payload.expense_date,amount=payload.amount,payment_method=payload.payment_method,description=payload.description,status=status,entered_by=user.id,approved_by=user.id if status=='APPROVED' else None,deduct_from_drawer=bool(payload.deduct_from_drawer))
    db.add(row); db.flush()
    post_ledger_entries(db, build_expense_movements(row))
    response=_expense_response(row)
    _reserve_expense_idempotency(db, key=payload.idempotency_key, user_id=user.id, request_hash=request_hash, response=response)
    db.commit()
    return response

@router.post('/other-income')
def other_income(payload:OtherIncomeIn,user:User=Depends(require_permission('OTHER_INCOME_ENTRY')),db:Session=Depends(db_session)):
    request_hash=_other_income_request_hash(payload)
    replay=_get_expense_idempotent_replay(db, key=payload.idempotency_key, request_hash=request_hash)
    if replay is not None:
        return replay
    status='APPROVED' if user.role.code.upper()=='ADMIN' else 'PENDING_APPROVAL'
    row=OtherIncome(branch_id=user.branch_id,income_date=payload.income_date,amount=payload.amount,payment_method=payload.payment_method,description=payload.description,status=status,entered_by=user.id,approved_by=user.id if status=='APPROVED' else None,deduct_from_drawer=bool(payload.deduct_from_drawer))
    db.add(row); db.flush()
    post_ledger_entries(db, build_other_income_movements(row))
    response=_other_income_response(row)
    _reserve_expense_idempotency(db, key=payload.idempotency_key, user_id=user.id, request_hash=request_hash, response=response)
    db.commit()
    return response

@router.get('/expense-categories')
def expense_categories(user:User=Depends(require_permission('EXPENSE_ENTRY')),db:Session=Depends(db_session)):
    rows=db.scalars(select(ExpenseCategory).where(ExpenseCategory.is_active.is_(True)).order_by(ExpenseCategory.name)).all()
    return [{'id':str(x.id),'name':x.name} for x in rows]

@router.get('/approvals')
def approvals(user:User=Depends(admin_user),db:Session=Depends(db_session)):
    from app.models.security import ApprovalRequest
    rows=db.scalars(select(ApprovalRequest).where(ApprovalRequest.branch_id==user.branch_id).order_by(ApprovalRequest.requested_at.desc()).limit(200)).all()
    return [{'approval_id':str(x.id),'action_type':x.action_type,'status':x.status,'requester_user_id':str(x.requester_user_id),'reviewer_user_id':str(x.reviewer_user_id) if x.reviewer_user_id else None,'requested_at':x.requested_at,'reviewed_at':x.reviewed_at,'payload':x.payload_json,'reject_reason':x.reject_reason,'approval_action_id':x.approval_action_id,'version':x.version} for x in rows]

@router.get('/pending-expenses')
def pending_expenses(user:User=Depends(admin_user),db:Session=Depends(db_session)):
    rows=db.scalars(select(Expense).where(Expense.branch_id==user.branch_id,Expense.status=='PENDING_APPROVAL').order_by(Expense.expense_date.desc(),Expense.created_at.desc()).limit(200)).all()
    return [{'expense_id':str(x.id),'category_id':str(x.category_id),'expense_date':x.expense_date,'amount':x.amount,'payment_method':x.payment_method,'description':x.description,'entered_by':str(x.entered_by),'status':x.status,'version':x.version} for x in rows]

@router.post('/expenses/{expense_id}/decision')
def expense_decision(expense_id:str,approve:bool,reason:str|None=None,version:int|None=None,user:User=Depends(admin_user),db:Session=Depends(db_session)):
    row=db.scalar(select(Expense).where(Expense.id==expense_id,Expense.branch_id==user.branch_id).with_for_update())
    if not row: raise HTTPException(404,'Expense not found')
    if row.status!='PENDING_APPROVAL': raise HTTPException(400,'Expense is not pending approval')
    if row.entered_by==user.id: raise HTTPException(400,'Requester cannot approve own expense')
    if version is None: raise HTTPException(409,'Expense version is required; reload the record')
    if row.version != version: raise HTTPException(409,'Expense changed; reload before editing')
    row.status='APPROVED' if approve else 'REJECTED'
    row.approved_by=user.id if approve else None
    row.version += 1
    db.add(AuditLog(branch_id=user.branch_id,actor_user_id=user.id,action_type='EXPENSE_APPROVAL_REVIEWED',entity_type='EXPENSE',entity_id=row.id,timestamp=datetime.now(timezone.utc),reason=reason,after_json={'status':row.status,'version':row.version},source_transaction_id=row.id))
    if approve:
        post_ledger_entries(db, build_expense_movements(row))
    db.commit()
    return {'expense_id':str(row.id),'status':row.status,'version':row.version}

@router.get('/audit')
def audit(user:User=Depends(admin_user),db:Session=Depends(db_session)):
    rows=db.scalars(select(AuditLog).where(AuditLog.branch_id==user.branch_id).order_by(AuditLog.timestamp.desc()).limit(300)).all()
    return [{'audit_id':str(x.id),'timestamp':x.timestamp,'actor_user_id':str(x.actor_user_id) if x.actor_user_id else None,'action_type':x.action_type,'entity_type':x.entity_type,'entity_id':str(x.entity_id) if x.entity_id else None,'reason':x.reason,'before':x.before_json,'after':x.after_json,'source_transaction_id':str(x.source_transaction_id) if x.source_transaction_id else None} for x in rows]

@router.get('/pending-other-income')
def pending_other_income(user:User=Depends(admin_user),db:Session=Depends(db_session)):
    rows=db.scalars(select(OtherIncome).where(OtherIncome.branch_id==user.branch_id,OtherIncome.status=='PENDING_APPROVAL').order_by(OtherIncome.income_date.desc())).all()
    return [{'other_income_id':str(x.id),'income_date':x.income_date,'amount':x.amount,'payment_method':x.payment_method,'description':x.description,'entered_by':str(x.entered_by),'status':x.status,'version':x.version} for x in rows]

@router.post('/other-income/{other_income_id}/decision')
def other_income_decision(other_income_id:str,approve:bool,reason:str|None=None,version:int|None=None,user:User=Depends(admin_user),db:Session=Depends(db_session)):
    row=db.scalar(select(OtherIncome).where(OtherIncome.id==other_income_id,OtherIncome.branch_id==user.branch_id).with_for_update())
    if not row: raise HTTPException(404,'Other income not found')
    if row.status!='PENDING_APPROVAL': raise HTTPException(400,'Other income is not pending approval')
    if row.entered_by==user.id: raise HTTPException(400,'Requester cannot approve own other income')
    if version is None: raise HTTPException(409,'Other income version is required; reload the record')
    if row.version != version: raise HTTPException(409,'Other income changed; reload before editing')
    row.status='APPROVED' if approve else 'REJECTED'
    row.approved_by=user.id if approve else None
    row.version += 1
    db.add(AuditLog(branch_id=user.branch_id,actor_user_id=user.id,action_type='OTHER_INCOME_APPROVAL_REVIEWED',entity_type='OTHER_INCOME',entity_id=row.id,timestamp=datetime.now(timezone.utc),reason=reason,after_json={'status':row.status,'version':row.version},source_transaction_id=row.id))
    if approve:
        post_ledger_entries(db, build_other_income_movements(row))
    db.commit()
    return {'other_income_id':str(row.id),'status':row.status,'version':row.version}

@router.post('/targets')
def target(payload:TargetIn,user:User=Depends(require_permission('TARGET_MANAGE')),db:Session=Depends(db_session)):
    if payload.period_end < payload.period_start: raise HTTPException(400,'Period end cannot be before start')
    if payload.user_id is not None:
        target_user = db.scalar(select(User).where(User.id == payload.user_id, User.branch_id == user.branch_id))
        if not target_user: raise HTTPException(404, 'Target user not found in this branch')
    row=Target(branch_id=user.branch_id,**payload.model_dump()); db.add(row); db.flush()
    db.add(AuditLog(branch_id=user.branch_id,actor_user_id=user.id,action_type='TARGET_CREATED',entity_type='TARGET',entity_id=row.id,timestamp=datetime.now(timezone.utc),after_json={'user_id':str(row.user_id) if row.user_id else None,'target_type':row.target_type,'target_value':str(row.target_value),'period_type':row.period_type,'period_start':str(row.period_start),'period_end':str(row.period_end)}))
    db.commit(); return {'target_id':str(row.id)}

@router.get('/targets')
def targets(user_id: uuid.UUID | None = None, user:User=Depends(require_permission('TARGET_MANAGE')),db:Session=Depends(db_session)):
    stmt = select(Target).where(Target.branch_id == user.branch_id)
    if user_id is not None:
        stmt = stmt.where(Target.user_id == user_id)
    rows = db.scalars(stmt.order_by(Target.period_start.desc())).all()
    uid_set = {x.user_id for x in rows if x.user_id is not None}
    name_map = {}
    if uid_set:
        for u in db.scalars(select(User).where(User.id.in_(uid_set))).all():
            name_map[u.id] = u.display_name or u.username
    return [{
        'target_id': str(x.id),
        'user_id': str(x.user_id) if x.user_id else None,
        'user_name': name_map.get(x.user_id) if x.user_id else None,
        'target_type': x.target_type,
        'target_value': x.target_value,
        'period_type': x.period_type,
        'period_start': x.period_start,
        'period_end': x.period_end,
        'version': x.version,
    } for x in rows]

@router.put('/targets/{target_id}')
def update_target(target_id: uuid.UUID, payload: TargetUpdateIn, user: User = Depends(require_permission('TARGET_MANAGE')), db: Session = Depends(db_session)):
    if payload.period_end < payload.period_start:
        raise HTTPException(400, 'Period end cannot be before start')
    row = db.scalar(select(Target).where(Target.id == target_id, Target.branch_id == user.branch_id).with_for_update())
    if not row:
        raise HTTPException(404, 'Target not found')
    if payload.version is not None and row.version != payload.version:
        raise HTTPException(409, 'Target changed; reload before editing')
    if payload.user_id is not None:
        target_user = db.scalar(select(User).where(User.id == payload.user_id, User.branch_id == user.branch_id))
        if not target_user:
            raise HTTPException(404, 'Target user not found in this branch')
    before = {
        'user_id': str(row.user_id) if row.user_id else None,
        'target_type': row.target_type,
        'target_value': str(row.target_value),
        'period_type': row.period_type,
        'period_start': str(row.period_start),
        'period_end': str(row.period_end),
    }
    row.user_id = payload.user_id
    row.target_type = payload.target_type
    row.target_value = payload.target_value
    row.period_type = payload.period_type
    row.period_start = payload.period_start
    row.period_end = payload.period_end
    row.version += 1
    db.add(AuditLog(
        branch_id=user.branch_id, actor_user_id=user.id, action_type='TARGET_UPDATED',
        entity_type='TARGET', entity_id=row.id, timestamp=datetime.now(timezone.utc),
        before_json=before,
        after_json={
            'user_id': str(row.user_id) if row.user_id else None,
            'target_type': row.target_type,
            'target_value': str(row.target_value),
            'period_type': row.period_type,
            'period_start': str(row.period_start),
            'period_end': str(row.period_end),
        },
    ))
    db.commit()
    return {'target_id': str(row.id), 'version': row.version}

@router.delete('/targets/{target_id}')
def delete_target(target_id: uuid.UUID, user: User = Depends(require_permission('TARGET_MANAGE')), db: Session = Depends(db_session)):
    from app.models.master import TargetProgressSnapshot
    row = db.scalar(select(Target).where(Target.id == target_id, Target.branch_id == user.branch_id).with_for_update())
    if not row:
        raise HTTPException(404, 'Target not found')
    snap_exists = db.scalar(select(TargetProgressSnapshot.id).where(TargetProgressSnapshot.target_id == row.id).limit(1))
    if snap_exists is not None:
        raise HTTPException(409, 'Cannot delete target with saved progress history snapshots')
    db.add(AuditLog(
        branch_id=user.branch_id, actor_user_id=user.id, action_type='TARGET_DELETED',
        entity_type='TARGET', entity_id=row.id, timestamp=datetime.now(timezone.utc),
        before_json={'target_type': row.target_type, 'target_value': str(row.target_value), 'period_type': row.period_type, 'period_start': str(row.period_start), 'period_end': str(row.period_end)},
    ))
    db.delete(row)
    db.commit()
    return {'deleted': True, 'target_id': str(target_id)}


@router.post('/users/reset-password')
def reset_user_password(payload: CashierResetIn, user: User=Depends(admin_user), db: Session=Depends(db_session)):
    target=db.scalar(select(User).where(User.id==payload.user_id, User.branch_id==user.branch_id).with_for_update())
    if not target: raise HTTPException(404, 'User not found')
    from app.services.recovery import RecoveryService, RecoveryError
    try:
        RecoveryService(db).reset_cashier_by_admin(target_user=target, admin_user=user, admin_password=payload.admin_password, new_password=payload.new_password)
    except RecoveryError as exc:
        raise HTTPException(400, str(exc))
    db.commit()
    return {'user_id':str(target.id),'must_change_password':True}

@router.post('/expense-categories')
def create_expense_category(payload:dict,user:User=Depends(admin_user),db:Session=Depends(db_session)):
    name=str(payload.get('name','')).strip()
    if not name: raise HTTPException(400,'Category name is required')
    if len(name)>120: raise HTTPException(400,'Category name is too long (max 120 characters)')
    existing=db.scalar(select(ExpenseCategory).where(func.lower(ExpenseCategory.name)==name.lower()))
    if existing is not None: raise HTTPException(409,'An expense category with this name already exists')
    row=ExpenseCategory(name=name,is_system=False,is_active=True); db.add(row); db.flush()
    db.add(AuditLog(branch_id=user.branch_id,actor_user_id=user.id,action_type='EXPENSE_CATEGORY_CREATED',entity_type='EXPENSE_CATEGORY',entity_id=row.id,timestamp=datetime.now(timezone.utc),after_json={'name':row.name,'is_system':row.is_system,'is_active':row.is_active}))
    db.commit(); return {'id':str(row.id),'name':row.name}

@router.post('/suppliers')
def create_supplier(payload:dict,user:User=Depends(admin_user),db:Session=Depends(db_session)):
    from app.models.master import Supplier
    name=str(payload.get('name','')).strip()
    contact=str(payload.get('contact_no') or '').strip() or None
    address=str(payload.get('address') or '').strip() or None
    if not name: raise HTTPException(400,'Supplier name is required')
    if len(name)>180: raise HTTPException(400,'Supplier name is too long (max 180 characters)')
    if contact and len(contact)>50: raise HTTPException(400,'Supplier phone is too long (max 50 characters)')
    if address and len(address)>500: raise HTTPException(400,'Supplier address is too long (max 500 characters)')
    row=Supplier(name=name,contact_no=contact,address=address,is_active=True); db.add(row); db.flush()
    db.add(AuditLog(branch_id=user.branch_id,actor_user_id=user.id,action_type='SUPPLIER_CREATED',entity_type='SUPPLIER',entity_id=row.id,timestamp=datetime.now(timezone.utc),after_json={'name':row.name,'contact_no':row.contact_no,'address':row.address}))
    db.commit(); return {'supplier_id':str(row.id),'name':row.name,'contact_no':row.contact_no,'address':row.address}

@router.get('/suppliers')
def suppliers(user:User=Depends(require_any_permission('ADMIN_PANEL', 'PURCHASE_SUPPLIER_VIEW')),db:Session=Depends(db_session)):
    from app.models.master import Supplier
    rows=db.scalars(select(Supplier).where(Supplier.is_active.is_(True)).order_by(Supplier.name)).all()
    return [{'supplier_id':str(x.id),'name':x.name,'contact_no':x.contact_no,'address':x.address} for x in rows]


# ============ CHUNK 10 — USER MANAGEMENT ============

def _user_out(u: User, db: Session) -> UserListItemOut:
    last = db.scalar(
        select(func.max(LoginEvent.occurred_at))
        .where(LoginEvent.user_id == u.id, LoginEvent.event_type == 'LOGIN_SUCCESS')
    )
    return UserListItemOut(
        user_id=u.id,
        username=u.username,
        display_name=u.display_name,
        role=u.role.code,
        role_id=u.role_id,
        branch_id=u.branch_id,
        is_active=u.is_active,
        must_change_password=u.must_change_password,
        discount_limit_percent=u.discount_limit_percent,
        version=u.version,
        created_at=u.created_at,
        last_login_at=last,
        failed_login_count=u.failed_login_count,
        locked_until=u.locked_until,
        override_permissions=u.override_permissions if isinstance(u.override_permissions, list) else None,
    )


def _ensure_not_last_admin(db: Session, target: User, current: User) -> None:
    if target.role.code.upper() != 'ADMIN':
        return
    others = db.scalar(
        select(func.count())
        .select_from(User)
        .join(Role, Role.id == User.role_id)
        .where(
            User.branch_id == current.branch_id,
            User.id != target.id,
            User.is_active.is_(True),
            func.upper(Role.code) == 'ADMIN',
        )
    ) or 0
    if others == 0:
        raise HTTPException(400, 'Cannot deactivate the last active admin')


@router.get('/users/managed', response_model=UserManagedListOut)
def list_users_managed(
    q: str | None = None,
    role: str | None = None,
    is_active: bool | None = None,
    limit: int = 50,
    offset: int = 0,
    user: User = Depends(admin_user),
    db: Session = Depends(db_session),
):
    limit = max(1, min(int(limit), 200))
    offset = max(0, int(offset))

    stmt = select(User).where(User.branch_id == user.branch_id)
    if q and q.strip():
        like = f'%{q.strip()}%'
        stmt = stmt.where((User.username.ilike(like)) | (User.display_name.ilike(like)))
    if role:
        r_upper = role.strip().upper()
        stmt = stmt.where(User.role_id.in_(select(Role.id).where(func.upper(Role.code) == r_upper)))
    if is_active is not None:
        stmt = stmt.where(User.is_active.is_(is_active))

    total = int(db.scalar(select(func.count()).select_from(stmt.subquery())) or 0)
    rows = db.scalars(stmt.order_by(User.username).limit(limit).offset(offset)).all()

    user_ids = [r.id for r in rows]
    last_login_map: dict = {}
    if user_ids:
        last_login_sq = (
            select(LoginEvent.user_id, func.max(LoginEvent.occurred_at).label('last_login'))
            .where(
                LoginEvent.event_type == 'LOGIN_SUCCESS',
                LoginEvent.user_id.in_(user_ids),
            )
            .group_by(LoginEvent.user_id)
            .subquery()
        )
        ll_rows = db.execute(
            select(last_login_sq.c.user_id, last_login_sq.c.last_login)
        ).all()
        last_login_map = {uid_: last for uid_, last in ll_rows}

    items = [
        UserListItemOut(
            user_id=r.id,
            username=r.username,
            display_name=r.display_name,
            role=r.role.code,
            role_id=r.role_id,
            branch_id=r.branch_id,
            is_active=r.is_active,
            must_change_password=r.must_change_password,
            discount_limit_percent=r.discount_limit_percent,
            version=r.version,
            created_at=r.created_at,
            last_login_at=last_login_map.get(r.id),
            failed_login_count=r.failed_login_count,
            locked_until=r.locked_until,
            override_permissions=r.override_permissions if isinstance(r.override_permissions, list) else None,
        )
        for r in rows
    ]
    return UserManagedListOut(items=items, total=total)


@router.post('/users', response_model=UserListItemOut)
def create_user(
    payload: UserCreateIn,
    admin_password: str | None = None,
    user: User = Depends(admin_user),
    db: Session = Depends(db_session),
):
    require_admin_reauth(user=user, password=admin_password, db=db, action='user creation')

    username = payload.username.strip()
    if not username:
        raise HTTPException(400, 'Username is required')

    existing = db.scalar(select(User).where(User.username == username))
    if existing is not None:
        raise HTTPException(400, 'Username already taken')

    role_code = payload.role.upper()
    if role_code not in ('ADMIN', 'CASHIER'):
        raise HTTPException(400, 'Invalid role')

    role_obj = db.scalar(select(Role).where(func.upper(Role.code) == role_code))
    if role_obj is None:
        # Chunk 36 — self-heal an install that completed setup before the
        # CASHIER role was seeded.  The seed is idempotent and only adds the
        # missing baseline rows inside this transaction.
        from app.services.role_seed import seed_default_roles

        seed_default_roles(db)
        role_obj = db.scalar(select(Role).where(func.upper(Role.code) == role_code))
    if role_obj is None:
        raise HTTPException(400, f'Role {role_code} not configured')

    branch_id = payload.branch_id or user.branch_id

    new_user = User(
        username=username,
        password_hash=hash_password(payload.password),
        display_name=payload.display_name.strip(),
        role_id=role_obj.id,
        branch_id=branch_id,
        is_active=True,
        must_change_password=payload.must_change_password,
        discount_limit_percent=payload.discount_limit_percent if role_code == 'CASHIER' else 0,
    )
    db.add(new_user)
    db.flush()

    db.add(AuditLog(
        branch_id=user.branch_id,
        actor_user_id=user.id,
        action_type='USER_CREATED',
        entity_type='USER',
        entity_id=new_user.id,
        timestamp=datetime.now(timezone.utc),
        after_json={
            'username': new_user.username,
            'display_name': new_user.display_name,
            'role': role_code,
        },
        source_transaction_id=new_user.id,
    ))
    db.commit()
    return _user_out(new_user, db)


@router.put('/users/{user_id}', response_model=UserListItemOut)
def update_user(
    user_id: str,
    payload: UserUpdateIn,
    admin_password: str | None = None,
    user: User = Depends(admin_user),
    db: Session = Depends(db_session),
):
    require_admin_reauth(user=user, password=admin_password, db=db, action='user update')

    target = db.scalar(
        select(User).where(User.id == user_id, User.branch_id == user.branch_id).with_for_update()
    )
    if target is None:
        raise HTTPException(404, 'User not found')

    if payload.version is None or target.version != payload.version:
        raise HTTPException(409, 'This user was modified elsewhere, refresh and try again')

    before = {
        'display_name': target.display_name,
        'discount_limit_percent': str(target.discount_limit_percent),
        'is_active': target.is_active,
        'must_change_password': target.must_change_password,
    }

    if payload.display_name is not None:
        target.display_name = payload.display_name.strip()
    if payload.discount_limit_percent is not None:
        target.discount_limit_percent = payload.discount_limit_percent
    if payload.must_change_password is not None:
        target.must_change_password = payload.must_change_password
    if payload.is_active is not None:
        if target.id == user.id and not payload.is_active:
            raise HTTPException(400, 'Cannot deactivate yourself')
        if not payload.is_active:
            _ensure_not_last_admin(db, target, user)
        target.is_active = payload.is_active

    target.version += 1

    db.add(AuditLog(
        branch_id=user.branch_id,
        actor_user_id=user.id,
        action_type='USER_UPDATED',
        entity_type='USER',
        entity_id=target.id,
        timestamp=datetime.now(timezone.utc),
        before_json=before,
        after_json={
            'display_name': target.display_name,
            'discount_limit_percent': str(target.discount_limit_percent),
            'is_active': target.is_active,
            'must_change_password': target.must_change_password,
        },
        source_transaction_id=target.id,
    ))
    db.commit()
    return _user_out(target, db)


@router.delete('/users/{user_id}')
def deactivate_user(
    user_id: str,
    admin_password: str | None = None,
    user: User = Depends(admin_user),
    db: Session = Depends(db_session),
):
    require_admin_reauth(user=user, password=admin_password, db=db, action='user deactivation')

    target = db.scalar(
        select(User).where(User.id == user_id, User.branch_id == user.branch_id).with_for_update()
    )
    if target is None:
        raise HTTPException(404, 'User not found')
    if target.id == user.id:
        raise HTTPException(400, 'Cannot deactivate yourself')
    if not target.is_active:
        return {'success': True, 'is_active': False}

    _ensure_not_last_admin(db, target, user)
    target.is_active = False
    target.version += 1

    db.add(AuditLog(
        branch_id=user.branch_id,
        actor_user_id=user.id,
        action_type='USER_DEACTIVATED',
        entity_type='USER',
        entity_id=target.id,
        timestamp=datetime.now(timezone.utc),
        after_json={'is_active': False},
        source_transaction_id=target.id,
    ))
    db.commit()
    return {'success': True, 'is_active': False}


@router.post('/users/{user_id}/reset-password')
def reset_user_password_by_id(
    user_id: str,
    payload: UserPasswordResetIn,
    admin_password: str | None = None,
    user: User = Depends(admin_user),
    db: Session = Depends(db_session),
):
    require_admin_reauth(user=user, password=admin_password, db=db, action='password reset')

    target = db.scalar(
        select(User).where(User.id == user_id, User.branch_id == user.branch_id).with_for_update()
    )
    if target is None:
        raise HTTPException(404, 'User not found')
    if target.id == user.id:
        raise HTTPException(400, 'Cannot reset your own password via this endpoint. Use Settings → Change Password.')

    target.password_hash = hash_password(payload.new_password)
    target.must_change_password = True
    target.failed_login_count = 0
    target.locked_until = None
    target.version += 1

    # H5: a password reset invalidates every existing session for the target user.
    now = datetime.now(timezone.utc)
    db.execute(update(UserSession).where(UserSession.user_id == target.id, UserSession.revoked_at.is_(None)).values(revoked_at=now))

    db.add(AuditLog(
        branch_id=user.branch_id,
        actor_user_id=user.id,
        action_type='USER_PASSWORD_RESET',
        entity_type='USER',
        entity_id=target.id,
        timestamp=now,
        after_json={'username': target.username},
        source_transaction_id=target.id,
    ))
    db.commit()
    return {'success': True}


# ============ CHUNK 15a — Deep verify (Tier 2 corruption detection) ============

@router.post('/backup/deep-verify')
async def deep_verify_backup(
    file: UploadFile = File(...),
    admin_password: str | None = Form(None),
    user: User = Depends(admin_user),
    db: Session = Depends(db_session),
):
    """Tier 2 — restore backup into throwaway temp DB to verify integrity.

    Admin reauth required. 5-minute cap. Temp DB prefix:
    lovely_tech_verify_<uuid> and dropped in finally (guard-checked).
    """
    require_admin_reauth(user=user, password=admin_password, db=db, action='backup deep verify')

    import os
    import subprocess
    import tempfile
    import uuid

    from sqlalchemy.engine import make_url

    from app.backup.backup_import import detect_format, read_and_hash
    from app.backup.service import BackupError, decrypt_backup, libpq_url
    from app.core.config import settings

    errors: list[str] = []
    verify_db = 'lovely_tech_verify_' + uuid.uuid4().hex[:12]
    temp_dump_path: str | None = None
    verify_db_created = False

    _parsed = make_url(settings.database_url)
    _postgres_url = libpq_url(_parsed.set(database='postgres').render_as_string(hide_password=False))
    _verify_url = libpq_url(_parsed.set(database=verify_db).render_as_string(hide_password=False))

    try:
        data, sha256 = read_and_hash(file)
        fmt = detect_format(data)
        if fmt not in ('LTPOS-BACKUP-V1', 'LTPOS-BACKUP-V2'):
            raise HTTPException(400, 'Only .ltbak files can be deep-verified here.')

        try:
            meta, raw_dump = decrypt_backup(data, secret=settings.secret_key)
        except BackupError as exc:
            return {
                'ok': False,
                'tables_restored': 0,
                'users_count': 0,
                'shop_uuid_match': False,
                'errors': ['decrypt: ' + str(exc)],
            }

        with tempfile.NamedTemporaryFile(delete=False, suffix='.dump') as tmp:
            tmp.write(raw_dump)
            temp_dump_path = tmp.name

        r = subprocess.run(
            [settings.psql_bin, _postgres_url, '-c', 'CREATE DATABASE ' + verify_db],
            capture_output=True, text=True, timeout=30,
        )
        if r.returncode != 0:
            return {
                'ok': False,
                'tables_restored': 0,
                'users_count': 0,
                'shop_uuid_match': False,
                'errors': ['CREATE DATABASE failed: ' + (r.stderr or 'unknown')[:300]],
            }
        verify_db_created = True

        try:
            r = subprocess.run(
                [settings.pg_restore_bin, '--no-owner', '--no-privileges',
                 '--exit-on-error', '--dbname', _verify_url, temp_dump_path],
                capture_output=True, text=True, timeout=300,
            )
            if r.returncode != 0:
                errors.append('pg_restore: ' + (r.stderr or 'unknown')[:300])
        except subprocess.TimeoutExpired:
            raise HTTPException(504, 'Deep verify timed out after 5 minutes (restore too slow).')

        users_count = 0
        tables_restored = 0
        restored_shop_uuid: str | None = None
        try:
            q = (
                "SELECT (SELECT COUNT(*) FROM users)::text || '|' || "
                "(SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE')::text || '|' || "
                "COALESCE((SELECT shop_uuid::text FROM shop_identity LIMIT 1), '')"
            )
            r = subprocess.run(
                [settings.psql_bin, _verify_url, '-t', '-A', '-c', q],
                capture_output=True, text=True, timeout=30,
            )
            if r.returncode == 0 and r.stdout.strip():
                parts = r.stdout.strip().split('|')
                if len(parts) >= 3:
                    users_count = int(parts[0]) if parts[0].isdigit() else 0
                    tables_restored = int(parts[1]) if parts[1].isdigit() else 0
                    restored_shop_uuid = parts[2] if parts[2] else None
            else:
                errors.append('query: ' + (r.stderr or 'empty output')[:200])
        except Exception as exc:
            errors.append('query: ' + str(exc)[:200])

        current_shop_uuid: str | None = None
        try:
            shop_row = db.scalar(select(ShopIdentity).limit(1))
            if shop_row:
                current_shop_uuid = str(shop_row.shop_uuid)
        except Exception:
            pass

        shop_uuid_match = bool(
            current_shop_uuid and restored_shop_uuid and current_shop_uuid == restored_shop_uuid
        )

        return {
            'ok': users_count > 0 and tables_restored > 0 and not errors,
            'tables_restored': tables_restored,
            'users_count': users_count,
            'shop_uuid_match': shop_uuid_match,
            'restored_shop_uuid': restored_shop_uuid,
            'current_shop_uuid': current_shop_uuid,
            'legacy': bool(meta.get('_legacy')),
            'errors': errors,
        }
    finally:
        # GUARD: only drop DBs matching our prefix
        if verify_db_created and verify_db.startswith('lovely_tech_verify_'):
            try:
                subprocess.run(
                    [settings.psql_bin, _postgres_url, '-c',
                     'DROP DATABASE IF EXISTS ' + verify_db + ' WITH (FORCE)'],
                    capture_output=True, text=True, timeout=30,
                )
            except Exception:
                pass
        if temp_dump_path:
            try:
                os.unlink(temp_dump_path)
            except Exception:
                pass



# ============ CHUNK 15b — PITR endpoints ============

@router.get('/pitr/base-backups')
def pitr_list_base_backups(
    admin_password: str | None = None,
    user: User = Depends(admin_user),
    db: Session = Depends(db_session),
):
    """List PITR base backups. Admin reauth via query param (existing pattern)."""
    require_admin_reauth(user=user, password=admin_password, db=db, action='view PITR base backups')

    rows = db.execute(text("""
        SELECT id, base_path, backup_start_time, backup_end_time,
               wal_min, wal_max, size_bytes, created_at, created_by
        FROM pitr_base_backups
        ORDER BY backup_start_time DESC
        LIMIT 100
    """)).mappings().all()

    backups = []
    for r in rows:
        backups.append({
            'id': r['id'],
            'base_path': r['base_path'],
            'backup_start_time': r['backup_start_time'].isoformat() if r['backup_start_time'] else None,
            'backup_end_time': r['backup_end_time'].isoformat() if r['backup_end_time'] else None,
            'wal_min': r['wal_min'],
            'wal_max': r['wal_max'],
            'size_bytes': r['size_bytes'],
            'created_at': r['created_at'].isoformat() if r['created_at'] else None,
            'created_by': r['created_by'],
        })
    return {'backups': backups}


@router.get('/pitr/restore-range')
def pitr_restore_range(
    admin_password: str | None = None,
    user: User = Depends(admin_user),
    db: Session = Depends(db_session),
):
    """Compute valid PITR restore window (earliest base -> latest WAL or base end)."""
    require_admin_reauth(user=user, password=admin_password, db=db, action='view PITR restore range')

    import os
    from pathlib import Path

    earliest_row = db.execute(text('SELECT MIN(backup_start_time) AS earliest, COUNT(*) AS cnt FROM pitr_base_backups')).mappings().first()
    base_count = int(earliest_row['cnt'] or 0) if earliest_row else 0
    earliest = earliest_row['earliest'] if earliest_row else None

    latest = None
    try:
        archive_dir = Path(os.getenv('LTPOS_PITR_WAL_ARCHIVE_DIR', 'C:/ProgramData/LovelyTechPOS/wal_archive'))
        if archive_dir.exists():
            wal_files = [f for f in archive_dir.iterdir() if f.is_file() and f.name.startswith('0000')]
            if wal_files:
                latest_ts = max(f.stat().st_mtime for f in wal_files)
                latest = datetime.fromtimestamp(latest_ts, timezone.utc)
    except Exception:
        pass

    if latest is None:
        latest_row = db.execute(text('SELECT MAX(backup_end_time) AS latest FROM pitr_base_backups')).mappings().first()
        latest = latest_row['latest'] if latest_row else None

    return {
        'earliest': earliest.isoformat() if earliest else None,
        'latest': latest.isoformat() if latest else None,
        'base_backup_count': base_count,
    }
