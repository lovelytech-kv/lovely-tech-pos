"""Movement-ledger guarantees (Chunk 17b).

Builder tests are pure: they pass plain attribute objects, so they need no
database. The posting test runs inside a transaction that is rolled back. The
HTTP tests reuse the standard e2e fixture, and the final test re-runs the
operator reconciliation script against the test database.
"""
from __future__ import annotations

import os
import subprocess
import sys
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace
from uuid import uuid4

import pytest
from sqlalchemy import select

from app.core.time import SHOP_TIMEZONE
from app.models.ledger import LedgerEntry
from app.models.master import Branch
from app.services import ledger
from tests.test_e2e_requirements import _db_available, ctx  # noqa: F401  (shared fixture)

API = "/api/v1"
ROOT = Path(__file__).resolve().parents[2]


# ---------------------------------------------------------------------------
# Pure builder tests
# ---------------------------------------------------------------------------
def _sale(**overrides):
    values = dict(
        id=uuid4(),
        branch_id=uuid4(),
        invoice_no="INV-TEST-1",
        sale_datetime=datetime(2026, 12, 1, 10, 0, tzinfo=timezone.utc),
        cashier_id=uuid4(),
        grand_total=Decimal("1000.00"),
        total_cost=Decimal("400.00"),
        status="COMPLETED",
    )
    values.update(overrides)
    return SimpleNamespace(**values)


def _payments(*pairs):
    return [SimpleNamespace(payment_method=method, amount=Decimal(str(amount))) for method, amount in pairs]


def test_cash_sale_posts_four_rows():
    rows = ledger.build_sale_movements(_sale(), [], _payments(("CASH", "1000")))
    kinds = [row["movement_kind"] for row in rows]
    assert kinds == ["REVENUE", "COGS", "CASH_IN", "DRAWER_IN"]
    assert all(row["entry_date"] == date(2026, 12, 1) for row in rows)
    assert sum(row["amount"] for row in rows if row["movement_kind"] == "REVENUE") == Decimal("1000.00")


def test_mixed_sale_posts_five_rows():
    rows = ledger.build_sale_movements(
        _sale(), [], _payments(("CASH", "700"), ("CARD", "300"))
    )
    kinds = [row["movement_kind"] for row in rows]
    assert sorted(kinds) == sorted(["REVENUE", "COGS", "CASH_IN", "DRAWER_IN", "NON_CASH_IN"])
    card = next(row for row in rows if row["movement_kind"] == "NON_CASH_IN")
    assert card["payment_method"] == "CARD" and card["amount"] == Decimal("300.00")


def test_void_creates_mirror_rows_marked_reversal():
    sale = _sale(status="VOIDED")
    rows = ledger.build_sale_void_movements(
        sale, [], _payments(("CASH", "1000")), "customer changed mind",
        occurred_at=datetime(2026, 12, 2, 9, 0, tzinfo=timezone.utc),
    )
    kinds = [row["movement_kind"] for row in rows]
    assert kinds == ["REVENUE_REVERSAL", "COGS_REVERSAL", "CASH_OUT", "DRAWER_OUT"]
    assert all(row["is_reversal"] is True for row in rows)
    assert all(row["entry_date"] == date(2026, 12, 2) for row in rows)


def test_damaged_return_books_cogs_reversal_and_loss(monkeypatch):
    branch_id, sale_line_id = uuid4(), uuid4()

    class FakeSaleLine:
        id = sale_line_id
        quantity = Decimal("2.000")

    class FakeSession:
        def get(self, model, ident):
            return FakeSaleLine()

    monkeypatch.setattr(ledger, "_session_of", lambda obj: FakeSession())
    monkeypatch.setattr(
        ledger, "_sale_line_cost_for_quantity",
        lambda db, line, quantity: Decimal("40.00"),
    )

    return_obj = SimpleNamespace(
        id=uuid4(), branch_id=branch_id, return_no="RET-1", status="COMPLETED",
        return_datetime=datetime(2026, 12, 1, 11, 0, tzinfo=timezone.utc),
        cashier_id=uuid4(), reason="damaged", return_charge=Decimal("10.00"),
    )
    lines = [SimpleNamespace(
        refund_amount=Decimal("100.00"), original_sale_line_id=sale_line_id,
        quantity=Decimal("2.000"), condition="DAMAGED",
    )]
    rows = ledger.build_return_movements(return_obj, lines)
    by_kind = {row["movement_kind"]: row for row in rows}

    assert by_kind["COGS_REVERSAL"]["amount"] == Decimal("40.00")
    assert by_kind["LOSS"]["amount"] == Decimal("40.00")
    assert by_kind["REVENUE_REVERSAL"]["amount"] == Decimal("100.00")
    assert by_kind["RETURN_CHARGE_INCOME"]["amount"] == Decimal("10.00")


def test_pending_expense_posts_nothing_until_approved():
    expense = SimpleNamespace(
        id=uuid4(), branch_id=uuid4(), expense_date=date(2026, 12, 1),
        amount=Decimal("250.00"), payment_method="CASH", description="electricity",
        entered_by=uuid4(), status="PENDING_APPROVAL",
    )
    assert ledger.build_expense_movements(expense) == []

    expense.status = "APPROVED"
    rows = ledger.build_expense_movements(expense)
    assert [row["movement_kind"] for row in rows] == ["EXPENSE", "CASH_OUT"]
    assert all(row["entry_date"] == date(2026, 12, 1) for row in rows)


def test_chunk42_expense_deduct_from_drawer_adds_drawer_out_only_for_cash():
    expense = SimpleNamespace(
        id=uuid4(), branch_id=uuid4(), expense_date=date(2026, 12, 1),
        amount=Decimal("250.00"), payment_method="CASH", description="drawer purchase",
        entered_by=uuid4(), status="APPROVED", deduct_from_drawer=True,
    )
    rows = ledger.build_expense_movements(expense)
    assert [row["movement_kind"] for row in rows] == ["EXPENSE", "CASH_OUT", "DRAWER_OUT"]
    drawer = rows[-1]
    assert drawer["amount"] == Decimal("250.00")
    assert drawer["entry_date"] == date(2026, 12, 1)

    # Default stays the §11 baseline: no drawer movement.
    expense.deduct_from_drawer = False
    assert [row["movement_kind"] for row in ledger.build_expense_movements(expense)] == ["EXPENSE", "CASH_OUT"]

    # A non-cash expense never touches the cash drawer, even if the box was ticked.
    expense.payment_method = "CARD"
    expense.deduct_from_drawer = True
    assert [row["movement_kind"] for row in ledger.build_expense_movements(expense)] == ["EXPENSE", "NON_CASH_OUT"]


def test_chunk43_other_income_deduct_from_drawer_adds_drawer_in_only_when_opted_in():
    income = SimpleNamespace(
        id=uuid4(), branch_id=uuid4(), income_date=date(2026, 12, 1),
        amount=Decimal("150.00"), payment_method="CASH", description="scrap sale",
        entered_by=uuid4(), status="APPROVED", deduct_from_drawer=False,
    )
    rows = ledger.build_other_income_movements(income)
    assert [row["movement_kind"] for row in rows] == ["OTHER_INCOME", "CASH_IN"]

    income.deduct_from_drawer = True
    rows = ledger.build_other_income_movements(income)
    assert [row["movement_kind"] for row in rows] == ["OTHER_INCOME", "CASH_IN", "DRAWER_IN"]
    assert rows[-1]["amount"] == Decimal("150.00")

    # Non-cash income never touches the physical drawer.
    income.payment_method = "CARD"
    assert [row["movement_kind"] for row in ledger.build_other_income_movements(income)] == ["OTHER_INCOME", "NON_CASH_IN"]


def test_entry_date_is_sri_lanka_local_date():
    # 20:30 UTC is 02:00 the next day in Colombo.
    late = _sale(sale_datetime=datetime(2026, 11, 30, 20, 30, tzinfo=timezone.utc))
    rows = ledger.build_sale_movements(late, [], _payments(("CASH", "100")))
    assert {row["entry_date"] for row in rows} == {date(2026, 12, 1)}

    # 18:29 UTC is 23:59 the same day in Colombo.
    early = _sale(sale_datetime=datetime(2026, 11, 30, 18, 29, tzinfo=timezone.utc))
    rows = ledger.build_sale_movements(early, [], _payments(("CASH", "100")))
    assert {row["entry_date"] for row in rows} == {date(2026, 11, 30)}

    assert ledger.business_date(datetime(2026, 11, 30, 20, 30, tzinfo=timezone.utc)) == date(2026, 12, 1)
    # A naive source timestamp is treated as UTC by the builder contract.
    assert ledger.business_date(ledger._when(datetime(2026, 11, 30, 20, 30))) == date(2026, 12, 1)


# ---------------------------------------------------------------------------
# Append-only / posting guarantees
# ---------------------------------------------------------------------------
def test_application_has_no_ledger_update_or_delete_path():
    sources = "\n".join(
        path.read_text(encoding="utf-8")
        for path in (ROOT / "backend" / "app").rglob("*.py")
    )
    forbidden = (
        "delete(LedgerEntry", "update(LedgerEntry", "LedgerEntry).delete",
        "LedgerEntry).update", "DELETE FROM ledger_entries", "UPDATE ledger_entries",
    )
    assert not [token for token in forbidden if token in sources]


def test_duplicate_post_is_a_noop(db):
    branch_id = db.scalar(select(Branch.id).limit(1))
    if branch_id is None:
        pytest.skip("no branch in the test database")
    movement = {
        "id": uuid4(),
        "occurred_at": datetime(2026, 12, 1, 10, 0, tzinfo=timezone.utc),
        "entry_date": date(2026, 12, 1),
        "branch_id": branch_id,
        "source_type": "TEST_LEDGER",
        "source_id": uuid4(),
        "source_ref": "dup-test",
        "movement_kind": "OTHER_INCOME",
        "payment_method": None,
        "amount": Decimal("12.34"),
        "direction": "IN",
        "is_reversal": False,
        "backfilled": False,
        "notes": "test only",
        "created_by": None,
    }
    assert ledger.post_ledger_entries(db, [movement]) == 1
    assert ledger.post_ledger_entries(db, [movement]) == 0
    db.rollback()


def test_posting_rejects_a_stale_entry_date(db):
    branch_id = db.scalar(select(Branch.id).limit(1))
    if branch_id is None:
        pytest.skip("no branch in the test database")
    movement = {
        "occurred_at": datetime(2026, 11, 30, 20, 30, tzinfo=timezone.utc),
        "entry_date": date(2026, 11, 30),  # stale UTC date, must be 12-01
        "branch_id": branch_id,
        "source_type": "TEST_LEDGER",
        "source_id": uuid4(),
        "movement_kind": "OTHER_INCOME",
        "payment_method": None,
        "amount": Decimal("1.00"),
        "direction": "IN",
        "is_reversal": False,
        "backfilled": False,
    }
    with pytest.raises(ValueError, match="shop-local"):
        ledger.post_ledger_entries(db, [movement])
    db.rollback()


# ---------------------------------------------------------------------------
# HTTP contract
# ---------------------------------------------------------------------------
def _range():
    today = datetime.now(SHOP_TIMEZONE).date()
    return {"from": (today - timedelta(days=29)).isoformat(), "to": today.isoformat()}


def test_summary_admin_ok_and_cash_flow_reconciles(ctx):
    r = ctx["c"].get(f"{API}/ledger/summary", params=_range(), headers=ctx["A"])
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["from"] == _range()["from"] and body["to"] == _range()["to"]
    assert len(body["profit"]["by_day"]) == 30
    assert len(body["cash_in_hands"]["by_day"]) == 30
    assert Decimal(str(body["profit"]["amount"])) == sum(
        Decimal(str(value)) for value in body["profit"]["breakdown"].values()
    )
    total = body["cash_flow"]["total"]
    assert Decimal(str(total["net"])) == (
        Decimal(str(total["in"])) - Decimal(str(total["out"]))
    )
    assert Decimal(str(total["net"])) == Decimal(str(body["cash_in_hands"]["amount"]))
    assert set(body["cash_flow"]) == {"cash", "card", "online", "total"}


def test_summary_cashier_forbidden(ctx):
    r = ctx["c"].get(f"{API}/ledger/summary", params=_range(), headers=ctx["C"])
    assert r.status_code == 403


def test_summary_requires_authentication(ctx):
    r = ctx["c"].get(f"{API}/ledger/summary", params=_range())
    assert r.status_code == 401


def test_summary_invalid_date_is_422(ctx):
    r = ctx["c"].get(
        f"{API}/ledger/summary", params={"from": "not-a-date", "to": "2026-12-01"}, headers=ctx["A"]
    )
    assert r.status_code == 422


def test_summary_range_longer_than_366_days_is_400(ctx):
    r = ctx["c"].get(
        f"{API}/ledger/summary",
        params={"from": "2025-11-30", "to": "2026-12-01"},  # 367 days inclusive
        headers=ctx["A"],
    )
    assert r.status_code == 400


def test_summary_exactly_366_days_is_allowed(ctx):
    r = ctx["c"].get(
        f"{API}/ledger/summary",
        params={"from": "2025-12-01", "to": "2026-12-01"},  # 366 days inclusive
        headers=ctx["A"],
    )
    assert r.status_code == 200, r.text
    assert len(r.json()["profit"]["by_day"]) == 366


def test_drawer_days_returns_open_sessions_without_day_end(ctx):
    today = datetime.now(SHOP_TIMEZONE).date()
    r = ctx["c"].get(
        f"{API}/ledger/drawer-days",
        params={"from": (today - timedelta(days=29)).isoformat(), "to": today.isoformat()},
        headers=ctx["A"],
    )
    assert r.status_code == 200, r.text
    assert isinstance(r.json(), list)
    assert ctx["c"].get(f"{API}/ledger/drawer-days", params=_range(), headers=ctx["C"]).status_code == 403


# ---------------------------------------------------------------------------
# Operationally the same check the owner runs after a restore
# ---------------------------------------------------------------------------
def test_reconcile_script_is_clean():
    env = dict(os.environ, LTPOS_ENV_FILE=str(ROOT / "backend" / ".env"))
    result = subprocess.run(
        [sys.executable, str(ROOT / "scripts" / "reconcile_ledger.py")],
        cwd=ROOT, env=env, capture_output=True, text=True,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert "RESULT: CLEAN" in result.stdout


# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------
@pytest.fixture()
def db():
    if not _db_available():
        pytest.skip("PostgreSQL is not reachable")
    from app.db.session import get_session_factory
    session = get_session_factory()()
    try:
        yield session
    finally:
        session.rollback()
        session.close()
