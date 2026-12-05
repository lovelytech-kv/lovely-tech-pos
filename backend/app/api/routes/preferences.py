"""Per-user UI preferences (Chunk 27).

Dashboard widget visibility is an ADMIN-only preference. It is stored per user
so an Admin's layout follows them to any machine instead of living in
localStorage. The generic ``user_preferences`` table keeps future toggles out of
the users table.

Every widget defaults to ON. Unknown keys from an older/newer client are
ignored so a stale bundle can never break the endpoint.
"""
from __future__ import annotations

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.deps import db_session, require_permission
from app.models.master import User
from app.models.preferences import UserPreference

router = APIRouter(prefix='/preferences', tags=['preferences'])

DASHBOARD_KEY = 'dashboard.widgets'
DASHBOARD_WIDGETS = (
    'today_sales',
    'pending_repairs',
    'low_stock',
    'target_progress',
    'recent_sales',
    'backup_status',
)


class DashboardWidgetsIn(BaseModel):
    widgets: dict[str, bool] = Field(default_factory=dict)


class DashboardWidgetsOut(BaseModel):
    widgets: dict[str, bool]


def _default_widgets() -> dict[str, bool]:
    return {key: True for key in DASHBOARD_WIDGETS}


def _read_widgets(db: Session, user_id) -> dict[str, bool]:
    merged = _default_widgets()
    row = db.scalar(
        select(UserPreference).where(
            UserPreference.user_id == user_id,
            UserPreference.key == DASHBOARD_KEY,
        )
    )
    if row is not None and isinstance(row.value_json, dict):
        stored = row.value_json.get('widgets')
        if isinstance(stored, dict):
            for key, value in stored.items():
                if key in merged and isinstance(value, bool):
                    merged[key] = value
    return merged


@router.get('/dashboard', response_model=DashboardWidgetsOut)
def get_dashboard_widgets(
    user: User = Depends(require_permission('ADMIN_PANEL')),
    db: Session = Depends(db_session),
):
    return DashboardWidgetsOut(widgets=_read_widgets(db, user.id))


@router.put('/dashboard', response_model=DashboardWidgetsOut)
def update_dashboard_widgets(
    payload: DashboardWidgetsIn,
    user: User = Depends(require_permission('ADMIN_PANEL')),
    db: Session = Depends(db_session),
):
    # Start from the stored values so a partial payload keeps the other toggles.
    widgets = _read_widgets(db, user.id)
    for key, value in payload.widgets.items():
        if key in widgets:
            widgets[key] = bool(value)

    row = db.scalar(
        select(UserPreference).where(
            UserPreference.user_id == user.id,
            UserPreference.key == DASHBOARD_KEY,
        )
    )
    value_json = {'widgets': widgets}
    if row is None:
        db.add(UserPreference(user_id=user.id, key=DASHBOARD_KEY, value_json=value_json))
    else:
        row.value_json = value_json
    db.commit()
    return DashboardWidgetsOut(widgets=widgets)
