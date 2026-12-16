"""Chunk 1.5 regression tests: shop-local business dates (D-01/D-02) and FIFO/replay timezone consistency.

All timestamps are expressed in Asia/Colombo (+05:30). Between 00:00 and 05:29
local the UTC date is still the previous day; business dates and FIFO lot dates
must follow the shop-local day everywhere.
"""
from __future__ import annotations

import uuid
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal as D
from types import SimpleNamespace

import pytest
from sqlalchemy import func, select

from app.core.time import SHOP_TIMEZONE, local_date, today_local
from app.db.session import get_session_factory
from app.fifo.engine import FifoEngine
from app.models.finance import DaySession
from app.models.inventory import DamageLossRecord
from app.models.ledger import LedgerEntry
from app.models.master import User
from app.models.sales import CreditSettlement, Repair, RepairPayment, Sale
from app.services import ledger
from app.services.day_finance import DayFinanceService
from app.services.ledger import build_credit_settlement_movements, build_repair_payment_movements, post_ledger_entries
from app.services.ledger_reports import build_summary as build_ledger_summary
from app.services.repairs import RepairService
from tests.test_e2e_requirements import (
    PASSWORD_ADMIN,
    _db_available,
    _ensure_day,
    _new_item,
    _sale,
    ctx,  # noqa: F401
)

pytestmark = pytest.mark.skipif(not _db_available(), reason="PostgreSQL is not reachable")
API = "/api/v1"


def _session_factory():
    return get_session_factory()


def _admin_ids(ctx):
    with _session_factory()() as db:
        user = db.scalar(select(User).where(User.username == ctx["admin_user"]))
        assert user is not None
        return user.branch_id, user.id


def _ensure_business_day(ctx, day: date) -> str:
    branch_id, _ = _admin_ids(ctx)
    with _session_factory()() as db:
        row = db.scalar(
            select(DaySession)
            .where(
                DaySession.branch_id == branch_id,
                DaySession.business_date == day,
                DaySession.status.in_(("OPEN", "SHIFT_ENDED")),
            )
            .order_by(DaySession.created_at.desc())
        )
        if row is not None:
            return str(row.id)
    r = ctx["c"].post(
        f"{API}/day/start",
        headers=ctx["C"],
        json={"business_date": day.isoformat(), "opening_cash": "1000", "denominations": {"1000": 1}},
    )
    if r.status_code == 400 and "already open" in r.text.lower():
        with _session_factory()() as db:
            row = db.scalar(
                select(DaySession)
                .where(DaySession.branch_id == branch_id, DaySession.business_date == day)
                .order_by(DaySession.created_at.desc())
            )
            assert row is not None
            return str(row.id)
    assert r.status_code == 200, r.text
    return r.json()["day_session_id"]


def _expected_cash(ctx, day: date) -> D:
    branch_id, _ = _admin_ids(ctx)
    with _session_factory()() as db:
        row = db.scalar(
            select(DaySession)
            .where(DaySession.branch_id == branch_id, DaySession.business_date == day)
            .order_by(DaySession.created_at.desc())
        )
        assert row is not None
        return D(str(DayFinanceService(db).expected_cash(row)))


def _reload_sim_drawer_net(ctx, day: date):
    """Chunk 7a - reload/SIM drawer cash is included in Day End expected cash
    directly (no ledger entries), so expected = opening + ledger drawer +
    reload/SIM net.  The Cash Drawer ledger report itself stays POS-only.
    """
    from app.models.reload_sim import ReloadCustomerSale, ReloadTopup, SimBuy, SimSale

    branch_id, _ = _admin_ids(ctx)
    with _session_factory()() as db:
        customer_cash = db.scalar(
            select(func.coalesce(func.sum(ReloadCustomerSale.amount), 0)).where(
                ReloadCustomerSale.branch_id == branch_id,
                ReloadCustomerSale.business_date == day,
                ReloadCustomerSale.payment_method == "CASH",
            )
        ) or 0
        topup_drawer = db.scalar(
            select(func.coalesce(func.sum(ReloadTopup.amount), 0)).where(
                ReloadTopup.branch_id == branch_id,
                ReloadTopup.business_date == day,
                ReloadTopup.source == "DRAWER",
            )
        ) or 0
        sim_sale_cash = db.scalar(
            select(func.coalesce(func.sum(SimSale.total_amount), 0)).where(
                SimSale.branch_id == branch_id,
                SimSale.business_date == day,
                SimSale.payment_method == "CASH",
            )
        ) or 0
        sim_buy_drawer = db.scalar(
            select(func.coalesce(func.sum(SimBuy.total_cost), 0)).where(
                SimBuy.branch_id == branch_id,
                SimBuy.business_date == day,
                SimBuy.drawer_effect.is_(True),
            )
        ) or 0
        return (
            D(str(customer_cash))
            - D(str(topup_drawer))
            + D(str(sim_sale_cash))
            - D(str(sim_buy_drawer))
        )


def _opening_cash_and_drawer(ctx, day: date):
    branch_id, _ = _admin_ids(ctx)
    with _session_factory()() as db:
        row = db.scalar(
            select(DaySession)
            .where(DaySession.branch_id == branch_id, DaySession.business_date == day)
            .order_by(DaySession.created_at.desc())
        )
        assert row is not None
        summary = build_ledger_summary(db, branch_id=branch_id, date_from=day, date_to=day)
        return D(str(row.opening_cash)), summary.cash_drawer.amount


def _purchase_admin(ctx, item_id, qty, cost, purchase_date: date):
    ref = f"TZ15-{uuid.uuid4().hex[:8]}"
    r = ctx["c"].post(
        f"{API}/purchases",
        headers=ctx["A"],
        json={
            "purchase_date": purchase_date.isoformat(),
            "reference_no": ref,
            "idempotency_key": uuid.uuid4().hex,
            "lines": [{"item_id": item_id, "quantity": str(qty), "unit_cost": str(cost)}],
        },
    )
    assert r.status_code == 200, r.text
    purchase_id = r.json()["purchase_id"]
    detail = ctx["c"].get(f"{API}/purchases/{purchase_id}", headers=ctx["A"])
    assert detail.status_code == 200, detail.text
    line = detail.json()["lines"][0]
    return {"purchase_id": purchase_id, "line_id": line["purchase_line_id"], "version": line["version"]}


def _sale_at(ctx, item_id, price, when: datetime, qty=1, **extra):
    body = {
        "lines": [{"item_id": item_id, "quantity": str(qty), "unit_price": str(price)}],
        "payments": [{"method": "CASH", "amount": str(D(str(price)) * D(str(qty)))}],
        "idempotency_key": uuid.uuid4().hex,
        "sale_datetime": when.isoformat(),
    }
    if extra.get("credit_sale"):
        body["payments"] = []
    body.update(extra)
    return ctx["c"].post(f"{API}/sales", headers=ctx["A"], json=body)


def _ledger_entries(ctx, *, source_type, source_id):
    with _session_factory()() as db:
        rows = db.scalars(
            select(LedgerEntry).where(
                LedgerEntry.source_type == source_type,
                LedgerEntry.source_id == uuid.UUID(str(source_id)),
            )
        ).all()
        return rows


def _local_at(day: date, hour: int, minute: int) -> datetime:
    return datetime.combine(day, time(hour, minute), tzinfo=SHOP_TIMEZONE)


# ---------------------------------------------------------------------------
# D-01: shop-local business date across DayFinance, ledger and reports
# ---------------------------------------------------------------------------
def test_d01_early_morning_transactions_use_local_business_date_and_reconcile(ctx):
    c = ctx["c"]
    day = date(2026, 9, 15)
    _ensure_business_day(ctx, day)

    item = _new_item(ctx)
    _purchase_admin(ctx, item["item_id"], 5, 100, day)

    sale_dt = _local_at(day, 0, 15)
    sale = _sale_at(ctx, item["item_id"], 500, sale_dt)
    assert sale.status_code == 200, sale.text
    sale_id = sale.json()["sale_id"]

    # Second sale funds a refund paid at 04:45 local.
    sale2 = _sale_at(ctx, item["item_id"], 200, _local_at(day, 1, 0))
    assert sale2.status_code == 200, sale2.text
    sale2_id = sale2.json()["sale_id"]
    line_id = c.get(f"{API}/sales/{sale2_id}", headers=ctx["A"]).json()["lines"][0]["sale_line_id"]
    ret = c.post(
        f"{API}/returns",
        headers=ctx["A"],
        json={
            "original_sale_id": sale2_id,
            "lines": [{"sale_line_id": line_id, "quantity": "1", "condition": "GOOD"}],
            "return_charge": "0",
            "reason": "early morning refund",
            "return_datetime": _local_at(day, 4, 45).isoformat(),
            "admin_override": True,
            "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert ret.status_code == 200, ret.text
    return_id = ret.json()["return_id"]
    refund_total = D(str(ret.json()["refund_total"]))
    refund = c.post(
        f"{API}/returns/{return_id}/refund-payment",
        headers=ctx["A"],
        json={
            "payment_method": "CASH",
            "amount": str(refund_total),
            "payment_datetime": _local_at(day, 4, 45).isoformat(),
            "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert refund.status_code == 200, refund.text
    refund_payment_id = refund.json()["payment_id"]

    # Repair payment at 02:00 local (inserted with an explicit timestamp so the
    # test is deterministic regardless of the wall clock).
    repair = c.post(
        f"{API}/repairs",
        headers=ctx["A"],
        json={
            "device_brand": "Timezone",
            "model": "D01",
            "customer_name": "Early Morning",
            "contact_no": "0770000000",
            "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert repair.status_code == 200, repair.text
    repair_id = uuid.UUID(repair.json()["repair_id"])
    branch_id, _ = _admin_ids(ctx)
    with _session_factory()() as db:
        payment = RepairPayment(
            repair_id=repair_id,
            payment_method="CASH",
            amount=D("300.00"),
            payment_datetime=_local_at(day, 2, 0),
            payment_type="RECEIPT",
            proof_no=f"TZR-{uuid.uuid4().hex[:12]}",
            idempotency_key=uuid.uuid4().hex,
        )
        db.add(payment)
        db.flush()
        post_ledger_entries(db, build_repair_payment_movements(payment))
        db.commit()
        repair_payment_id = str(payment.id)

    assert {row.entry_date for row in _ledger_entries(ctx, source_type="SALE", source_id=sale_id)} == {day}
    assert {row.entry_date for row in _ledger_entries(ctx, source_type="REPAIR_PAYMENT", source_id=repair_payment_id)} == {day}
    assert {row.entry_date for row in _ledger_entries(ctx, source_type="RETURN_PAYMENT", source_id=refund_payment_id)} == {day}

    opening, drawer = _opening_cash_and_drawer(ctx, day)
    expected = _expected_cash(ctx, day)
    # Chunk 7a: expected_cash is a superset of the POS ledger drawer report;
    # reload/SIM drawer flows are direct queries, not ledger rows.
    assert expected == opening + drawer + _reload_sim_drawer_net(ctx, day)


# ---------------------------------------------------------------------------
# D-02: Other Income / drawer toggle reconciliation
# ---------------------------------------------------------------------------
def test_d02_other_income_and_drawer_toggles_match_ledger(ctx):
    c = ctx["c"]
    day = date(2026, 9, 16)
    _ensure_business_day(ctx, day)
    today = day.isoformat()
    before = _expected_cash(ctx, day)

    # Pending CASH other income must not affect expected cash.
    pending = c.post(
        f"{API}/admin/other-income",
        headers=ctx["C"],
        json={
            "income_date": today,
            "amount": "111",
            "payment_method": "CASH",
            "description": "pending cash income",
            "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert pending.status_code == 200, pending.text
    assert pending.json()["status"] == "PENDING_APPROVAL"
    assert _expected_cash(ctx, day) == before

    # Approved CASH other income opted into the drawer increases expected cash.
    approved_cash = c.post(
        f"{API}/admin/other-income",
        headers=ctx["A"],
        json={
            "income_date": today,
            "amount": "150",
            "payment_method": "CASH",
            "description": "approved cash drawer income",
            "deduct_from_drawer": True,
            "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert approved_cash.status_code == 200, approved_cash.text
    assert D(str(_expected_cash(ctx, day))) - before == D("150")

    # CARD/ONLINE other income never touches the physical drawer.
    for method, amount in (("CARD", "70"), ("ONLINE", "80")):
        r = c.post(
            f"{API}/admin/other-income",
            headers=ctx["A"],
            json={
                "income_date": today,
                "amount": amount,
                "payment_method": method,
                "description": f"{method} income",
                "deduct_from_drawer": True,
                "idempotency_key": uuid.uuid4().hex,
            },
        )
        assert r.status_code == 200, r.text
        assert D(str(_expected_cash(ctx, day))) - before == D("150")

    cats = c.get(f"{API}/admin/expense-categories", headers=ctx["A"]).json()
    cat_id = cats[0]["id"]

    # Approved CASH expense with deduct_from_drawer=true reduces expected cash.
    drawer_expense = c.post(
        f"{API}/admin/expenses",
        headers=ctx["A"],
        json={
            "category_id": cat_id,
            "expense_date": today,
            "amount": "40",
            "payment_method": "CASH",
            "description": "drawer expense",
            "deduct_from_drawer": True,
            "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert drawer_expense.status_code == 200, drawer_expense.text
    assert D(str(_expected_cash(ctx, day))) - before == D("110")

    # Approved CASH expense with deduct_from_drawer=false leaves the drawer
    # unchanged but still reduces Cash In Hands.
    cih_before = D(str(c.post(f"{API}/reports/cash-in-hands", headers=ctx["A"], json={"start": today, "end": today}).json()["cash_in_hands"]))
    plain_expense = c.post(
        f"{API}/admin/expenses",
        headers=ctx["A"],
        json={
            "category_id": cat_id,
            "expense_date": today,
            "amount": "30",
            "payment_method": "CASH",
            "description": "non-drawer expense",
            "deduct_from_drawer": False,
            "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert plain_expense.status_code == 200, plain_expense.text
    assert D(str(_expected_cash(ctx, day))) - before == D("110")
    cih_after = D(str(c.post(f"{API}/reports/cash-in-hands", headers=ctx["A"], json={"start": today, "end": today}).json()["cash_in_hands"]))
    assert cih_before - cih_after == D("30")

    opening, drawer = _opening_cash_and_drawer(ctx, day)
    assert _expected_cash(ctx, day) == opening + drawer + _reload_sim_drawer_net(ctx, day)


# ---------------------------------------------------------------------------
# Part B: FIFO / replay / service timezone consistency
# ---------------------------------------------------------------------------
def test_fifo_across_lots_at_0015_local(ctx):
    day = date(2026, 9, 17)
    _ensure_business_day(ctx, day)
    item = _new_item(ctx)
    _purchase_admin(ctx, item["item_id"], 2, 100, day)
    _purchase_admin(ctx, item["item_id"], 2, 200, day)
    sale = _sale_at(ctx, item["item_id"], 500, _local_at(day, 0, 15), qty=3)
    assert sale.status_code == 200, sale.text
    data = sale.json()
    assert D(str(data["total_cost"])) == D("400")  # 2 x 100 + 1 x 200
    assert {row.entry_date for row in _ledger_entries(ctx, source_type="SALE", source_id=data["sale_id"])} == {day}
    cogs = [row for row in _ledger_entries(ctx, source_type="SALE", source_id=data["sale_id"]) if row.movement_kind == "COGS"]
    assert len(cogs) == 1 and D(str(cogs[0].amount)) == D("400")
    rows = ctx["c"].get(f"{API}/inventory/items/search", params={"q": item["item_code"]}, headers=ctx["C"]).json()
    assert D(str(rows[0]["stock"])) == D("1")


def test_fifo_and_ledger_boundary_just_before_and_after_local_midnight(ctx):
    day = date(2026, 9, 18)
    before_instant = datetime.combine(day - timedelta(days=1), time(23, 59), tzinfo=SHOP_TIMEZONE).astimezone(timezone.utc)
    after_instant = datetime.combine(day, time(0, 1), tzinfo=SHOP_TIMEZONE).astimezone(timezone.utc)

    item_before = _new_item(ctx)
    item_after = _new_item(ctx)
    _purchase_admin(ctx, item_before["item_id"], 1, 100, day)
    _purchase_admin(ctx, item_after["item_id"], 1, 100, day)
    branch_id, _ = _admin_ids(ctx)

    with _session_factory()() as db:
        before_result = FifoEngine(db).consume(
            branch_id=branch_id,
            item_id=uuid.UUID(item_before["item_id"]),
            quantity=D("1"),
            source_type="TEST_TZ_BOUNDARY",
            source_id=uuid.uuid4(),
            occurred_at=before_instant,
        )
        # 23:59 on the previous local day: lot dated `day` is not yet available.
        assert before_result.total_cost == D("0")
        assert before_result.negative_quantity == D("1")

        after_result = FifoEngine(db).consume(
            branch_id=branch_id,
            item_id=uuid.UUID(item_after["item_id"]),
            quantity=D("1"),
            source_type="TEST_TZ_BOUNDARY",
            source_id=uuid.uuid4(),
            occurred_at=after_instant,
        )
        db.commit()
    assert after_result.total_cost == D("100")
    assert after_result.negative_quantity == D("0")

    # Ledger posting around local midnight: UTC date is still the previous day.
    def movements(when):
        sale = SimpleNamespace(
            id=uuid.uuid4(), branch_id=branch_id, invoice_no="INV-TZ", sale_datetime=when,
            cashier_id=uuid.uuid4(), grand_total=D("100.00"), total_cost=D("0.00"), status="COMPLETED",
        )
        payments = [SimpleNamespace(payment_method="CASH", amount=D("100.00"))]
        return ledger.build_sale_movements(sale, [], payments)

    assert {row["entry_date"] for row in movements(before_instant)} == {day - timedelta(days=1)}
    assert {row["entry_date"] for row in movements(after_instant)} == {day}
    assert local_date(before_instant) == day - timedelta(days=1)
    assert local_date(after_instant) == day


def test_purchase_date_correction_and_replay_at_early_morning(ctx):
    c = ctx["c"]
    day = date(2026, 9, 19)
    _ensure_business_day(ctx, day)
    item = _new_item(ctx)
    lot_a = _purchase_admin(ctx, item["item_id"], 2, 100, day)
    lot_b = _purchase_admin(ctx, item["item_id"], 1, 300, day - timedelta(days=1))
    sale = _sale_at(ctx, item["item_id"], 500, _local_at(day, 0, 15), qty=2)
    assert sale.status_code == 200, sale.text
    sale_id = sale.json()["sale_id"]
    assert D(str(sale.json()["total_cost"])) == D("400")  # B @300 + A @100

    # Move B after the sale's local day; replay must still see lot A (lot_date
    # `day`) because the sale's local business date is `day`.
    corrected = c.post(
        f"{API}/purchases/correct-date",
        headers=ctx["A"],
        params={"admin_password": PASSWORD_ADMIN},
        json={
            "purchase_line_id": lot_b["line_id"],
            "version": lot_b["version"],
            "line_date": (day + timedelta(days=1)).isoformat(),
            "reason": "move lot after sale day",
        },
    )
    assert corrected.status_code == 200, corrected.text

    with _session_factory()() as db:
        stored = db.get(Sale, uuid.UUID(sale_id))
        assert stored is not None and D(str(stored.total_cost)) == D("200")  # 2 x A @100
        effective_cogs = ledger.effective_source_amount(
            db, source_type="SALE", source_id=uuid.UUID(sale_id), movement_kind="COGS"
        )
        assert effective_cogs == D("200")
    assert any(row.entry_date == day for row in _ledger_entries(ctx, source_type="SALE", source_id=sale_id))


def test_sale_void_at_early_morning_local(ctx):
    c = ctx["c"]
    day = today_local()
    _ensure_day(ctx)
    item = _new_item(ctx)
    _purchase_admin(ctx, item["item_id"], 3, 100, day)
    early = _local_at(day, 0, 15)
    now = datetime.now(SHOP_TIMEZONE) - timedelta(seconds=1)
    sale_when = min(early, now) if now.date() == day else early
    sale = _sale_at(ctx, item["item_id"], 300, sale_when, qty=1)
    assert sale.status_code == 200, sale.text
    sale_id = sale.json()["sale_id"]
    detail = c.get(f"{API}/sales/{sale_id}", headers=ctx["A"]).json()
    void = c.post(
        f"{API}/sales/{sale_id}/void",
        headers=ctx["A"],
        params={"reason": "early morning typo", "version": detail["version"], "admin_password": PASSWORD_ADMIN},
    )
    assert void.status_code == 200 and void.json()["status"] == "VOIDED", void.text
    rows = c.get(f"{API}/inventory/items/search", params={"q": item["item_code"]}, headers=ctx["C"]).json()
    assert D(str(rows[0]["stock"])) == D("3")
    assert {row.entry_date for row in _ledger_entries(ctx, source_type="SALE", source_id=sale_id)} == {day}
    void_rows = _ledger_entries(ctx, source_type="SALE_VOID", source_id=sale_id)
    assert void_rows and {row.entry_date for row in void_rows} == {day}


def test_purchase_cost_correction_recalculates_profit_at_early_morning(ctx):
    c = ctx["c"]
    day = date(2026, 9, 21)
    _ensure_business_day(ctx, day)
    item = _new_item(ctx)
    purchase = _purchase_admin(ctx, item["item_id"], 2, 100, day)
    sale = _sale_at(ctx, item["item_id"], 300, _local_at(day, 0, 15), qty=1)
    assert sale.status_code == 200, sale.text
    sale_id = sale.json()["sale_id"]
    assert D(str(sale.json()["total_cost"])) == D("100")

    corrected = c.post(
        f"{API}/purchases/correct-cost",
        headers=ctx["A"],
        params={"admin_password": PASSWORD_ADMIN},
        json={
            "purchase_line_id": purchase["line_id"],
            "version": purchase["version"],
            "unit_cost": "150",
            "reason": "supplier invoice correction",
        },
    )
    assert corrected.status_code == 200, corrected.text
    with _session_factory()() as db:
        stored = db.get(Sale, uuid.UUID(sale_id))
        assert stored is not None and D(str(stored.total_cost)) == D("150")
        assert ledger.effective_source_amount(
            db, source_type="SALE", source_id=uuid.UUID(sale_id), movement_kind="COGS"
        ) == D("150")
    assert all(row.entry_date == day for row in _ledger_entries(ctx, source_type="SALE", source_id=sale_id))


def test_credit_settlement_date_attribution_at_early_morning(ctx):
    c = ctx["c"]
    day = date(2026, 9, 22)
    _ensure_business_day(ctx, day)
    item = _new_item(ctx)
    _purchase_admin(ctx, item["item_id"], 1, 100, day)
    customer = c.post(
        f"{API}/customers",
        headers=ctx["A"],
        json={"name": f"TZ Settle {uuid.uuid4().hex[:5]}", "contact_no": "071" + uuid.uuid4().hex[:7].translate(str.maketrans("abcdef", "123456"))},
    )
    assert customer.status_code == 200, customer.text
    customer_id = customer.json()["customer_id"]
    sale = _sale_at(ctx, item["item_id"], 500, _local_at(day, 0, 15), qty=1, credit_sale=True, customer_id=customer_id)
    assert sale.status_code == 200, sale.text
    before = c.post(f"{API}/reports/sales-summary", headers=ctx["A"], json={"start": day.isoformat(), "end": day.isoformat()}).json()
    assert before["sales_total"]

    branch_id, _ = _admin_ids(ctx)
    with _session_factory()() as db:
        settlement = CreditSettlement(
            branch_id=branch_id,
            customer_id=uuid.UUID(customer_id),
            sale_id=uuid.UUID(sale.json()["sale_id"]),
            payment_method="CASH",
            amount=D("200.00"),
            settlement_datetime=_local_at(day, 2, 0),
            previous_outstanding=D("500.00"),
            remaining_outstanding=D("300.00"),
            proof_no=f"TZS-{uuid.uuid4().hex[:12]}",
            idempotency_key=uuid.uuid4().hex,
        )
        db.add(settlement)
        db.flush()
        post_ledger_entries(db, build_credit_settlement_movements(settlement))
        db.commit()
        settlement_id = str(settlement.id)

    rows = _ledger_entries(ctx, source_type="CREDIT_SETTLEMENT", source_id=settlement_id)
    assert {row.entry_date for row in rows} == {day}
    assert {(row.movement_kind, D(str(row.amount))) for row in rows} == {("CASH_IN", D("200")), ("DRAWER_IN", D("200"))}
    after = c.post(f"{API}/reports/sales-summary", headers=ctx["A"], json={"start": day.isoformat(), "end": day.isoformat()}).json()
    assert D(str(after["sales_total"])) == D(str(before["sales_total"]))
    opening, drawer = _opening_cash_and_drawer(ctx, day)
    assert _expected_cash(ctx, day) == opening + drawer + _reload_sim_drawer_net(ctx, day)


def test_warranty_damage_at_0445_local_deducts_stock_and_posts_loss(ctx, monkeypatch):
    c = ctx["c"]
    day = date(2026, 9, 23)
    item = _new_item(ctx)
    _purchase_admin(ctx, item["item_id"], 2, 100, day)
    r = c.put(
        f"{API}/items/{item['item_id']}/warranty-default",
        headers=ctx["A"],
        json={"warranty_type": "MONTHS", "duration_value": 6},
    )
    assert r.status_code == 200, r.text
    sale = _sale_at(ctx, item["item_id"], 300, _local_at(day, 0, 15), qty=1)
    assert sale.status_code == 200, sale.text
    warranty_id = sale.json()["warranty_ids"][0]
    claim_resp = c.post(
        f"{API}/warranty/claims",
        headers=ctx["A"],
        json={"item_id": item["item_id"], "product_warranty_id": warranty_id, "quantity": "1", "notes": "tz damage"},
    )
    assert claim_resp.status_code == 200, claim_resp.text
    claim_id = claim_resp.json()["claim_id"]
    claim = next(x for x in c.get(f"{API}/warranty/claims", headers=ctx["A"]).json() if x["claim_id"] == claim_id)

    fixed_utc = _local_at(day, 4, 45).astimezone(timezone.utc)

    class FrozenDateTime(datetime):
        @classmethod
        def now(cls, tz=None):
            if tz is None:
                return fixed_utc.astimezone(SHOP_TIMEZONE).replace(tzinfo=None)
            return fixed_utc.astimezone(tz)

    import app.models.common as common_module
    import app.services.stock_control as stock_control_module

    monkeypatch.setattr(common_module, "datetime", FrozenDateTime)
    monkeypatch.setattr(stock_control_module, "datetime", FrozenDateTime)

    damaged = c.post(
        f"{API}/warranty/claims/{claim_id}/damage",
        headers=ctx["A"],
        params={"admin_password": PASSWORD_ADMIN},
        json={"version": claim["version"], "notes": "early morning damage"},
    )
    assert damaged.status_code == 200, damaged.text
    rows = c.get(f"{API}/inventory/items/search", params={"q": item["item_code"]}, headers=ctx["C"]).json()
    assert D(str(rows[0]["stock"])) == D("0")  # 2 bought, 1 sold, 1 damaged

    with _session_factory()() as db:
        record = db.scalar(
            select(DamageLossRecord).where(
                DamageLossRecord.source_type == "WARRANTY_CLAIM",
                DamageLossRecord.source_id == uuid.UUID(claim_id),
            )
        )
        assert record is not None
        entries = db.scalars(
            select(LedgerEntry).where(
                LedgerEntry.source_type == "DAMAGE_LOSS",
                LedgerEntry.source_id == record.id,
            )
        ).all()
    assert len(entries) == 1
    assert entries[0].movement_kind == "LOSS" and entries[0].entry_date == day
    assert D(str(entries[0].amount)) == D("100.00")


def test_replay_is_blocked_when_non_purchase_positive_lineage_exists(ctx):
    c = ctx["c"]
    _ensure_day(ctx)
    item = _new_item(ctx)
    purchase = _purchase_admin(ctx, item["item_id"], 2, 100, today_local())
    sale = _sale(ctx, ctx["A"], item["item_id"], 300)
    assert sale.status_code == 200, sale.text
    sale_id = sale.json()["sale_id"]
    line_id = c.get(f"{API}/sales/{sale_id}", headers=ctx["A"]).json()["lines"][0]["sale_line_id"]
    ret = c.post(
        f"{API}/returns",
        headers=ctx["A"],
        json={
            "original_sale_id": sale_id,
            "lines": [{"sale_line_id": line_id, "quantity": "1", "condition": "GOOD"}],
            "return_charge": "0",
            "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert ret.status_code == 200, ret.text
    blocked = c.post(
        f"{API}/purchases/correct-date",
        headers=ctx["A"],
        params={"admin_password": PASSWORD_ADMIN},
        json={
            "purchase_line_id": purchase["line_id"],
            "version": purchase["version"],
            "line_date": (today_local() + timedelta(days=1)).isoformat(),
            "reason": "must not replay return lineage",
        },
    )
    assert blocked.status_code == 400
    assert "non-purchase" in blocked.text.lower()
