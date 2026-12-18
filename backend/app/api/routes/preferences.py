"""Per-user UI preferences (Chunk 27).

Dashboard widget visibility is an ADMIN-only preference. It is stored per user
so an Admin's layout follows them to any machine instead of living in
localStorage. The generic ``user_preferences`` table keeps future toggles out of
the users table.

Every widget defaults to ON. Unknown keys from an older/newer client are
ignored so a stale bundle can never break the endpoint.
"""
from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.deps import current_user, db_session, require_permission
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


# ---------------------------------------------------------------------------
# Chunk 13b-6 — Per-user POS preferences (accessible to any signed-in user)
# ---------------------------------------------------------------------------

POS_DISCOUNT_METHOD_KEY = 'pos.default_discount_method'
POS_INVOICE_AUTO_PRINT_KEY = 'pos.invoice_auto_print'
POS_PAYMENT_METHOD_KEY = 'pos.default_payment_method'

DiscountMethod = Literal['RS', 'PERCENT', 'BOTH']
PaymentMethod = Literal['CASH', 'CARD', 'ONLINE']

_VALID_DISCOUNT_METHODS = {'RS', 'PERCENT', 'BOTH'}
_VALID_PAYMENT_METHODS = {'CASH', 'CARD', 'ONLINE'}


class PosPreferencesIn(BaseModel):
    default_discount_method: DiscountMethod | None = None
    invoice_auto_print: bool | None = None
    default_payment_method: PaymentMethod | None = None


class PosPreferencesOut(BaseModel):
    default_discount_method: DiscountMethod = 'RS'
    invoice_auto_print: bool = True
    default_payment_method: PaymentMethod = 'CASH'


def _upsert_pref(db: Session, user_id, key: str, value) -> None:
    row = db.scalar(
        select(UserPreference).where(
            UserPreference.user_id == user_id,
            UserPreference.key == key,
        )
    )
    payload = {'value': value}
    if row is None:
        db.add(UserPreference(user_id=user_id, key=key, value_json=payload))
    else:
        row.value_json = payload


def _read_pos_prefs(db: Session, user_id) -> PosPreferencesOut:
    rows = db.scalars(
        select(UserPreference).where(
            UserPreference.user_id == user_id,
            UserPreference.key.in_((
                POS_DISCOUNT_METHOD_KEY,
                POS_INVOICE_AUTO_PRINT_KEY,
                POS_PAYMENT_METHOD_KEY,
            )),
        )
    ).all()
    by_key = {row.key: row.value_json for row in rows if isinstance(row.value_json, dict)}

    raw_discount = by_key.get(POS_DISCOUNT_METHOD_KEY, {}).get('value')
    discount_method: DiscountMethod = (
        raw_discount if isinstance(raw_discount, str) and raw_discount in _VALID_DISCOUNT_METHODS else 'RS'
    )

    raw_auto_print = by_key.get(POS_INVOICE_AUTO_PRINT_KEY, {}).get('value')
    auto_print = raw_auto_print if isinstance(raw_auto_print, bool) else True

    raw_payment = by_key.get(POS_PAYMENT_METHOD_KEY, {}).get('value')
    payment_method: PaymentMethod = (
        raw_payment if isinstance(raw_payment, str) and raw_payment in _VALID_PAYMENT_METHODS else 'CASH'
    )

    return PosPreferencesOut(
        default_discount_method=discount_method,
        invoice_auto_print=auto_print,
        default_payment_method=payment_method,
    )


@router.get('/pos', response_model=PosPreferencesOut)
def get_pos_preferences(
    user: User = Depends(current_user),
    db: Session = Depends(db_session),
):
    return _read_pos_prefs(db, user.id)


@router.put('/pos', response_model=PosPreferencesOut)
def update_pos_preferences(
    payload: PosPreferencesIn,
    user: User = Depends(current_user),
    db: Session = Depends(db_session),
):
    if payload.default_discount_method is not None:
        _upsert_pref(db, user.id, POS_DISCOUNT_METHOD_KEY, payload.default_discount_method)
    if payload.invoice_auto_print is not None:
        _upsert_pref(db, user.id, POS_INVOICE_AUTO_PRINT_KEY, payload.invoice_auto_print)
    if payload.default_payment_method is not None:
        _upsert_pref(db, user.id, POS_PAYMENT_METHOD_KEY, payload.default_payment_method)
    db.commit()
    return _read_pos_prefs(db, user.id)
