"""Chunk 8a - consumables classification and repair consumption regressions.

All writes stay in lovely_tech_test15 via the shared test DB guard.
"""
from __future__ import annotations

import json
import uuid
from datetime import date
from decimal import Decimal as D
from pathlib import Path

import pytest
from sqlalchemy import create_engine, text

from app.core.config import settings
from tests.test_e2e_requirements import (  # noqa: F401
    PASSWORD_ADMIN,
    _db_available,
    ctx,
)

pytestmark = pytest.mark.skipif(not _db_available(), reason="PostgreSQL is not reachable")
API = "/api/v1"


def _tag() -> str:
    return uuid.uuid4().hex[:8].upper()


def _db_rows(sql: str, **params):
    engine = create_engine(settings.database_url)
    with engine.connect() as conn:
        return conn.execute(text(sql), params).all()


def _audits(entity_id: str) -> list[dict]:
    rows = _db_rows(
        "SELECT action_type, before_json, after_json, reason FROM audit_log "
        "WHERE entity_id = :id ORDER BY timestamp, id",
        id=entity_id,
    )
    return [dict(row._mapping) for row in rows]


def _stock(item_id: str) -> D:
    rows = _db_rows(
        "SELECT COALESCE(SUM(quantity_delta), 0) FROM stock_movements WHERE item_id = :id",
        id=item_id,
    )
    return D(str(rows[0][0]))


def _lots(item_id: str) -> list[dict]:
    rows = _db_rows(
        "SELECT id, remaining_quantity, unit_cost, lot_date FROM purchase_lots "
        "WHERE item_id = :id ORDER BY lot_date, created_at, id",
        id=item_id,
    )
    return [dict(row._mapping) for row in rows]


def _category(ctx, **fields):  # noqa: F811
    body = {"name": f"CH8A Cat {_tag()}"}
    body.update(fields)
    r = ctx["c"].post(f"{API}/items/categories", headers=ctx["A"], json=body)
    assert r.status_code == 200, r.text
    return r.json()


def _item(ctx, category_id: str, **fields):  # noqa: F811
    body = {"description": f"CH8A Item {_tag()}", "category_id": category_id}
    body.update(fields)
    r = ctx["c"].post(f"{API}/items", headers=ctx["A"], json=body)
    assert r.status_code == 200, r.text
    return r.json()


def _purchase(ctx, item_id: str, qty, *, unit_cost, purchase_date=None,  # noqa: F811
              headers=None):
    body = {
        "purchase_date": purchase_date or date.today().isoformat(),
        "reference_no": f"CH8A-{_tag()}",
        "lines": [{"item_id": item_id, "quantity": str(qty)}],
        "idempotency_key": uuid.uuid4().hex,
    }
    r = ctx["c"].post(f"{API}/purchases", headers=headers or ctx["A"], json=body)
    assert r.status_code == 200, r.text
    purchase_id = r.json()["purchase_id"]
    pending = [
        row for row in ctx["c"].get(f"{API}/purchases/pending-costs", headers=ctx["A"]).json()
        if row["purchase_id"] == purchase_id
    ]
    assert pending, "purchase should be pending cost"
    line = pending[0]
    done = ctx["c"].post(f"{API}/purchases/complete-cost", headers=ctx["A"], json={
        "purchase_id": purchase_id,
        "purchase_line_id": line["purchase_line_id"],
        "unit_cost": str(unit_cost),
        "version": line["version"],
        "purchase_version": line["purchase_version"],
    })
    assert done.status_code == 200, done.text
    return purchase_id


def _repair(ctx, headers=None) -> str:  # noqa: F811
    r = ctx["c"].post(f"{API}/repairs", headers=headers or ctx["A"], json={
        "device_brand": "Chunk8a",
        "model": "Repair",
        "customer_name": "Chunk8a Customer",
        "contact_no": "0771234567",
        "reported_fault": "Test",
        "idempotency_key": uuid.uuid4().hex,
    })
    assert r.status_code == 200, r.text
    return r.json()["repair_id"]


def _detail(ctx, repair_id: str, headers=None) -> dict:  # noqa: F811
    r = ctx["c"].get(f"{API}/repairs/{repair_id}", headers=headers or ctx["A"])
    assert r.status_code == 200, r.text
    return r.json()


def _set_status(ctx, repair_id: str, status: str, headers=None) -> None:  # noqa: F811
    version = _detail(ctx, repair_id, headers=headers)["version"]
    r = ctx["c"].post(
        f"{API}/repairs/{repair_id}/status",
        headers=headers or ctx["A"],
        json={"status": status, "version": version},
    )
    assert r.status_code == 200, r.text


def _deliver_repair(ctx, repair_id: str, headers=None) -> None:  # noqa: F811
    for status in ("CHECKING", "REPAIRING", "READY"):
        _set_status(ctx, repair_id, status, headers=headers)
    version = _detail(ctx, repair_id, headers=headers)["version"]
    r = ctx["c"].post(
        f"{API}/repairs/{repair_id}/deliver?version={version}",
        headers=headers or ctx["A"],
        json={},
    )
    assert r.status_code == 200, r.text


def _attach(ctx, repair_id: str, item_id: str, quantity="1", *, notes=None,  # noqa: F811
            headers=None):
    body = {"item_id": item_id, "quantity": str(quantity)}
    if notes is not None:
        body["notes"] = notes
    return ctx["c"].post(
        f"{API}/repairs/{repair_id}/consumable",
        headers=headers or ctx["A"],
        json=body,
    )


def _remove(ctx, repair_id: str, consumable_id: str, reason="not needed", *, headers=None):  # noqa: F811
    body = {} if reason is None else {"reason": reason}
    return ctx["c"].post(
        f"{API}/repairs/{repair_id}/consumable/{consumable_id}/remove",
        headers=headers or ctx["A"],
        json=body,
    )


def _ledger_rows(consumable_id: str) -> list[dict]:
    rows = _db_rows(
        "SELECT movement_kind, amount, direction, is_reversal, source_type "
        "FROM ledger_entries WHERE source_type = 'REPAIR_CONSUMABLE' "
        "AND source_id = :id ORDER BY created_at, id",
        id=consumable_id,
    )
    return [dict(row._mapping) for row in rows]


# ---------------------------------------------------------------------------
# Part A — migration 0071
# ---------------------------------------------------------------------------
def test_migration_0071_consumables_schema_and_snapshot(ctx):  # noqa: F811
    migration = (
        Path(__file__).parents[1] / "alembic" / "versions" / "0071_consumables.py"
    ).read_text(encoding="utf-8")
    assert "CREATE TABLE IF NOT EXISTS repair_consumables" in migration
    assert "'CONSUMABLE'" in migration
    assert "DROP TABLE IF EXISTS repair_consumables" in migration

    cols = {
        row[0]: (row[1], row[2], row[3])
        for row in _db_rows(
            "SELECT column_name, data_type, is_nullable, column_default "
            "FROM information_schema.columns WHERE table_name = 'repair_consumables'"
        )
    }
    expected_types = {
        "id": "uuid",
        "repair_id": "uuid",
        "item_id": "uuid",
        "quantity": "numeric",
        "fifo_cost": "numeric",
        "stock_movement_id": "uuid",
        "notes": "text",
        "created_by": "uuid",
        "created_at": "timestamp with time zone",
        "version": "integer",
    }
    for name, dtype in expected_types.items():
        assert name in cols, name
        assert cols[name][0] == dtype, (name, cols[name])
        assert cols[name][1] == ("YES" if name == "notes" else "NO"), (name, cols[name])

    constraints = {
        row[0]: row[1]
        for row in _db_rows(
            "SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint "
            "WHERE conname LIKE 'repair_consumables_%' "
            "OR conname LIKE 'ck_repair_consumables_%' "
            "OR conname = 'ck_items_item_kind'"
        )
    }
    assert "CONSUMABLE" in constraints["ck_items_item_kind"]
    assert "ON DELETE RESTRICT" in constraints["repair_consumables_repair_id_fkey"]
    assert "ON DELETE RESTRICT" in constraints["repair_consumables_item_id_fkey"]
    assert "ON DELETE RESTRICT" in constraints["repair_consumables_stock_movement_id_fkey"]
    assert "ON DELETE RESTRICT" in constraints["repair_consumables_created_by_fkey"]
    assert "quantity" in constraints["ck_repair_consumables_quantity_positive"]
    assert "(0)" in constraints["ck_repair_consumables_quantity_positive"]
    assert "CHECK" in constraints["ck_repair_consumables_quantity_positive"]
    assert "fifo_cost" in constraints["ck_repair_consumables_fifo_cost_nonnegative"]
    assert ">=" in constraints["ck_repair_consumables_fifo_cost_nonnegative"]

    indexes = {
        row[0]
        for row in _db_rows(
            "SELECT indexname FROM pg_indexes WHERE tablename = 'repair_consumables'"
        )
    }
    assert {"ix_repair_consumables_repair_id", "ix_repair_consumables_item_id"} <= indexes

    versions = [row[0] for row in _db_rows("SELECT version_num FROM alembic_version")]
    # Later additive migrations (Chunk 9 = 0072) advance the head; 0071's
    # schema/snapshot assertions above still guard the consumables migration.
    assert versions and any(v >= "0071_consumables" for v in versions)

    snapshot = json.loads(
        (Path(__file__).parents[1] / "app" / "backup" / "expected_schema.json").read_text(
            encoding="utf-8"
        )
    )
    assert "repair_consumables" in snapshot["tables"]
    item_constraints = {
        c["name"]: c for c in snapshot["tables"]["items"]["constraints"]
    }
    assert "CONSUMABLE" in item_constraints["ck_items_item_kind"]["definition"]


# ---------------------------------------------------------------------------
# Part B — item_kind = CONSUMABLE
# ---------------------------------------------------------------------------
def test_consumable_item_creation_validation_autocode_and_searches(ctx):  # noqa: F811
    prefix = "G" + uuid.uuid4().hex[:5].upper()
    cat = _category(ctx, code_prefix=prefix)
    tag = _tag()

    imei_bad = ctx["c"].post(f"{API}/items", headers=ctx["A"], json={
        "description": f"CH8A bad imei {tag}", "category_id": ctx["cat"],
        "item_kind": "CONSUMABLE", "tracking_method": "IMEI",
    })
    assert imei_bad.status_code == 400, imei_bad.text
    unit_bad = ctx["c"].post(f"{API}/items", headers=ctx["A"], json={
        "description": f"CH8A bad unit {tag}", "category_id": ctx["cat"],
        "item_kind": "CONSUMABLE", "tracking_method": "INDIVIDUAL_UNIT",
    })
    assert unit_bad.status_code == 400, unit_bad.text

    consumable = _item(
        ctx, cat["id"], item_kind="CONSUMABLE", tracking_method="QUANTITY_FIFO",
        description=f"CH8A flux {tag}",
    )
    assert consumable["item_kind"] == "CONSUMABLE"
    assert consumable["tracking_method"] == "QUANTITY_FIFO"
    assert consumable["item_code"].startswith(prefix)
    assert consumable["item_code"][len(prefix):].isdigit()

    pos_item = _item(
        ctx, ctx["cat"], item_kind="POS", tracking_method="QUANTITY_FIFO",
        description=f"CH8A pos {tag}",
    )
    repair_item = _item(
        ctx, ctx["cat"], item_kind="REPAIR", tracking_method="QUANTITY_FIFO",
        description=f"CH8A repairpart {tag}",
    )

    # kind=POS never returns consumables; kind=CONSUMABLE returns only consumables.
    pos_search = ctx["c"].get(
        f"{API}/inventory/items/search?q={tag}&kind=POS", headers=ctx["A"]
    ).json()
    assert {row["item_id"] for row in pos_search} == {pos_item["item_id"]}
    consumable_search = ctx["c"].get(
        f"{API}/inventory/items/search?q={tag}&kind=CONSUMABLE", headers=ctx["A"]
    ).json()
    assert {row["item_id"] for row in consumable_search} == {consumable["item_id"]}
    assert all(row["item_kind"] == "CONSUMABLE" for row in consumable_search)
    repair_search = ctx["c"].get(
        f"{API}/inventory/items/search?q={tag}&kind=REPAIR", headers=ctx["A"]
    ).json()
    assert {row["item_id"] for row in repair_search} == {repair_item["item_id"]}

    admin_list = ctx["c"].get(
        f"{API}/items/admin-list?kind=CONSUMABLE&q={tag}", headers=ctx["A"]
    ).json()
    assert {row["item_id"] for row in admin_list} == {consumable["item_id"]}

    # Purchase search (no kind filter) must still include consumables.
    purchase_search = ctx["c"].get(
        f"{API}/inventory/items/search?q={tag}", headers=ctx["A"]
    ).json()
    assert consumable["item_id"] in {row["item_id"] for row in purchase_search}

    # Update validation rejects switching to CONSUMABLE while IMEI-tracked.
    pos_imei = _item(
        ctx, ctx["cat"], item_kind="POS", tracking_method="IMEI",
        description=f"CH8A imei {tag}",
    )
    update = ctx["c"].put(f"{API}/items/{pos_imei['item_id']}", headers=ctx["A"], json={
        "description": pos_imei["description"],
        "category_id": pos_imei["category_id"],
        "item_kind": "CONSUMABLE",
        "tracking_method": "IMEI",
        "version": pos_imei["version"],
    })
    assert update.status_code == 400, update.text

    # Buying consumables through normal Purchases creates stock + FIFO lot.
    _purchase(ctx, consumable["item_id"], 5, unit_cost="12.50")
    lots = _lots(consumable["item_id"])
    assert len(lots) == 1 and D(str(lots[0]["remaining_quantity"])) == D("5")
    assert D(str(lots[0]["unit_cost"])) == D("12.50")
    assert _stock(consumable["item_id"]) == D("5")
    search = ctx["c"].get(
        f"{API}/inventory/items/search?q={tag}&kind=CONSUMABLE", headers=ctx["A"]
    ).json()
    matched = next(row for row in search if row["item_id"] == consumable["item_id"])
    assert D(str(matched["stock"])) == D("5")


# ---------------------------------------------------------------------------
# Part C/E — attach consumable to repair, FIFO cost, ledger, detail visibility
# ---------------------------------------------------------------------------
def test_attach_consumable_fifo_ledger_totals_and_audit(ctx):  # noqa: F811
    cat = _category(ctx)
    tag = _tag()
    item = _item(
        ctx, cat["id"], item_kind="CONSUMABLE", tracking_method="QUANTITY_FIFO",
        description=f"CH8A solder {tag}", master_sale_price="0",
    )
    _purchase(ctx, item["item_id"], 2, unit_cost="10", purchase_date="2026-01-05")
    _purchase(ctx, item["item_id"], 3, unit_cost="20", purchase_date="2026-02-05")
    repair_id = _repair(ctx)

    finalized = ctx["c"].post(f"{API}/repairs/{repair_id}/finalize", headers=ctx["A"], json={
        "version": _detail(ctx, repair_id)["version"],
        "final_amount": "500",
        "labour_amount": "500",
    })
    assert finalized.status_code == 200, finalized.text

    before = _detail(ctx, repair_id)
    assert D(str(before["total_amount"])) == D("500")
    assert D(str(before["final_amount"])) == D("500")

    # 3 units consume oldest lot 2 @10 + 1 @20 = 40.
    r = _attach(ctx, repair_id, item["item_id"], "3", notes="flux for board")
    assert r.status_code == 200, r.text
    detail = r.json()
    assert len(detail["consumables"]) == 1
    c = detail["consumables"][0]
    assert c["item_id"] == item["item_id"]
    assert c["item_code"] == item["item_code"]
    assert c["description"] == item["description"]
    assert D(str(c["quantity"])) == D("3")
    assert D(str(c["fifo_cost"])) == D("40.00")
    assert c["notes"] == "flux for board"
    assert c["created_by"]
    assert c["created_at"]

    assert D(str(detail["total_amount"])) == D("500")
    assert D(str(detail["final_amount"])) == D("500")
    assert detail["parts"] == []

    assert _stock(item["item_id"]) == D("2")
    lots = _lots(item["item_id"])
    assert D(str(lots[0]["remaining_quantity"])) == D("0")
    assert D(str(lots[1]["remaining_quantity"])) == D("2")

    ledger = _ledger_rows(c["id"])
    assert len(ledger) == 1
    assert ledger[0]["movement_kind"] == "LOSS"
    assert ledger[0]["direction"] == "OUT"
    assert ledger[0]["is_reversal"] is False
    assert D(str(ledger[0]["amount"])) == D("40.00")

    audits = [a for a in _audits(repair_id) if a["action_type"] == "REPAIR_CONSUMABLE_ADDED"]
    assert len(audits) == 1
    assert audits[0]["after_json"]["consumable_id"] == c["id"]


def test_attach_consumable_validation_and_status_guards(ctx):  # noqa: F811
    cat = _category(ctx)
    consumable = _item(ctx, cat["id"], item_kind="CONSUMABLE", tracking_method="QUANTITY_FIFO")
    repair_item = _item(ctx, ctx["cat"], item_kind="REPAIR", tracking_method="QUANTITY_FIFO")
    pos_item = _item(ctx, ctx["cat"], item_kind="POS", tracking_method="QUANTITY_FIFO")
    pos_imei = _item(ctx, ctx["cat"], item_kind="POS", tracking_method="IMEI")
    _purchase(ctx, consumable["item_id"], 5, unit_cost="5")
    repair_id = _repair(ctx)

    assert _attach(ctx, repair_id, repair_item["item_id"], "1").status_code == 400
    assert _attach(ctx, repair_id, pos_item["item_id"], "1").status_code == 400
    assert _attach(ctx, repair_id, pos_imei["item_id"], "1").status_code == 400
    assert _attach(ctx, repair_id, str(uuid.uuid4()), "1").status_code == 400
    assert _attach(ctx, repair_id, consumable["item_id"], "0").status_code == 400
    assert _attach(ctx, repair_id, consumable["item_id"], "-2").status_code == 400

    cancelled_id = _repair(ctx)
    cancel = ctx["c"].post(f"{API}/repairs/{cancelled_id}/cancel", headers=ctx["A"], json={
        "version": _detail(ctx, cancelled_id)["version"],
        "reason": "customer changed mind",
    })
    assert cancel.status_code == 200, cancel.text
    assert _attach(ctx, cancelled_id, consumable["item_id"], "1").status_code == 400

    delivered_id = _repair(ctx)
    _deliver_repair(ctx, delivered_id)
    assert _attach(ctx, delivered_id, consumable["item_id"], "1").status_code == 400


def test_cashier_can_attach_and_cost_visibility(ctx):  # noqa: F811
    cat = _category(ctx)
    item = _item(ctx, cat["id"], item_kind="CONSUMABLE", tracking_method="QUANTITY_FIFO")
    _purchase(ctx, item["item_id"], 4, unit_cost="15")
    repair_id = _repair(ctx)

    r = _attach(ctx, repair_id, item["item_id"], "1", headers=ctx["C"])
    assert r.status_code == 200, r.text
    cashier_detail = r.json()
    assert len(cashier_detail["consumables"]) == 1
    assert cashier_detail["consumables"][0]["fifo_cost"] is None

    cashier_get = _detail(ctx, repair_id, headers=ctx["C"])
    assert len(cashier_get["consumables"]) == 1
    assert cashier_get["consumables"][0]["fifo_cost"] is None

    admin_get = _detail(ctx, repair_id, headers=ctx["A"])
    assert D(str(admin_get["consumables"][0]["fifo_cost"])) == D("15.00")


# ---------------------------------------------------------------------------
# Part D — remove consumable (restore stock + append-only ledger reversal)
# ---------------------------------------------------------------------------
def test_remove_consumable_restores_stock_and_reverses_ledger(ctx):  # noqa: F811
    cat = _category(ctx)
    item = _item(ctx, cat["id"], item_kind="CONSUMABLE", tracking_method="QUANTITY_FIFO")
    _purchase(ctx, item["item_id"], 5, unit_cost="10", purchase_date="2026-01-05")
    repair_id = _repair(ctx)
    added = _attach(ctx, repair_id, item["item_id"], "2")
    assert added.status_code == 200, added.text
    consumable_id = added.json()["consumables"][0]["id"]
    assert _stock(item["item_id"]) == D("3")
    assert D(str(_lots(item["item_id"])[0]["remaining_quantity"])) == D("3")

    assert _remove(ctx, repair_id, consumable_id, reason=None).status_code == 400
    assert _remove(ctx, repair_id, consumable_id, reason="").status_code == 400
    assert _remove(ctx, repair_id, consumable_id, reason="   ").status_code == 400
    # Nothing changed while validation failed.
    assert _stock(item["item_id"]) == D("3")
    assert len(_ledger_rows(consumable_id)) == 1

    removed = _remove(ctx, repair_id, consumable_id, reason="wrong repair")
    assert removed.status_code == 200, removed.text
    assert removed.json()["consumables"] == []

    assert _stock(item["item_id"]) == D("5")
    assert D(str(_lots(item["item_id"])[0]["remaining_quantity"])) == D("5")
    assert _db_rows(
        "SELECT COUNT(*) FROM repair_consumables WHERE id = :id", id=consumable_id
    )[0][0] == 0

    ledger = _ledger_rows(consumable_id)
    assert len(ledger) == 2
    loss = next(row for row in ledger if row["movement_kind"] == "LOSS")
    reversal = next(row for row in ledger if row["movement_kind"] == "EXPENSE_REVERSAL")
    assert D(str(loss["amount"])) == D("20.00")
    assert loss["direction"] == "OUT" and loss["is_reversal"] is False
    assert D(str(reversal["amount"])) == D("20.00")
    assert reversal["direction"] == "IN" and reversal["is_reversal"] is True

    audits = [a for a in _audits(repair_id) if a["action_type"] == "REPAIR_CONSUMABLE_REMOVED"]
    assert len(audits) == 1
    assert audits[0]["after_json"]["reason"] == "wrong repair"
    assert audits[0]["after_json"]["consumable_id"] == consumable_id


def test_remove_consumable_blocked_after_delivery(ctx):  # noqa: F811
    cat = _category(ctx)
    item = _item(ctx, cat["id"], item_kind="CONSUMABLE", tracking_method="QUANTITY_FIFO")
    _purchase(ctx, item["item_id"], 3, unit_cost="7")
    repair_id = _repair(ctx)
    added = _attach(ctx, repair_id, item["item_id"], "1")
    assert added.status_code == 200, added.text
    consumable_id = added.json()["consumables"][0]["id"]
    _deliver_repair(ctx, repair_id)

    assert _remove(ctx, repair_id, consumable_id, reason="after delivery").status_code == 400
    assert _remove(
        ctx, repair_id, consumable_id, reason="after delivery admin", headers=ctx["A"]
    ).status_code == 400
    # still consumed
    assert _stock(item["item_id"]) == D("2")


# ---------------------------------------------------------------------------
# Part H — damage/loss internal use accepts CONSUMABLE; existing flows unchanged
# ---------------------------------------------------------------------------
def test_internal_use_damage_loss_accepts_consumable(ctx):  # noqa: F811
    cat = _category(ctx)
    consumable = _item(
        ctx, cat["id"], item_kind="CONSUMABLE", tracking_method="QUANTITY_FIFO"
    )
    _purchase(ctx, consumable["item_id"], 5, unit_cost="8")
    r = ctx["c"].post(
        f"{API}/stock-control/damage-loss",
        params={"admin_password": PASSWORD_ADMIN},
        headers=ctx["A"],
        json={
            "item_id": consumable["item_id"],
            "quantity": "2",
            "reason": "internal use - cleaning",
            "loss_type": "INTERNAL_USE",
            "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert r.status_code == 200, r.text
    assert D(str(r.json()["fifo_cost"])) == D("16")
    assert _stock(consumable["item_id"]) == D("3")
    record = _db_rows(
        "SELECT loss_type FROM damage_loss_records WHERE id = :id",
        id=r.json()["damage_loss_id"],
    )[0]
    assert record[0] == "INTERNAL_USE"

    # Existing POS damage flow remains unchanged.
    pos_item = _item(ctx, ctx["cat"], item_kind="POS", tracking_method="QUANTITY_FIFO")
    _purchase(ctx, pos_item["item_id"], 2, unit_cost="9")
    damage = ctx["c"].post(
        f"{API}/stock-control/damage-loss",
        params={"admin_password": PASSWORD_ADMIN},
        headers=ctx["A"],
        json={
            "item_id": pos_item["item_id"],
            "quantity": "1",
            "reason": "screen cracked",
            "loss_type": "DAMAGE",
            "idempotency_key": uuid.uuid4().hex,
        },
    )
    assert damage.status_code == 200, damage.text
    assert _stock(pos_item["item_id"]) == D("1")
