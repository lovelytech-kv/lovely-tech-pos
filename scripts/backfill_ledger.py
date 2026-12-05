#!/usr/bin/env python3
"""Backfill the append-only movement ledger from historical source rows.

Ported sources (same builders the live service hooks use, so a re-run can never
produce a different amount):

  day-end reload, damage/loss (approved + restocked), approved expenses,
  approved other income, other cash in, credit settlements, repair payments,
  delivered/cancelled repairs, sales (completed + voided), returns, refund
  payments, purchases with completed cost.

The script is idempotent: ``post_ledger_entries`` uses
``INSERT ... ON CONFLICT DO NOTHING`` against the ledger unique index, so every
already-posted source movement is skipped and a second run inserts 0 rows.

Usage (from the repo root, with backend/.env pointing at the target database):

    python scripts/backfill_ledger.py --dry-run
    python scripts/backfill_ledger.py
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from collections import Counter
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
BACKEND_DIR = REPO_ROOT / "backend"
os.environ.setdefault("LTPOS_ENV_FILE", str(BACKEND_DIR / ".env"))
sys.path.insert(0, str(BACKEND_DIR))

from sqlalchemy import select  # noqa: E402

from _db_safety import print_target  # noqa: E402
from app.core.config import settings  # noqa: E402
from app.db.session import get_session_factory  # noqa: E402
from app.models.finance import OtherCashIn, ReloadEntry  # noqa: E402
from app.models.inventory import DamageLossRecord, Purchase  # noqa: E402
from app.models.sales import (  # noqa: E402
    CreditSettlement,
    Expense,
    OtherIncome,
    Payment,
    Repair,
    RepairPart,
    RepairPayment,
    Return,
    ReturnLine,
    ReturnPayment,
    Sale,
    SaleLine,
)
from app.models.security import AuditLog  # noqa: E402
from app.services import ledger  # noqa: E402

SALE_OR_VOID = {"COMPLETED", "VOIDED"}


class Poster:
    def __init__(self, db, *, dry_run: bool, commit_every: int):
        self.db = db
        self.dry_run = dry_run
        self.commit_every = max(1, commit_every)
        self.rows_built = 0
        self.rows_inserted = 0
        self.rows_adjusted = 0
        self.expected: list[dict] = []
        self.rows_by_source: Counter[str] = Counter()
        self.services_since_commit = 0

    def emit(self, rows: list[dict], *, label: str) -> None:
        for row in rows:
            row["backfilled"] = True
            self.rows_by_source[label] += 1
        self.rows_built += len(rows)
        self.expected.extend(rows)
        if self.dry_run or not rows:
            return
        self.rows_inserted += ledger.post_ledger_entries(self.db, rows)

    def tick(self) -> None:
        self.services_since_commit += 1
        if not self.dry_run and self.services_since_commit >= self.commit_every:
            self.db.commit()
            self.services_since_commit = 0


def _audit_timestamp(db, action_type: str, entity_id):
    return db.scalar(
        select(AuditLog.timestamp)
        .where(AuditLog.action_type == action_type, AuditLog.entity_id == entity_id)
        .order_by(AuditLog.timestamp.desc())
        .limit(1)
    )


def _restock_prior_status(db, record_id):
    row = db.scalar(
        select(AuditLog.before_json)
        .where(AuditLog.action_type == "DAMAGE_RESTOCK", AuditLog.entity_id == record_id)
        .order_by(AuditLog.timestamp.desc())
        .limit(1)
    )
    if isinstance(row, str):
        try:
            row = json.loads(row)
        except ValueError:
            return None
    return (row or {}).get("review_status")


def backfill(db, *, dry_run: bool, commit_every: int) -> Poster:
    p = Poster(db, dry_run=dry_run, commit_every=commit_every)

    # 1. Day-end reloads (drawer only).
    for row in db.scalars(select(ReloadEntry).order_by(ReloadEntry.created_at)):
        p.emit(ledger.build_reload_movements(row), label="DAY_END_RELOAD")
        p.tick()
    if not dry_run:
        db.commit()

    # 2. Damage/loss. Restocked records get their original loss (if approved)
    #    plus the audited reversal. Damaged returns are booked by RETURN.
    for rec in db.scalars(select(DamageLossRecord).order_by(DamageLossRecord.created_at)):
        status = (rec.review_status or "").upper()
        prior = _restock_prior_status(db, rec.id) if status == "RESTOCKED" else None
        was_booked = status == "APPROVED" or (status == "RESTOCKED" and prior == "APPROVED")
        if was_booked:
            p.emit(
                ledger.build_damage_loss_movements(rec, force=True, occurred_at=rec.created_at),
                label="DAMAGE_LOSS",
            )
        if status == "RESTOCKED" and (prior == "APPROVED" or rec.source_type == "RETURN"):
            p.emit(
                ledger.build_damage_restock_movements(rec, occurred_at=rec.updated_at),
                label="DAMAGE_RESTOCK",
            )
        p.tick()
    if not dry_run:
        db.commit()

    # 3. Approved expenses.
    for row in db.scalars(select(Expense).where(Expense.status == "APPROVED")):
        p.emit(ledger.build_expense_movements(row), label="EXPENSE")
        p.tick()
    if not dry_run:
        db.commit()

    # 4. Approved other income.
    for row in db.scalars(select(OtherIncome).where(OtherIncome.status == "APPROVED")):
        p.emit(ledger.build_other_income_movements(row), label="OTHER_INCOME")
        p.tick()
    if not dry_run:
        db.commit()

    # 5. Other cash in.
    for row in db.scalars(select(OtherCashIn).order_by(OtherCashIn.transaction_datetime)):
        p.emit(ledger.build_other_cash_in_movements(row), label="OTHER_CASH_IN")
        p.tick()
    if not dry_run:
        db.commit()

    # 6. Credit settlements.
    for row in db.scalars(select(CreditSettlement).order_by(CreditSettlement.settlement_datetime)):
        p.emit(ledger.build_credit_settlement_movements(row), label="CREDIT_SETTLEMENT")
        p.tick()
    if not dry_run:
        db.commit()

    # 7. Repair payments (advance/final, positive) and explicit reversals (negative).
    for row in db.scalars(select(RepairPayment).order_by(RepairPayment.payment_datetime)):
        p.emit(ledger.build_repair_payment_movements(row), label="REPAIR_PAYMENT")
        p.tick()
    if not dry_run:
        db.commit()

    # 8. Repairs: delivered revenue/cost, plus delivered-then-cancelled pairs.
    for repair in db.scalars(select(Repair).order_by(Repair.created_at)):
        parts = list(db.scalars(select(RepairPart).where(RepairPart.repair_id == repair.id)))
        if repair.status in ledger.REPAIR_POSTING_STATUSES:
            p.emit(ledger.build_repair_delivered_movements(repair, parts), label="REPAIR")
        elif repair.status == "CANCELLED":
            delivered_at = _audit_timestamp(db, "REPAIR_DELIVERED", repair.id)
            if delivered_at is not None:
                cancelled_at = _audit_timestamp(db, "REPAIR_CANCELLED", repair.id)
                p.emit(
                    ledger.build_repair_delivered_movements(
                        repair, parts, force=True, occurred_at=delivered_at,
                    ),
                    label="REPAIR",
                )
                p.emit(
                    ledger.build_repair_cancel_movements(
                        repair, parts, was_delivered=True, occurred_at=cancelled_at,
                    ),
                    label="REPAIR_CANCELLED",
                )
        p.tick()
    if not dry_run:
        db.commit()

    # 9. Sales. A VOIDED sale produced revenue/cost at completion and a mirrored
    #    reversal at void time, so both are backfilled.
    for sale in db.scalars(select(Sale).order_by(Sale.sale_datetime)):
        if sale.status not in SALE_OR_VOID:
            continue
        lines = list(db.scalars(select(SaleLine).where(SaleLine.sale_id == sale.id)))
        payments = list(db.scalars(select(Payment).where(Payment.sale_id == sale.id)))
        p.emit(ledger.build_sale_movements(sale, lines, payments), label="SALE")
        if sale.status == "VOIDED":
            voided_at = _audit_timestamp(db, "SALE_VOIDED", sale.id) or sale.sale_datetime
            p.emit(
                ledger.build_sale_void_movements(
                    sale, lines, payments, sale.void_reason or "void",
                    created_by=None, occurred_at=voided_at,
                ),
                label="SALE_VOID",
            )
        p.tick()
    if not dry_run:
        db.commit()

    # 10. Completed returns (revenue/cost/loss/charge).
    for ret in db.scalars(select(Return).order_by(Return.return_datetime)):
        if ret.status != "COMPLETED":
            continue
        lines = list(db.scalars(select(ReturnLine).where(ReturnLine.return_id == ret.id)))
        p.emit(ledger.build_return_movements(ret, lines), label="RETURN")
        p.tick()
    if not dry_run:
        db.commit()

    # 10b. Audited refund payments (partial and/or non-cash refunds).
    for pay in db.scalars(select(ReturnPayment).order_by(ReturnPayment.payment_datetime)):
        p.emit(ledger.build_return_payment_movements(pay), label="RETURN_PAYMENT")
        p.tick()
    if not dry_run:
        db.commit()

    # 11. Purchases with completed cost.
    for row in db.scalars(select(Purchase).order_by(Purchase.purchase_date)):
        p.emit(ledger.build_purchase_movements(row), label="PURCHASE")
        p.tick()
    if not dry_run:
        db.commit()

    return p


def repair_amount_drift(db, expected_rows: list[dict]) -> int:
    """Append adjustments where a posted movement's amount no longer matches.

    Historical purchase-cost corrections update the source cost and all
    dependent FIFO allocations, but the old ledger row is immutable. Rather than
    rewriting history we append an auditable ``LEDGER_ADJUSTMENT`` row for the
    difference. The pass is idempotent: once corrected, a re-run sees a zero
    delta and posts nothing.
    """
    seen: set[tuple] = set()
    posted = 0
    for row in expected_rows:
        key = (
            row["source_type"],
            str(row["source_id"]),
            row["movement_kind"],
            row.get("payment_method") or "NONE",
            bool(row.get("is_reversal")),
        )
        if key in seen:
            continue
        seen.add(key)
        posted += ledger.adjust_source_amount(
            db,
            branch_id=row["branch_id"],
            source_type=row["source_type"],
            source_id=row["source_id"],
            movement_kind=row["movement_kind"],
            expected_amount=row["amount"],
            payment_method=row.get("payment_method"),
            is_reversal=bool(row.get("is_reversal")),
            occurred_at=row["occurred_at"],
            entry_date=row["entry_date"],
            notes=f"Backfill amount repair for {row.get('source_ref') or row['source_id']}",
            created_by=row.get("created_by"),
        )
    return posted


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Backfill ledger_entries from historical sources")
    parser.add_argument("--dry-run", action="store_true", help="count rows without inserting")
    parser.add_argument("--commit-every", type=int, default=250, help="commit every N source rows")
    args = parser.parse_args(argv)

    print_target("backfill_ledger.py", str(settings.database_url))
    factory = get_session_factory()
    db = factory()
    try:
        poster = backfill(db, dry_run=args.dry_run, commit_every=args.commit_every)
        if not args.dry_run:
            poster.rows_adjusted = repair_amount_drift(db, poster.expected)
            db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()

    mode = "DRY RUN" if args.dry_run else "APPLIED"
    print(f"LEDGER BACKFILL — {mode}")
    for label in sorted(poster.rows_by_source):
        print(f"  {label:<20} built={poster.rows_by_source[label]}")
    print(f"Rows built   : {poster.rows_built}")
    if args.dry_run:
        print("No rows were written.")
    else:
        skipped = poster.rows_built - poster.rows_inserted
        print(f"Rows inserted: {poster.rows_inserted}")
        print(f"Rows skipped : {skipped} (already backfilled / duplicate movement)")
        print(f"Rows adjusted: {poster.rows_adjusted} (append-only amount corrections)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
