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
from sqlalchemy.orm import Session

from app.api.deps import db_session, require_permission
from app.models.master import User
from app.schemas.ledger import LedgerSummaryOut
from app.services import ledger_reports

router = APIRouter(prefix="/ledger", tags=["ledger"])


@router.get("/summary", response_model=LedgerSummaryOut)
def ledger_summary(
    date_from: date = Query(alias="from"),
    date_to: date = Query(alias="to"),
    user: User = Depends(require_permission("ADMIN_PANEL")),
    db: Session = Depends(db_session),
):
    if user.role.code.upper() != "ADMIN":
        raise HTTPException(403, "Ledger summary is Admin-only")
    if date_to < date_from:
        raise HTTPException(400, "End date cannot be before start date")
    if (date_to - date_from).days + 1 > ledger_reports.MAX_RANGE_DAYS:
        raise HTTPException(400, f"Date range cannot exceed {ledger_reports.MAX_RANGE_DAYS} days")
    return ledger_reports.build_summary(
        db, branch_id=user.branch_id, date_from=date_from, date_to=date_to
    )
