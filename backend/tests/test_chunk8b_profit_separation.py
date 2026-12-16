"""Chunk 8b — Profit Separation report regressions.

All tests run against isolated branches in lovely_tech_test15.
"""
from __future__ import annotations

import uuid
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal as D

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select, text

from app.api.deps import issue_session
from app.db.session import get_session_factory
from app.main import app
from app.models.inventory import FifoAllocation, StockMovement
from app.models.master import Branch, Role, User
from app.models.sales import Repair, Sale
from app.security.passwords import hash_password
from app.services import ledger_reports
from app.services.role_seed import seed_default_roles
from app.services.profit_separation import ProfitSeparationService, money
from tests.test_e2e_requirements import _db_available

pytestmark = pytest.mark.skipif(not _db_available(), reason="PostgreSQL is not reachable")

API = "/api/v1"
ADMIN_PASSWORD = "Chunk8bAdmin#2026"
CASHIER_PASSWORD = "Chunk8bCashier#2026"


def _tag() -> str:
    return uuid.uuid4().hex[:8].upper()


def _db():
    return get_session_factory()()


def _headers(db, user: User) -> dict:
    token, _expires = issue_session(db, user)
    db.commit()
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture
def b():
    db = _db()
    try:
        seed_default_roles(db)
        suffix = _tag()
        branch = Branch(code=f"CH8B_{suffix}", name=f"Chunk8b Branch {suffix}", is_active=True)
        db.add(branch)
        db.flush()
        admin_role = db.scalar(select(Role).where(Role.code == "ADMIN"))
        cashier_role = db.scalar(select(Role).where(Role.code == "CASHIER"))
        assert admin_role is not None and cashier_role is not None
        admin = User(
            username=f"ch8b_admin_{suffix.lower()}",
            password_hash=hash_password(ADMIN_PASSWORD),
            display_name="Chunk8b Admin",
            role_id=admin_role.id,
            branch_id=branch.id,
            is_active=True,
            must_change_password=False,
        )
        cashier = User(
            username=f"ch8b_cashier_{suffix.lower()}",
            password_hash=hash_password(CASHIER_PASSWORD),
            display_name="Chunk8b Cashier",
            role_id=cashier_role.id,
            branch_id=branch.id,
            is_active=True,
            must_change_password=False,
        )
        db.add_all([admin, cashier])
        # Unique high counter bases keep globally-unique document numbers
        # (invoice/repair/item/return) clear of older branches in the test DB.
        base = 10_000_000 + (int(suffix, 16) % 80_000_000)
        for prefix in ("ITEM", "INV", "REP", "RET", "REC", "WAR"):
            db.execute(
                text("INSERT INTO document_counters(prefix, branch_id, next_value) VALUES (:p, :b, :n)"),
                {"p": prefix, "b": branch.id, "n": base},
            )
        db.commit()
        return {
            "c": TestClient(app),
            "A": _headers(db, admin),
            "C": _headers(db, cashier),
            "branch_id": branch.id,
            "admin_id": admin.id,
            "cashier_id": cashier.id,
            "db": db,
        }
    finally:
        db.close()


def _today() -> date:
    from app.core.time import today_local
    return today_local()


def _now_local() -> datetime:
    from app.core.time import shop_now
    return shop_now()


def _local_noon(day: date) -> datetime:
    return datetime.combine(day, time(12, 0), tzinfo=timezone(timedelta(hours=5, minutes=30)))


def _category(ctx, **fields) -> dict:
    body = {"name": f"CH8B Cat {_tag()}"}
    body.update(fields)
    r = ctx["c"].post(f"{API}/items/categories", headers=ctx["A"], json=body)
    assert r.status_code == 200, r.text
    return r.json()


def _item(ctx, category_id: str, **fields) -> dict:
    body = {"description": f"CH8B Item {_tag()}", "category_id": category_id}
    body.update(fields)
    r = ctx["c"].post(f"{API}/items", headers=ctx["A"], json=body)
    assert r.status_code == 200, r.text
    return r.json()


def _purchase(ctx, item_id: str, qty, *, unit_cost, purchase_date=None, serial_numbers=None):
    line = {"item_id": item_id, "quantity": str(qty)}
    if serial_numbers is not None:
        line["serial_numbers"] = serial_numbers
    body = {
        "purchase_date": (purchase_date or _today()).isoformat(),
        "reference_no": f"CH8B-{_tag()}",
        "lines": [line],
        "idempotency_key": uuid.uuid4().hex,
    }
    r = ctx["c"].post(f"{API}/purchases", headers=ctx["A"], json=body)
    assert r.status_code == 200, r.text
    purchase_id = r.json()["purchase_id"]
    pending = [
        row for row in ctx["c"].get(f"{API}/purchases/pending-costs", headers=ctx["A"]).json()
        if row["purchase_id"] == purchase_id
    ]
    assert pending
    row = pending[0]
    done = ctx["c"].post(f"{API}/purchases/complete-cost", headers=ctx["A"], json={
        "purchase_id": purchase_id,
        "purchase_line_id": row["purchase_line_id"],
        "unit_cost": str(unit_cost),
        "version": row["version"],
        "purchase_version": row["purchase_version"],
    })
    assert done.status_code == 200, done.text
    return purchase_id


def _sale(ctx, lines: list[dict], *, sale_datetime: datetime | None = None):
    body = {
        "lines": lines,
        "payments": [{
            "method": "CASH",
            "amount": str(sum(D(str(x["unit_price"])) * D(str(x["quantity"])) for x in lines)),
        }],
        "sale_datetime": (sale_datetime or _now_local()).isoformat(),
        "idempotency_key": uuid.uuid4().hex,
    }
    return ctx["c"].post(f"{API}/sales", headers=ctx["A"], json=body)


def _sale_line(ctx, sale_id: str, index: int = 0) -> dict:
    r = ctx["c"].get(f"{API}/sales/{sale_id}", headers=ctx["A"])
    assert r.status_code == 200, r.text
    return r.json()["lines"][index]


def _available_unit(ctx, item_id: str) -> dict:
    r = ctx["c"].get(f"{API}/inventory/items/{item_id}/available-units", headers=ctx["A"])
    assert r.status_code == 200, r.text
    rows = r.json()
    assert rows
    return rows[0]


def _repair(ctx) -> str:
    r = ctx["c"].post(f"{API}/repairs", headers=ctx["A"], json={
        "device_brand": "Chunk8b",
        "model": "Device",
        "customer_name": "Chunk8b Customer",
        "contact_no": "0771234567",
        "reported_fault": "Test",
        "idempotency_key": uuid.uuid4().hex,
    })
    assert r.status_code == 200, r.text
    return r.json()["repair_id"]


def _repair_detail(ctx, repair_id: str) -> dict:
    r = ctx["c"].get(f"{API}/repairs/{repair_id}", headers=ctx["A"])
    assert r.status_code == 200, r.text
    return r.json()


def _set_status(ctx, repair_id: str, status: str) -> None:
    version = _repair_detail(ctx, repair_id)["version"]
    r = ctx["c"].post(f"{API}/repairs/{repair_id}/status", headers=ctx["A"], json={
        "status": status,
        "version": version,
    })
    assert r.status_code == 200, r.text


def _add_part(ctx, repair_id: str, item_id: str, quantity="1"):
    r = ctx["c"].post(f"{API}/repairs/{repair_id}/part", headers=ctx["A"], json={
        "item_id": item_id,
        "quantity": str(quantity),
        "charge_amount": "0",
    })
    assert r.status_code == 200, r.text
    return r.json()


def _add_consumable(ctx, repair_id: str, item_id: str, quantity="1"):
    r = ctx["c"].post(f"{API}/repairs/{repair_id}/consumable", headers=ctx["A"], json={
        "item_id": item_id,
        "quantity": str(quantity),
    })
    assert r.status_code == 200, r.text
    return r.json()


def _finalize_repair(ctx, repair_id: str, final_amount, hand_over_date: date):
    r = ctx["c"].post(f"{API}/repairs/{repair_id}/finalize", headers=ctx["A"], json={
        "version": _repair_detail(ctx, repair_id)["version"],
        "final_amount": str(final_amount),
        "labour_amount": str(final_amount),
        "hand_over_date": hand_over_date.isoformat(),
    })
    assert r.status_code == 200, r.text


def _deliver_repair(ctx, repair_id: str):
    for status in ("CHECKING", "REPAIRING", "READY"):
        _set_status(ctx, repair_id, status)
    r = ctx["c"].post(
        f"{API}/repairs/{repair_id}/deliver?version={_repair_detail(ctx, repair_id)['version']}",
        headers=ctx["A"],
        json={},
    )
    assert r.status_code == 200, r.text


def _report(ctx, date_from, date_to, headers=None):
    return ctx["c"].post(
        f"{API}/reports/profit-separation",
        headers=headers or ctx["A"],
        json={
            "date_from": date_from.isoformat() if isinstance(date_from, date) else date_from,
            "date_to": date_to.isoformat() if isinstance(date_to, date) else date_to,
        },
    )


def _damage(ctx, item_id: str, quantity="1"):
    return ctx["c"].post(
        f"{API}/stock-control/damage-loss",
        params={"admin_password": ADMIN_PASSWORD},
        headers=ctx["A"],
        json={
            "item_id": item_id,
            "quantity": str(quantity),
            "reason": "chunk8b damage",
            "loss_type": "DAMAGE",
            "idempotency_key": uuid.uuid4().hex,
        },
    )


def _void(ctx, sale_id: str, reason="test void"):
    detail = ctx["c"].get(f"{API}/sales/{sale_id}", headers=ctx["A"])
    assert detail.status_code == 200, detail.text
    return ctx["c"].post(
        f"{API}/sales/{sale_id}/void",
        params={
            "reason": reason,
            "version": detail.json()["version"],
            "admin_password": ADMIN_PASSWORD,
        },
        headers=ctx["A"],
    )


def _return(ctx, sale_id: str, sale_line_id: str, condition="GOOD", quantity="1", return_charge="0"):
    return ctx["c"].post(f"{API}/returns", headers=ctx["A"], json={
        "original_sale_id": sale_id,
        "lines": [{
            "sale_line_id": sale_line_id,
            "quantity": str(quantity),
            "condition": condition,
        }],
        "return_charge": str(return_charge),
        "reason": "chunk8b return",
        "idempotency_key": uuid.uuid4().hex,
    })


def _assert_zero(report: dict):
    assert report["accessories"] == {
        "revenue": "0.00", "cost": "0.00", "profit": "0.00", "line_count": 0,
    }
    assert report["phones"] == {
        "revenue": "0.00", "cost": "0.00", "profit": "0.00", "line_count": 0,
    }
    assert report["repair"] == {
        "revenue": "0.00", "parts_cost": "0.00", "consumables_cost": "0.00",
        "profit": "0.00", "repair_count": 0,
    }
    assert report["consumables"] == {"cost": "0.00", "attach_count": 0}
    assert report["damage_loss"] == {"cost": "0.00", "record_count": 0}
    assert report["total"] == {"revenue": "0.00", "cost": "0.00", "profit": "0.00"}


# ---------------------------------------------------------------------------
# Auth / validation / empty states
# ---------------------------------------------------------------------------
def test_profit_separation_admin_only_and_validation(b):  # noqa: F811
    today = _today()
    cashier = _report(b, today, today, headers=b["C"])
    assert cashier.status_code == 403, cashier.text

    assert _report(b, "", "").status_code == 400
    assert _report(b, None, today).status_code == 400
    assert _report(b, today, None).status_code == 400
    assert _report(b, today, today - timedelta(days=1)).status_code == 400

    ok = _report(b, today, today)
    assert ok.status_code == 200, ok.text
    body = ok.json()
    assert body["date_from"] == today.isoformat()
    assert body["date_to"] == today.isoformat()
    assert isinstance(body["accessories"]["revenue"], str)
    assert isinstance(body["total"]["profit"], str)


def test_empty_range_returns_all_zeros(b):  # noqa: F811
    r = _report(b, date(2050, 1, 1), date(2050, 1, 31))
    assert r.status_code == 200, r.text
    _assert_zero(r.json())


# ---------------------------------------------------------------------------
# Integrated sections + reconciliation with the ledger
# ---------------------------------------------------------------------------
def test_all_sections_total_and_ledger_reconciliation(b):  # noqa: F811
    ctx = b
    today = _today()
    cat = _category(ctx)
    target = _now_local()

    accessory = _item(ctx, cat["id"], item_kind="POS", tracking_method="QUANTITY_FIFO")
    _purchase(ctx, accessory["item_id"], 10, unit_cost="100", purchase_date=today)
    sale_acc = _sale(ctx, [{
        "item_id": accessory["item_id"], "quantity": "3", "unit_price": "200",
    }], sale_datetime=target)
    assert sale_acc.status_code == 200, sale_acc.text

    imei = "35" + str(uuid.uuid4().int)[:13]
    phone = _item(ctx, cat["id"], item_kind="POS", tracking_method="IMEI")
    _purchase(ctx, phone["item_id"], 1, unit_cost="1000", purchase_date=today, serial_numbers=[imei])
    unit = _available_unit(ctx, phone["item_id"])
    sale_phone = _sale(ctx, [{
        "item_id": phone["item_id"], "quantity": "1", "unit_price": "1500",
        "serialized_unit_id": unit["unit_id"],
    }], sale_datetime=target)
    assert sale_phone.status_code == 200, sale_phone.text

    part = _item(ctx, cat["id"], item_kind="REPAIR", tracking_method="QUANTITY_FIFO")
    _purchase(ctx, part["item_id"], 5, unit_cost="50", purchase_date=today)
    consumable = _item(ctx, cat["id"], item_kind="CONSUMABLE", tracking_method="QUANTITY_FIFO")
    _purchase(ctx, consumable["item_id"], 5, unit_cost="20", purchase_date=today)
    repair_id = _repair(ctx)
    _add_part(ctx, repair_id, part["item_id"], "2")
    _add_consumable(ctx, repair_id, consumable["item_id"], "3")
    _finalize_repair(ctx, repair_id, "500", today)
    _deliver_repair(ctx, repair_id)

    damaged_item = _item(ctx, cat["id"], item_kind="POS", tracking_method="QUANTITY_FIFO")
    _purchase(ctx, damaged_item["item_id"], 2, unit_cost="40", purchase_date=today)
    damage = _damage(ctx, damaged_item["item_id"], "1")
    assert damage.status_code == 200, damage.text

    r = _report(ctx, today, today)
    assert r.status_code == 200, r.text
    body = r.json()

    assert body["accessories"] == {
        "revenue": "600.00", "cost": "300.00", "profit": "300.00", "line_count": 1,
    }
    assert body["phones"] == {
        "revenue": "1500.00", "cost": "1000.00", "profit": "500.00", "line_count": 1,
    }
    assert body["repair"] == {
        "revenue": "500.00", "parts_cost": "100.00", "consumables_cost": "60.00",
        "profit": "340.00", "repair_count": 1,
    }
    assert body["consumables"] == {"cost": "60.00", "attach_count": 1}
    assert body["damage_loss"] == {"cost": "40.00", "record_count": 1}
    assert body["total"] == {"revenue": "2600.00", "cost": "1500.00", "profit": "1100.00"}
    assert D(body["total"]["profit"]) == D(body["total"]["revenue"]) - D(body["total"]["cost"])

    # Reconciliation against the append-only ledger summary for this isolated branch.
    summary = ledger_reports.build_summary(
        ctx["db"], branch_id=ctx["branch_id"], date_from=today, date_to=today
    )
    assert money(summary.profit.amount) == D(body["total"]["profit"])


def test_mixed_sale_splits_by_line(b):  # noqa: F811
    ctx = b
    today = _today()
    cat = _category(ctx)
    accessory = _item(ctx, cat["id"], item_kind="POS", tracking_method="QUANTITY_FIFO")
    _purchase(ctx, accessory["item_id"], 1, unit_cost="100", purchase_date=today)
    imei = "35" + str(uuid.uuid4().int)[:13]
    phone = _item(ctx, cat["id"], item_kind="POS", tracking_method="IMEI")
    _purchase(ctx, phone["item_id"], 1, unit_cost="1000", purchase_date=today, serial_numbers=[imei])
    unit = _available_unit(ctx, phone["item_id"])
    sale = _sale(ctx, [
        {"item_id": accessory["item_id"], "quantity": "1", "unit_price": "200"},
        {
            "item_id": phone["item_id"], "quantity": "1", "unit_price": "1500",
            "serialized_unit_id": unit["unit_id"],
        },
    ])
    assert sale.status_code == 200, sale.text

    body = _report(ctx, today, today).json()
    assert body["accessories"] == {
        "revenue": "200.00", "cost": "100.00", "profit": "100.00", "line_count": 1,
    }
    assert body["phones"] == {
        "revenue": "1500.00", "cost": "1000.00", "profit": "500.00", "line_count": 1,
    }
    assert body["total"] == {"revenue": "1700.00", "cost": "1100.00", "profit": "600.00"}


def test_good_return_reduces_section_revenue_and_cogs_with_charge(b):  # noqa: F811
    ctx = b
    today = _today()
    cat = _category(ctx)
    item = _item(ctx, cat["id"], item_kind="POS", tracking_method="QUANTITY_FIFO")
    _purchase(ctx, item["item_id"], 1, unit_cost="100", purchase_date=today)
    sale = _sale(ctx, [{"item_id": item["item_id"], "quantity": "1", "unit_price": "300"}])
    assert sale.status_code == 200, sale.text
    line = _sale_line(ctx, sale.json()["sale_id"])
    ret = _return(ctx, sale.json()["sale_id"], line["sale_line_id"], "GOOD", "1", "10")
    assert ret.status_code == 200, ret.text

    body = _report(ctx, today, today).json()
    # Sold 300, refunded line 300, kept 10 return charge; cost reversed 100.
    assert body["accessories"] == {
        "revenue": "10.00", "cost": "0.00", "profit": "10.00", "line_count": 1,
    }
    assert body["damage_loss"] == {"cost": "0.00", "record_count": 0}
    assert body["total"] == {"revenue": "10.00", "cost": "0.00", "profit": "10.00"}

    summary = ledger_reports.build_summary(
        ctx["db"], branch_id=ctx["branch_id"], date_from=today, date_to=today
    )
    assert money(summary.profit.amount) == D(body["total"]["profit"])


def test_damaged_return_reverses_revenue_and_books_damage_loss(b):  # noqa: F811
    ctx = b
    today = _today()
    cat = _category(ctx)
    item = _item(ctx, cat["id"], item_kind="POS", tracking_method="QUANTITY_FIFO")
    _purchase(ctx, item["item_id"], 1, unit_cost="100", purchase_date=today)
    sale = _sale(ctx, [{"item_id": item["item_id"], "quantity": "1", "unit_price": "300"}])
    assert sale.status_code == 200, sale.text
    line = _sale_line(ctx, sale.json()["sale_id"])
    ret = _return(ctx, sale.json()["sale_id"], line["sale_line_id"], "DAMAGED", "1", "0")
    assert ret.status_code == 200, ret.text

    body = _report(ctx, today, today).json()
    assert body["accessories"] == {
        "revenue": "0.00", "cost": "0.00", "profit": "0.00", "line_count": 1,
    }
    assert body["damage_loss"] == {"cost": "100.00", "record_count": 1}
    assert body["total"] == {"revenue": "0.00", "cost": "100.00", "profit": "-100.00"}

    summary = ledger_reports.build_summary(
        ctx["db"], branch_id=ctx["branch_id"], date_from=today, date_to=today
    )
    assert money(summary.profit.amount) == D(body["total"]["profit"])


def test_void_sale_excluded_from_all_totals(b):  # noqa: F811
    ctx = b
    today = _today()
    cat = _category(ctx)
    item = _item(ctx, cat["id"], item_kind="POS", tracking_method="QUANTITY_FIFO")
    _purchase(ctx, item["item_id"], 1, unit_cost="100", purchase_date=today)
    sale = _sale(ctx, [{"item_id": item["item_id"], "quantity": "1", "unit_price": "300"}])
    assert sale.status_code == 200, sale.text
    voided = _void(ctx, sale.json()["sale_id"])
    assert voided.status_code == 200, voided.text

    body = _report(ctx, today, today).json()
    _assert_zero(body)


def test_undelivered_and_cancelled_repairs_excluded(b):  # noqa: F811
    ctx = b
    today = _today()
    cat = _category(ctx)
    part = _item(ctx, cat["id"], item_kind="REPAIR", tracking_method="QUANTITY_FIFO")
    _purchase(ctx, part["item_id"], 3, unit_cost="50", purchase_date=today)

    undelivered = _repair(ctx)
    _add_part(ctx, undelivered, part["item_id"], "1")
    _finalize_repair(ctx, undelivered, "500", today)

    cancelled = _repair(ctx)
    _add_part(ctx, cancelled, part["item_id"], "1")
    version = _repair_detail(ctx, cancelled)["version"]
    cancel = ctx["c"].post(f"{API}/repairs/{cancelled}/cancel", headers=ctx["A"], json={
        "version": version,
        "reason": "customer cancelled",
    })
    assert cancel.status_code == 200, cancel.text

    body = _report(ctx, today, today).json()
    _assert_zero(body)


def test_date_range_filters_sales_repairs_and_returns(b):  # noqa: F811
    ctx = b
    day_a = date(2024, 5, 10)
    day_b = date(2024, 5, 20)
    cat = _category(ctx)
    item = _item(ctx, cat["id"], item_kind="POS", tracking_method="QUANTITY_FIFO")
    _purchase(ctx, item["item_id"], 2, unit_cost="100", purchase_date=date(2024, 5, 1))

    sale_a = _sale(ctx, [{"item_id": item["item_id"], "quantity": "1", "unit_price": "200"}],
                   sale_datetime=_local_noon(day_a))
    sale_b = _sale(ctx, [{"item_id": item["item_id"], "quantity": "1", "unit_price": "300"}],
                   sale_datetime=_local_noon(day_b))
    assert sale_a.status_code == 200 and sale_b.status_code == 200

    part = _item(ctx, cat["id"], item_kind="REPAIR", tracking_method="QUANTITY_FIFO")
    _purchase(ctx, part["item_id"], 1, unit_cost="50", purchase_date=date(2024, 5, 1))
    repair_id = _repair(ctx)
    _add_part(ctx, repair_id, part["item_id"], "1")
    _finalize_repair(ctx, repair_id, "400", day_a)
    _deliver_repair(ctx, repair_id)

    body_a = _report(ctx, day_a, day_a).json()
    assert body_a["accessories"] == {
        "revenue": "200.00", "cost": "100.00", "profit": "100.00", "line_count": 1,
    }
    assert body_a["repair"] == {
        "revenue": "400.00", "parts_cost": "50.00", "consumables_cost": "0.00",
        "profit": "350.00", "repair_count": 1,
    }

    body_b = _report(ctx, day_b, day_b).json()
    assert body_b["accessories"] == {
        "revenue": "300.00", "cost": "100.00", "profit": "200.00", "line_count": 1,
    }
    assert body_b["repair"] == {
        "revenue": "0.00", "parts_cost": "0.00", "consumables_cost": "0.00",
        "profit": "0.00", "repair_count": 0,
    }

    body_out = _report(ctx, date(2024, 6, 1), date(2024, 6, 30)).json()
    _assert_zero(body_out)


def test_consumables_are_informational_and_do_not_double_count(b):  # noqa: F811
    ctx = b
    today = _today()
    cat = _category(ctx)
    part = _item(ctx, cat["id"], item_kind="REPAIR", tracking_method="QUANTITY_FIFO")
    _purchase(ctx, part["item_id"], 1, unit_cost="100", purchase_date=today)
    consumable = _item(ctx, cat["id"], item_kind="CONSUMABLE", tracking_method="QUANTITY_FIFO")
    _purchase(ctx, consumable["item_id"], 1, unit_cost="60", purchase_date=today)
    repair_id = _repair(ctx)
    _add_part(ctx, repair_id, part["item_id"], "1")
    _add_consumable(ctx, repair_id, consumable["item_id"], "1")
    _finalize_repair(ctx, repair_id, "300", today)
    _deliver_repair(ctx, repair_id)

    body = _report(ctx, today, today).json()
    assert body["repair"]["consumables_cost"] == "60.00"
    assert body["consumables"]["cost"] == "60.00"
    assert body["repair"]["profit"] == "140.00"  # 300 - 100 - 60
    assert body["total"]["cost"] == "160.00"     # 100 + 60 once
    assert body["total"]["profit"] == "140.00"
    assert body["total"]["revenue"] == "300.00"


def test_report_is_read_only_and_does_not_write_ledger_or_audit(b):  # noqa: F811
    ctx = b
    today = _today()
    cat = _category(ctx)
    item = _item(ctx, cat["id"], item_kind="POS", tracking_method="QUANTITY_FIFO")
    _purchase(ctx, item["item_id"], 1, unit_cost="10", purchase_date=today)
    _sale(ctx, [{"item_id": item["item_id"], "quantity": "1", "unit_price": "20"}])

    db = ctx["db"]
    from app.models.ledger import LedgerEntry
    from sqlalchemy import func
    before_ledger = db.scalar(select(func.count(LedgerEntry.id)))
    before_sales = db.scalar(select(func.count(Sale.id)))
    before_repairs = db.scalar(select(func.count(Repair.id)))
    before_movements = db.scalar(select(func.count(StockMovement.id)))
    before_alloc = db.scalar(select(func.count(FifoAllocation.id)))

    r = _report(ctx, today, today)
    assert r.status_code == 200, r.text

    db.expire_all()
    assert db.scalar(select(func.count(LedgerEntry.id))) == before_ledger
    assert db.scalar(select(func.count(Sale.id))) == before_sales
    assert db.scalar(select(func.count(Repair.id))) == before_repairs
    assert db.scalar(select(func.count(StockMovement.id))) == before_movements
    assert db.scalar(select(func.count(FifoAllocation.id))) == before_alloc


def test_empty_string_and_reverse_range_validation(b):  # noqa: F811
    today = _today()
    assert _report(b, "", "").status_code == 400
    missing = b["c"].post(f"{API}/reports/profit-separation", headers=b["A"], json={})
    assert missing.status_code == 400
    assert _report(b, today, today - timedelta(days=5)).status_code == 400
