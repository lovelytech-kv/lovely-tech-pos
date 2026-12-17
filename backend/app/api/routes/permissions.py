from fastapi import APIRouter, Depends, Response
from sqlalchemy import select
from sqlalchemy.orm import Session
from app.api.deps import db_session, current_user, effective_permission_codes
from app.models.master import Permission, User
from app.schemas.api import PermissionOut

router = APIRouter(prefix="/permissions", tags=["permissions"])

@router.get("/mine", response_model=list[PermissionOut])
def mine(response: Response, user: User = Depends(current_user), db: Session = Depends(db_session)):
    # Always compute from fresh DB state (per-user override or role grants);
    # never cache the result in the session. Clients may cache within a page
    # only until focus/refresh, and every permission edit invalidates sessions.
    response.headers["Cache-Control"] = "no-store"
    if user.role.code.upper() == "ADMIN":
        rows = db.scalars(select(Permission).order_by(Permission.code)).all()
    else:
        codes = effective_permission_codes(user, db)
        rows = db.scalars(
            select(Permission).where(Permission.code.in_(codes)).order_by(Permission.code)
        ).all() if codes else []
    return [PermissionOut(code=x.code, name=x.name, description=x.description) for x in rows]
