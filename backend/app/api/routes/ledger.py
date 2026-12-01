"""Read-only ledger summary for the Profit / Cash reports (Chunk 17a/17b).

This endpoint only reads aggregated ledger rows. It never writes, audits, or
mutates anything. Money is always reported from immutable movement rows, so a
report can be re-run later and produce exactly the same numbers.

All buckets come from one grouped read in ``services.ledger_reports``: adding a
metric never adds a query (no N+1) and the range is capped at 366 days.
"""
from __future__ import annotations

from datetime import date

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.api.deps import db_session, require_permission
from app.models.finance import DayEnd, DaySession
from app.models.master import User
from app.schemas.ledger import DrawerDayOut, LedgerSummaryOut
from app.services import ledger_reports

router = APIRouter(prefix="/ledger", tags=["ledger"])


def _admin_only(user: User) -> None:
    if user.role.code.upper() != "ADMIN":
        raise HTTPException(403, "Ledger reports are Admin-only")


def _validate_range(date_from: date, date_to: date) -> None:
    if date_to < date_from:
        raise HTTPException(400, "End date cannot be before start date")
    if (date_to - date_from).days + 1 > ledger_reports.MAX_RANGE_DAYS:
        raise HTTPException(400, f"Date range cannot exceed {ledger_reports.MAX_RANGE_DAYS} days")


@router.get("/summary", response_model=LedgerSummaryOut)
def ledger_summary(
    date_from: date = Query(alias="from"),
    date_to: date = Query(alias="to"),
    user: User = Depends(require_permission("ADMIN_PANEL")),
    db: Session = Depends(db_session),
):
    _admin_only(user)
    _validate_range(date_from, date_to)
    return ledger_reports.build_summary(
        db, branch_id=user.branch_id, date_from=date_from, date_to=date_to
    )


@router.get("/drawer-days", response_model=list[DrawerDayOut])
def ledger_drawer_days(
    date_from: date = Query(alias="from"),
    date_to: date = Query(alias="to"),
    user: User = Depends(require_permission("ADMIN_PANEL")),
    db: Session = Depends(db_session),
):
    """Opening cash and day-end state for the Cash Drawer report.

    A day that is still open has no day-end row; it is still returned with its
    opening cash and null actual/difference so the report never hides a session.
    """
    _admin_only(user)
    _validate_range(date_from, date_to)
    rows = db.execute(
        select(DaySession, DayEnd)
        .outerjoin(DayEnd, DayEnd.day_session_id == DaySession.id)
        .where(
            DaySession.branch_id == user.branch_id,
            DaySession.business_date.between(date_from, date_to),
        )
        .order_by(DaySession.business_date)
    ).all()
    return [
        DrawerDayOut(
            business_date=day.business_date,
            status=day.status,
            opening_cash=day.opening_cash,
            expected_cash=end.expected_cash if end else None,
            actual_cash=end.actual_cash if end else None,
            difference=end.difference if end else None,
            reload_total=end.reload_total if end else None,
            reason=end.reason if end else None,
        )
        for day, end in rows
    ]
