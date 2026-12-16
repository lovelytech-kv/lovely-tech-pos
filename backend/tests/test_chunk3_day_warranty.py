"""Chunk 3 regression tests: Day/Cash integrity (D-04, D-05) and warranty
lifecycle bugs (W-01..W-04).  All tests use lovely_tech_test15 via the shared
root test-database guard; no historical data is deleted.
"""
from __future__ import annotations

import importlib.util
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal as D
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, func, select, text
from sqlalchemy.orm import Session

from app.core.config import settings
from app.db.session import get_session_factory
from app.main import app
from app.models.finance import DaySession, ReloadEntry
from app.models.inventory import DamageLossRecord, FifoAllocation, PurchaseLot, SerializedUnit, StockMovement, WarrantyHolding
from app.models.ledger import LedgerEntry
from app.models.master import Branch, Item, ItemType, User
from app.models.sales import SaleLine
from app.models.warranty import ProductWarranty, WarrantyClaim
from app.services.day_finance import DayFinanceError, DayFinanceService
from app.services.warranty import WarrantyService, WarrantyValidationError
from tests.test_e2e_requirements import (  # noqa: F401
    PASSWORD_ADMIN,
    _db_available,
    _ensure_day,
    _new_item,
    _purchase,
    _sale,
    ctx,
)

pytestmark = pytest.mark.skipif(not _db_available(), reason="PostgreSQL is not reachable")
API = "/api/v1"
engine = create_engine(settings.database_url)
MIGRATION = Path(__file__).parents[1] / "alembic" / "versions" / "0065_day_session_unique.py"


def _session_factory():
    return get_session_factory()


def _load_migration():
    spec = importlib.util.spec_from_file_location("chunk3_migration_0065", MIGRATION)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _admin_identity(ctx):
    with _session_factory()() as db:
        user = db.scalar(select(User).where(User.username == ctx["admin_user"]))
        assert user is not None
        return user.branch_id, user.id


def _unique_business_date(branch_id, *, minimum_year: int = 2200) -> date:
    """Pick a future calendar date with no day_session for this branch."""
    import random
    with _session_factory()() as db:
        for _ in range(200):
            candidate = date(
                random.randint(minimum_year, 9000),
                random.randint(1, 12),
                random.randint(1, 28),
            )
            exists = db.scalar(
                select(DaySession.id).where(
                    DaySession.branch_id == branch_id,
                    DaySession.business_date == candidate,
                )
            )
            if exists is None:
                return candidate
    raise AssertionError("Could not find a free business date")


def _create_day(branch_id, user_id, *, status: str = "OPEN") -> uuid.UUID:
    business_date = _unique_business_date(branch_id)
    with _session_factory()() as db:
        row = DaySession(
            branch_id=branch_id,
            business_date=business_date,
            started_at=datetime.now(timezone.utc),
            started_by=user_id,
            status=status,
            opening_cash=D("1000"),
            opening_denominations={"1000": 1},
        )
        db.add(row)
        db.commit()
        return row.id


def _other_branch() -> uuid.UUID:
    with _session_factory()() as db:
        branch = Branch(code=f"C3B-{uuid.uuid4().hex[:8].upper()}", name="Chunk3 Other Branch")
        db.add(branch)
        db.commit()
        return branch.id


def _stock(ctx, item):
    r = ctx["c"].get(f"{API}/inventory/items/search?q={item['item_code']}", headers=ctx["C"])
    assert r.status_code == 200, r.text
    rows = [x for x in r.json() if str(x.get("item_id")) == str(item["item_id"])]
    assert rows, r.text
    return rows[0]


def _warranty_item_sale(ctx, *, purchase_qty=5, cost=100, sale_qty=1, price=300):
    """Purchase an item, set a 6-month warranty default and sell it."""
    item = _new_item(ctx)
    _purchase(ctx, item["item_id"], purchase_qty, cost)
    r = ctx["c"].put(
        f"{API}/items/{item['item_id']}/warranty-default",
        headers=ctx["A"],
        json={"warranty_type": "MONTHS", "duration_value": 6},
    )
    assert r.status_code == 200, r.text
    sale = _sale(ctx, ctx["C"], item["item_id"], price, qty=sale_qty)
    assert sale.status_code == 200, sale.text
    warranty_ids = sale.json()["warranty_ids"]
    assert len(warranty_ids) == 1
    return item, warranty_ids[0]


def _create_claim(ctx, item_id, warranty_id=None, quantity="1"):
    body = {"item_id": item_id, "quantity": quantity, "notes": "chunk3"}
    if warranty_id is not None:
        body["product_warranty_id"] = warranty_id
    r = ctx["c"].post(f"{API}/warranty/claims", headers=ctx["A"], json=body)
    assert r.status_code == 200, r.text
    return r.json()["claim_id"]


def _claim_version(ctx, claim_id):
    rows = ctx["c"].get(f"{API}/warranty/claims", headers=ctx["A"]).json()
    return next(x["version"] for x in rows if x["claim_id"] == claim_id)


def _approve_supplier(ctx, claim_id):
    r = ctx["c"].post(
        f"{API}/warranty/claims/{claim_id}/supplier",
        headers=ctx["A"],
        json={"supplier_process": "SUPPLIER_WARRANTY_CLAIM", "version": _claim_version(ctx, claim_id)},
    )
    assert r.status_code == 200, r.text
    return _claim_version(ctx, claim_id)


def _buy_serialized(ctx, item, serial: str, cost: int):
    c = ctx["c"]
    r = c.post(f"{API}/purchases", headers=ctx["C"], json={
        "purchase_date": date.today().isoformat(),
        "reference_no": f"C3PH-{uuid.uuid4().hex[:6]}",
        "lines": [{"item_id": item["item_id"], "quantity": "1", "serial_numbers": [serial]}],
        "idempotency_key": uuid.uuid4().hex,
    })
    assert r.status_code == 200, r.text
    pid = r.json()["purchase_id"]
    pending = [x for x in c.get(f"{API}/purchases/pending-costs", headers=ctx["A"]).json() if x["purchase_id"] == pid]
    assert pending
    line = pending[0]
    done = c.post(f"{API}/purchases/complete-cost", headers=ctx["A"], json={
        "purchase_id": pid,
        "purchase_line_id": line["purchase_line_id"],
        "unit_cost": str(cost),
        "version": line["version"],
        "purchase_version": line["purchase_version"],
    })
    assert done.status_code == 200, done.text
    units = c.get(f"{API}/inventory/serialized/search", headers=ctx["C"], params={"q": serial, "item_id": item["item_id"]}).json()
    assert len(units) == 1
    return units[0]["serialized_unit_id"]


# ---------------------------------------------------------------------------
# D-04: Day reload branch ownership
# ---------------------------------------------------------------------------
def test_d04_reload_same_branch_allowed(ctx):
    branch_id, user_id = _admin_identity(ctx)
    day_id = _create_day(branch_id, user_id)
    r = ctx["c"].post(f"{API}/day/reload", headers=ctx["A"], json={
        "day_session_id": str(day_id), "provider": "Dialog", "amount": "500",
    })
    assert r.status_code == 200, r.text
    assert D(str(r.json()["amount"])) == D("500")


def test_d04_reload_other_branch_rejected(ctx):
    branch_id, user_id = _admin_identity(ctx)
    other_branch = _other_branch()
    other_day = _create_day(other_branch, user_id)
    r = ctx["c"].post(f"{API}/day/reload", headers=ctx["A"], json={
        "day_session_id": str(other_day), "provider": "Dialog", "amount": "500",
    })
    assert r.status_code in (403, 404), r.text
    with _session_factory()() as db:
        assert db.scalar(select(ReloadEntry.id).where(ReloadEntry.day_session_id == other_day)) is None


def test_d04_reload_closed_day_rejected(ctx):
    branch_id, user_id = _admin_identity(ctx)
    day_id = _create_day(branch_id, user_id, status="CLOSED")
    r = ctx["c"].post(f"{API}/day/reload", headers=ctx["A"], json={
        "day_session_id": str(day_id), "provider": "Dialog", "amount": "500",
    })
    assert r.status_code in (400, 409), r.text


def test_d04_reload_duplicate_still_blocked(ctx):
    branch_id, user_id = _admin_identity(ctx)
    day_id = _create_day(branch_id, user_id)
    body = {"day_session_id": str(day_id), "provider": "Dialog", "amount": "500"}
    first = ctx["c"].post(f"{API}/day/reload", headers=ctx["A"], json=body)
    assert first.status_code == 200, first.text
    second = ctx["c"].post(f"{API}/day/reload", headers=ctx["A"], json=body)
    assert second.status_code in (400, 409), second.text
    assert "reload" in second.text.lower()


def test_d04_service_direct_wrong_branch_rejected(ctx):
    branch_id, user_id = _admin_identity(ctx)
    other_branch = _other_branch()
    day_id = _create_day(branch_id, user_id)
    with _session_factory()() as db:
        with pytest.raises(DayFinanceError, match="belong"):
            DayFinanceService(db).add_reload(
                day_session_id=day_id, user_id=user_id, provider="Dialog",
                amount=D("100"), branch_id=other_branch,
            )
        db.rollback()
        assert db.scalar(select(ReloadEntry.id).where(ReloadEntry.day_session_id == day_id)) is None


# ---------------------------------------------------------------------------
# D-05: Concurrent Day Start duplicate protection
# ---------------------------------------------------------------------------
def test_d05_day_session_unique_constraint_exists():
    with engine.connect() as conn:
        names = [
            row[0] for row in conn.execute(text(
                "SELECT conname FROM pg_constraint "
                "WHERE conrelid = 'day_sessions'::regclass AND contype = 'u'"
            )).all()
        ]
    assert "uq_day_sessions_branch_date" in names


def test_d05_parallel_day_start_only_one_succeeds(ctx):
    branch_id, _user_id = _admin_identity(ctx)
    business_date = _unique_business_date(branch_id)
    barrier = threading.Barrier(2)

    def start():
        client = TestClient(app)
        barrier.wait(timeout=10)
        return client.post(f"{API}/day/start", headers=ctx["C"], json={
            "business_date": business_date.isoformat(),
            "opening_cash": "1000",
            "denominations": {"1000": 1},
        })

    with ThreadPoolExecutor(max_workers=2) as pool:
        responses = list(pool.map(lambda _: start(), range(2)))
    codes = sorted(r.status_code for r in responses)
    assert codes == [200, 409], [(r.status_code, r.text) for r in responses]
    with _session_factory()() as db:
        rows = db.scalars(select(DaySession).where(
            DaySession.branch_id == branch_id,
            DaySession.business_date == business_date,
        )).all()
        assert len(rows) == 1


def test_d05_day_reopen_works_with_unique_constraint(ctx):
    branch_id, user_id = _admin_identity(ctx)
    day_id = _create_day(branch_id, user_id, status="CLOSED")
    with _session_factory()() as db:
        row = DayFinanceService(db).reopen_closed_day(
            branch_id=branch_id,
            business_date=db.get(DaySession, day_id).business_date,
            user_id=user_id,
        )
        db.commit()
        assert row.id == day_id and row.status == "OPEN"


def test_d05_migration_detects_duplicates_without_deleting_data():
    module = _load_migration()
    with engine.connect() as conn:
        # Clean DB: current test database has no duplicate day sessions.
        assert module.find_duplicate_day_sessions(conn) == []
        module._raise_for_duplicates([])
        conn.rollback()

        trans = conn.begin()
        try:
            conn.execute(text("ALTER TABLE day_sessions DROP CONSTRAINT IF EXISTS uq_day_sessions_branch_date"))
            branch_id, user_id = conn.execute(text(
                "SELECT branch_id, id FROM users WHERE is_active = true LIMIT 1"
            )).one()
            dup_date = date(9998, 12, 31)
            id1, id2 = uuid.uuid4(), uuid.uuid4()
            now = datetime.now(timezone.utc)
            for row_id in (id1, id2):
                conn.execute(text(
                    "INSERT INTO day_sessions "
                    "(id, branch_id, business_date, started_at, started_by, status, opening_cash, version, created_at, updated_at) "
                    "VALUES (:id, :branch_id, :business_date, :started_at, :started_by, 'CLOSED', 0, 1, :now, :now)"
                ), {
                    "id": row_id, "branch_id": branch_id, "business_date": dup_date,
                    "started_at": now, "started_by": user_id, "now": now,
                })
            duplicates = module.find_duplicate_day_sessions(conn)
            match = [
                d for d in duplicates
                if d["branch_id"] == str(branch_id) and d["business_date"] == dup_date.isoformat()
            ]
            assert len(match) == 1
            assert str(id1) in match[0]["day_session_ids"]
            assert str(id2) in match[0]["day_session_ids"]
            with pytest.raises(RuntimeError) as exc:
                module._raise_for_duplicates(duplicates)
            assert str(id1) in str(exc.value) and str(id2) in str(exc.value)
            assert "No data was deleted" in str(exc.value)
            # Both rows still exist (nothing deleted by detection).
            count = conn.execute(text(
                "SELECT COUNT(*) FROM day_sessions WHERE id IN (:a, :b)"
            ), {"a": id1, "b": id2}).scalar()
            assert count == 2
        finally:
            trans.rollback()
    with engine.connect() as conn:
        names = [r[0] for r in conn.execute(text(
            "SELECT conname FROM pg_constraint WHERE conrelid = 'day_sessions'::regclass AND contype = 'u'"
        )).all()]
        assert "uq_day_sessions_branch_date" in names


# ---------------------------------------------------------------------------
# W-01: Warranty claim item + warranty record match
# ---------------------------------------------------------------------------
def test_w01_matching_warranty_and_item_allowed(ctx):
    _ensure_day(ctx)
    item, warranty_id = _warranty_item_sale(ctx)
    r = ctx["c"].post(f"{API}/warranty/claims", headers=ctx["A"], json={
        "item_id": item["item_id"], "product_warranty_id": warranty_id,
        "quantity": "1", "notes": "matching item",
    })
    assert r.status_code == 200, r.text


def test_w01_warranty_and_non_matching_item_rejected(ctx):
    _ensure_day(ctx)
    _item, warranty_id = _warranty_item_sale(ctx)
    other_item = _new_item(ctx)
    r = ctx["c"].post(f"{API}/warranty/claims", headers=ctx["A"], json={
        "item_id": other_item["item_id"], "product_warranty_id": warranty_id,
        "quantity": "1", "notes": "wrong item",
    })
    assert r.status_code == 400, r.text
    assert "match" in r.text.lower()


def test_w01_manual_warranty_path_allowed_with_valid_registration(ctx):
    _ensure_day(ctx)
    item = _new_item(ctx)
    reg = ctx["c"].post(f"{API}/warranty/manual-registration", headers=ctx["A"], json={
        "reference_no": f"MW-{uuid.uuid4().hex[:8]}",
        "customer_name": "Manual Customer",
        "item_description": item["description"],
        "start_date": date.today().isoformat(),
        "expiry_date": (date.today() + timedelta(days=60)).isoformat(),
        "warranty_type": "CUSTOM",
    })
    assert reg.status_code == 200, reg.text
    claim = ctx["c"].post(f"{API}/warranty/claims", headers=ctx["A"], json={
        "item_id": item["item_id"],
        "product_warranty_id": reg.json()["warranty_id"],
        "quantity": "1",
        "notes": "manual warranty claim",
    })
    assert claim.status_code == 200, claim.text


def test_w01_duplicate_open_claim_on_same_warranty_rejected(ctx):
    _ensure_day(ctx)
    item, warranty_id = _warranty_item_sale(ctx)
    first = ctx["c"].post(f"{API}/warranty/claims", headers=ctx["A"], json={
        "item_id": item["item_id"], "product_warranty_id": warranty_id, "quantity": "1",
    })
    assert first.status_code == 200, first.text
    second = ctx["c"].post(f"{API}/warranty/claims", headers=ctx["A"], json={
        "item_id": item["item_id"], "product_warranty_id": warranty_id, "quantity": "1",
    })
    assert second.status_code == 400, second.text
    assert "open" in second.text.lower()


# ---------------------------------------------------------------------------
# W-02: Warranty replacement stock movement FIFO lineage
# ---------------------------------------------------------------------------
def test_w02_replacement_increases_stock_and_sale_uses_claim_cost_fifo(ctx):
    _ensure_day(ctx)
    # Buy exactly 1 @ 100 and sell it: original lot is fully consumed, so the
    # only cost source left for the replacement unit is the warranty lineage.
    item, warranty_id = _warranty_item_sale(ctx, purchase_qty=1, cost=100, sale_qty=1)
    assert D(str(_stock(ctx, item)["stock"])) == D("0")
    claim_id = _create_claim(ctx, item["item_id"], warranty_id)
    version = _approve_supplier(ctx, claim_id)
    repl = ctx["c"].post(f"{API}/warranty/claims/{claim_id}/replacement", headers=ctx["A"], json={"version": version})
    assert repl.status_code == 200, repl.text
    assert repl.json()["status"] == "WARRANTY_REPLACEMENT"
    assert D(str(_stock(ctx, item)["stock"])) == D("1")

    # Lineage: claim -> WARRANTY_REPLACEMENT movement -> replacement pool at original cost 100.
    with _session_factory()() as db:
        movement = db.scalar(select(StockMovement).where(
            StockMovement.source_type == "WARRANTY_REPLACEMENT",
            StockMovement.source_id == uuid.UUID(claim_id),
        ))
        assert movement is not None and D(str(movement.quantity_delta)) == D("1")
        alloc = db.scalar(select(FifoAllocation).where(
            FifoAllocation.stock_movement_id == movement.id,
        ))
        assert alloc is not None
        assert alloc.allocation_status in {"WARRANTY_REPLACEMENT_POOL", "WARRANTY_REPLACEMENT_CONSUMED"}
        assert D(str(alloc.allocated_unit_cost)) == D("100")
        claim = db.get(WarrantyClaim, uuid.UUID(claim_id))
        warranty = db.get(ProductWarranty, claim.product_warranty_id)
        assert warranty is not None and warranty.sale_line_id is not None
        line = db.get(SaleLine, warranty.sale_line_id)
        assert line is not None and str(line.item_id) == str(item["item_id"])

    # Selling the replacement unit consumes the replacement pool at cost 100.
    sale = _sale(ctx, ctx["A"], item["item_id"], 300)
    assert sale.status_code == 200, sale.text
    assert D(str(sale.json()["total_cost"])) == D("100")
    assert D(str(_stock(ctx, item)["stock"])) == D("0")

    # Duplicate replacement request blocked.
    duplicate = ctx["c"].post(
        f"{API}/warranty/claims/{claim_id}/replacement", headers=ctx["A"],
        json={"version": _claim_version(ctx, claim_id)},
    )
    assert duplicate.status_code == 400, duplicate.text
    assert "already" in duplicate.text.lower()


def test_w02_serialized_replacement_creates_sellable_imei(ctx):
    c = ctx["c"]
    _ensure_day(ctx)
    ity = c.post(f"{API}/items/item-types", headers=ctx["A"], json={
        "code": f"C3P{uuid.uuid4().hex[:6].upper()}",
        "name": f"Chunk3 Phone {uuid.uuid4().hex[:4]}",
        "is_serialized": True,
        "category_id": ctx["cat"],
    })
    assert ity.status_code == 200, ity.text
    item_resp = c.post(f"{API}/items", headers=ctx["A"], json={
        "description": f"Chunk3 Phone {uuid.uuid4().hex[:6]}",
        "category_id": ctx["cat"],
        "item_type_id": ity.json()["id"],
        "tracking_method": "IMEI",
    })
    assert item_resp.status_code == 200, item_resp.text
    item = item_resp.json()
    c.put(f"{API}/items/{item['item_id']}/warranty-default", headers=ctx["A"],
          json={"warranty_type": "MONTHS", "duration_value": 6})
    original_imei = "35" + uuid.uuid4().hex[:13]
    unit_id = _buy_serialized(ctx, item, original_imei, 100)
    sale = c.post(f"{API}/sales", headers=ctx["C"], json={
        "lines": [{"item_id": item["item_id"], "quantity": "1", "unit_price": "300",
                   "serialized_unit_id": unit_id}],
        "payments": [{"method": "CASH", "amount": "300"}],
        "idempotency_key": uuid.uuid4().hex,
    })
    assert sale.status_code == 200, sale.text
    warranty_id = sale.json()["warranty_ids"][0]
    claim_id = _create_claim(ctx, item["item_id"], warranty_id)
    version = _approve_supplier(ctx, claim_id)
    new_imei = "35" + uuid.uuid4().hex[:13]
    repl = c.post(f"{API}/warranty/claims/{claim_id}/replacement", headers=ctx["A"], json={
        "version": version, "serial_number": new_imei,
    })
    assert repl.status_code == 200, repl.text
    assert D(str(_stock(ctx, item)["stock"])) == D("1")
    with _session_factory()() as db:
        unit = db.scalar(select(SerializedUnit).where(
            SerializedUnit.serial_number == new_imei.upper()
        ))
        assert unit is not None and unit.status == "IN_STOCK"
        assert str(unit.item_id) == str(item["item_id"])
    # Replacement phone can be sold and costed at the original claim cost.
    sell_new = c.post(f"{API}/sales", headers=ctx["A"], json={
        "lines": [{"item_id": item["item_id"], "quantity": "1", "unit_price": "300",
                   "serialized_unit_id": str(unit.id)}],
        "payments": [{"method": "CASH", "amount": "300"}],
        "idempotency_key": uuid.uuid4().hex,
    })
    assert sell_new.status_code == 200, sell_new.text
    assert D(str(sell_new.json()["total_cost"])) == D("100")


# ---------------------------------------------------------------------------
# W-03: Warranty holding vs sellable stock separation
# ---------------------------------------------------------------------------
def test_w03_customer_keeps_item_no_stock_or_profit_writeoff(ctx):
    _ensure_day(ctx)
    item, warranty_id = _warranty_item_sale(ctx, purchase_qty=5, cost=100, sale_qty=1)
    assert D(str(_stock(ctx, item)["stock"])) == D("4")
    claim_id = _create_claim(ctx, item["item_id"], warranty_id)
    version = _approve_supplier(ctx, claim_id)
    out = ctx["c"].post(f"{API}/warranty/claims/{claim_id}/supplier-outcome", headers=ctx["A"], json={
        "version": version, "outcome": "CUSTOMER_KEEPS_ITEM", "quantity": "1",
    })
    assert out.status_code == 200, out.text
    assert out.json()["replacement_outcome"] == "CUSTOMER_KEEPS_ITEM"
    assert D(str(_stock(ctx, item)["stock"])) == D("4")
    with _session_factory()() as db:
        assert db.scalar(select(func.count()).select_from(StockMovement).where(
            StockMovement.source_type == "DAMAGE_LOSS",
            StockMovement.item_id == uuid.UUID(item["item_id"]),
        )) == 0
        holding = db.scalar(select(WarrantyHolding).where(
            WarrantyHolding.warranty_claim_id == uuid.UUID(claim_id)))
        assert holding is not None and D(str(holding.quantity)) == D("0")
        assert holding.status == "CUSTOMER_KEEPS_ITEM"


def test_w03_shop_held_damage_writes_off_held_item_not_sellable_fifo(ctx):
    _ensure_day(ctx)
    item, warranty_id = _warranty_item_sale(ctx, purchase_qty=5, cost=100, sale_qty=1)
    assert D(str(_stock(ctx, item)["stock"])) == D("4")
    claim_id = _create_claim(ctx, item["item_id"], warranty_id)
    version = _approve_supplier(ctx, claim_id)
    out = ctx["c"].post(
        f"{API}/warranty/claims/{claim_id}/supplier-outcome",
        headers=ctx["A"], params={"admin_password": PASSWORD_ADMIN},
        json={"version": version, "outcome": "SHOP_HELD_DAMAGE", "quantity": "1", "notes": "lost at shop"},
    )
    assert out.status_code == 200, out.text
    assert out.json()["replacement_outcome"] == "SHOP_HELD_DAMAGE"
    # Sellable stock is untouched and shows availability separately from holdings.
    row = _stock(ctx, item)
    assert D(str(row["stock"])) == D("4")
    assert D(str(row["held_stock"])) == D("0")
    assert D(str(row["available_stock"])) == D("4")
    with _session_factory()() as db:
        lot = db.scalar(select(PurchaseLot).where(
            PurchaseLot.item_id == uuid.UUID(item["item_id"])
        ).order_by(PurchaseLot.lot_date.desc()))
        assert lot is not None and D(str(lot.remaining_quantity)) == D("4")
        record = db.scalar(select(DamageLossRecord).where(
            DamageLossRecord.source_type == "WARRANTY_CLAIM",
            DamageLossRecord.source_id == uuid.UUID(claim_id),
        ))
        assert record is not None and record.review_status == "APPROVED"
        assert db.scalar(select(func.count()).select_from(StockMovement).where(
            StockMovement.source_type == "DAMAGE_LOSS", StockMovement.source_id == record.id,
        )) == 0
        holding = db.scalar(select(WarrantyHolding).where(
            WarrantyHolding.warranty_claim_id == uuid.UUID(claim_id)))
        assert holding is not None and D(str(holding.quantity)) == D("0")
        assert holding.status == "DAMAGE_LOSS"
        ledger = db.scalars(select(LedgerEntry).where(
            LedgerEntry.source_type == "DAMAGE_LOSS", LedgerEntry.source_id == record.id,
        )).all()
        assert len(ledger) == 1
        assert ledger[0].movement_kind == "LOSS"
        assert D(str(ledger[0].amount)) == D("100.00")


# ---------------------------------------------------------------------------
# W-04: Supplier outcome quantity limits & duplicate guard
# ---------------------------------------------------------------------------
def test_w04_outcome_quantity_equals_holding_allowed(ctx):
    _ensure_day(ctx)
    item, warranty_id = _warranty_item_sale(ctx)
    claim_id = _create_claim(ctx, item["item_id"], warranty_id, quantity="1")
    version = _approve_supplier(ctx, claim_id)
    out = ctx["c"].post(f"{API}/warranty/claims/{claim_id}/supplier-outcome", headers=ctx["A"], json={
        "version": version, "outcome": "CUSTOMER_KEEPS_ITEM", "quantity": "1",
    })
    assert out.status_code == 200, out.text


def test_w04_outcome_quantity_exceeds_holding_and_partial_rejected(ctx):
    _ensure_day(ctx)
    item, warranty_id = _warranty_item_sale(ctx)
    claim_id = _create_claim(ctx, item["item_id"], warranty_id, quantity="1")
    version = _approve_supplier(ctx, claim_id)
    too_much = ctx["c"].post(f"{API}/warranty/claims/{claim_id}/supplier-outcome", headers=ctx["A"], json={
        "version": version, "outcome": "CUSTOMER_KEEPS_ITEM", "quantity": "2",
    })
    assert too_much.status_code == 400, too_much.text
    assert "exceeds" in too_much.text.lower()
    partial = ctx["c"].post(f"{API}/warranty/claims/{claim_id}/supplier-outcome", headers=ctx["A"], json={
        "version": version, "outcome": "CUSTOMER_KEEPS_ITEM", "quantity": "0.5",
    })
    assert partial.status_code == 400, partial.text
    assert "partial" in partial.text.lower()
    with _session_factory()() as db:
        claim = db.get(WarrantyClaim, uuid.UUID(claim_id))
        assert claim.replacement_outcome is None
        holding = db.scalar(select(WarrantyHolding).where(
            WarrantyHolding.warranty_claim_id == uuid.UUID(claim_id)))
        assert D(str(holding.quantity)) == D("1")


def test_w04_duplicate_outcome_posting_blocked(ctx):
    _ensure_day(ctx)
    item, warranty_id = _warranty_item_sale(ctx)
    claim_id = _create_claim(ctx, item["item_id"], warranty_id, quantity="1")
    version = _approve_supplier(ctx, claim_id)
    first = ctx["c"].post(f"{API}/warranty/claims/{claim_id}/supplier-outcome", headers=ctx["A"], json={
        "version": version, "outcome": "CUSTOMER_KEEPS_ITEM", "quantity": "1",
    })
    assert first.status_code == 200, first.text
    second = ctx["c"].post(f"{API}/warranty/claims/{claim_id}/supplier-outcome", headers=ctx["A"], json={
        "version": _claim_version(ctx, claim_id), "outcome": "CUSTOMER_KEEPS_ITEM", "quantity": "1",
    })
    assert second.status_code == 400, second.text
    assert "already" in second.text.lower()


def test_w04_release_holding_rejects_more_than_held(ctx):
    _ensure_day(ctx)
    item, warranty_id = _warranty_item_sale(ctx)
    claim_id = _create_claim(ctx, item["item_id"], warranty_id, quantity="1")
    with _session_factory()() as db:
        with pytest.raises(WarrantyValidationError, match="exceeds"):
            WarrantyService(db)._release_holding(uuid.UUID(claim_id), D("2"), "DAMAGE_LOSS")
        db.rollback()
