"""Chunk 5 — optional repair IMEI field, API and search (Parts B + C)."""
import uuid

import pytest

from tests.test_e2e_requirements import _db_available, ctx  # noqa: F401

pytestmark = pytest.mark.skipif(not _db_available(), reason="PostgreSQL is not reachable")


def _imei() -> str:
    return "86" + str(uuid.uuid4().int)[:13]


def _create_repair(ctx, **extra):
    body = {
        "idempotency_key": uuid.uuid4().hex,
        "device_brand": "Samsung",
        "model": "A15",
        "customer_name": f"Repair Customer {uuid.uuid4().hex[:6]}",
        "contact_no": "0771234567",
        "reported_fault": "No display",
        **extra,
    }
    return ctx["c"].post("/api/v1/repairs", headers=ctx["C"], json=body)


def _detail(ctx, repair_id):
    r = ctx["c"].get(f"/api/v1/repairs/{repair_id}", headers=ctx["C"])
    assert r.status_code == 200, r.text
    return r.json()


def test_repair_device_imei_is_saved_returned_and_listed(ctx):  # noqa: F811
    imei = _imei()
    created = _create_repair(ctx, device_imei=f"  {imei}  ", special_note="Keep sim tray")
    assert created.status_code == 200, created.text
    repair_id = created.json()["repair_id"]

    detail = _detail(ctx, repair_id)
    assert detail["device_imei"] == imei              # trimmed
    assert detail["special_note"] == "Keep sim tray"  # not auto-injected
    assert detail["status"] == "RECEIVED"

    rows = ctx["c"].get("/api/v1/repairs", headers=ctx["C"]).json()
    row = next(item for item in rows if item["repair_id"] == repair_id)
    assert row["device_imei"] == imei


def test_repair_device_imei_is_optional_and_blank_becomes_null(ctx):  # noqa: F811
    for value in (None, "", "   "):
        extra = {} if value is None else {"device_imei": value}
        created = _create_repair(ctx, **extra)
        assert created.status_code == 200, created.text
        assert _detail(ctx, created.json()["repair_id"])["device_imei"] is None


def test_legacy_special_note_imei_repairs_still_work_unchanged(ctx):  # noqa: F811
    legacy_imei = _imei()
    created = _create_repair(
        ctx, special_note=f"IMEI/Serial: {legacy_imei}\nCustomer asked for a call",
    )
    assert created.status_code == 200, created.text
    repair_id = created.json()["repair_id"]

    detail = _detail(ctx, repair_id)
    assert detail["device_imei"] is None
    assert detail["special_note"] == f"IMEI/Serial: {legacy_imei}\nCustomer asked for a call"

    # The old record keeps working through the normal lifecycle.
    moved = ctx["c"].post(f"/api/v1/repairs/{repair_id}/status", headers=ctx["C"], json={
        "status": "CHECKING", "version": detail["version"],
    })
    assert moved.status_code == 200, moved.text


def test_repair_search_finds_new_device_imei(ctx):  # noqa: F811
    imei = _imei()
    created = _create_repair(ctx, device_imei=imei)
    assert created.status_code == 200, created.text
    repair_no = created.json()["repair_no"]

    listed = ctx["c"].get(
        f"/api/v1/documents?document_type=REPAIR&q={imei}", headers=ctx["C"]
    ).json()["items"]
    assert repair_no in {row["document_no"] for row in listed}

    searched = ctx["c"].get(f"/api/v1/documents/search?q={imei}", headers=ctx["C"]).json()
    assert repair_no in {row["document_no"] for row in searched if row["document_type"] == "REPAIR"}


def test_legacy_special_note_imei_is_not_searchable_and_is_documented(ctx):  # noqa: F811
    legacy_imei = _imei()
    created = _create_repair(ctx, special_note=f"IMEI/Serial: {legacy_imei}")
    assert created.status_code == 200, created.text

    listed = ctx["c"].get(
        f"/api/v1/documents?document_type=REPAIR&q={legacy_imei}", headers=ctx["C"]
    ).json()["items"]
    assert listed == []
    searched = ctx["c"].get(f"/api/v1/documents/search?q={legacy_imei}", headers=ctx["C"]).json()
    assert [row for row in searched if row["document_type"] == "REPAIR"] == []


def test_repair_search_by_number_customer_and_contact_is_preserved(ctx):  # noqa: F811
    customer = f"Search Me {uuid.uuid4().hex[:6]}"
    contact = f"077{uuid.uuid4().int % 10_000_000:07d}"
    created = _create_repair(ctx, customer_name=customer, contact_no=contact)
    assert created.status_code == 200, created.text
    repair_no = created.json()["repair_no"]

    for term in (repair_no, customer, contact):
        rows = ctx["c"].get(
            f"/api/v1/documents?document_type=REPAIR&q={term}", headers=ctx["C"]
        ).json()["items"]
        assert repair_no in {row["document_no"] for row in rows}, term

        searched = ctx["c"].get(f"/api/v1/documents/search?q={term}", headers=ctx["C"]).json()
        assert repair_no in {
            row["document_no"] for row in searched if row["document_type"] == "REPAIR"
        }, term


def test_device_imei_longer_than_column_is_rejected(ctx):  # noqa: F811
    r = _create_repair(ctx, device_imei="9" * 101)
    assert r.status_code == 422
