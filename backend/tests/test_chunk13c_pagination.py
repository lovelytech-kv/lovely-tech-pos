"""Chunk 13c — items admin list pagination/search beyond the first 200 rows."""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import select

from app.db.session import get_session_factory
from app.models.master import Item
from tests.test_e2e_requirements import _db_available, _new_item, ctx  # noqa: F401

pytestmark = pytest.mark.skipif(not _db_available(), reason="PostgreSQL is not reachable")
API = "/api/v1"


def test_admin_list_paginates_and_searches_more_than_200_items(ctx):  # noqa: F811
    c = ctx["c"]
    tag = uuid.uuid4().hex[:8]
    prefix = f"CH13C-{tag}"
    base_time = datetime.now(timezone.utc) - timedelta(days=1)

    db = get_session_factory()()
    try:
        for index in range(300):
            created = base_time - timedelta(seconds=index)
            db.add(Item(
                item_code=f"C13{tag}{index:03d}",
                description=f"{prefix}-{index:03d}",
                category_id=uuid.UUID(str(ctx["cat"])),
                item_type_id=uuid.UUID(str(ctx["ity"])),
                item_kind="POS",
                is_active=True,
                created_at=created,
                updated_at=created,
            ))
        db.commit()
        item_250_id = str(db.scalar(select(Item).where(Item.description == f"{prefix}-250")).id)
    finally:
        db.close()

    newest = _new_item(ctx, headers=ctx["A"])
    db = get_session_factory()()
    try:
        row = db.get(Item, uuid.UUID(newest["item_id"]))
        row.description = f"{prefix}-newest"
        db.commit()
    finally:
        db.close()

    # Unfiltered pagination: newest first, full pages, disjoint offsets.
    first = c.get(
        f"{API}/items/admin-list",
        params={"kind": "POS", "limit": 200, "offset": 0},
        headers=ctx["A"],
    )
    assert first.status_code == 200, first.text
    first_rows = first.json()
    assert len(first_rows) == 200
    assert str(first_rows[0]["item_id"]) == newest["item_id"]

    second = c.get(
        f"{API}/items/admin-list",
        params={"kind": "POS", "limit": 200, "offset": 200},
        headers=ctx["A"],
    )
    assert second.status_code == 200, second.text
    second_rows = second.json()
    assert 0 < len(second_rows) <= 200
    first_ids = {str(item["item_id"]) for item in first_rows}
    second_ids = {str(item["item_id"]) for item in second_rows}
    assert not (first_ids & second_ids)

    # Search (q) returns all 301 matching rows across more than 200 boundary.
    q_page_1 = c.get(
        f"{API}/items/admin-list",
        params={"kind": "POS", "q": prefix, "limit": 200, "offset": 0},
        headers=ctx["A"],
    )
    q_page_2 = c.get(
        f"{API}/items/admin-list",
        params={"kind": "POS", "q": prefix, "limit": 200, "offset": 200},
        headers=ctx["A"],
    )
    assert q_page_1.status_code == 200 and q_page_2.status_code == 200
    q1 = q_page_1.json()
    q2 = q_page_2.json()
    assert (len(q1), len(q2)) == (200, 101)
    assert str(q1[0]["item_id"]) == newest["item_id"]
    q1_ids = {str(item["item_id"]) for item in q1}
    q2_ids = {str(item["item_id"]) for item in q2}
    assert not (q1_ids & q2_ids)
    assert len(q1_ids | q2_ids) == 301
    assert item_250_id not in q1_ids
    assert item_250_id in q2_ids

    beyond_first_page = c.get(
        f"{API}/items/admin-list",
        params={"kind": "POS", "q": f"{prefix}-250"},
        headers=ctx["A"],
    )
    assert beyond_first_page.status_code == 200, beyond_first_page.text
    assert [str(item["item_id"]) for item in beyond_first_page.json()] == [item_250_id]

    newest_search = c.get(
        f"{API}/items/admin-list",
        params={"kind": "POS", "q": f"{prefix}-newest"},
        headers=ctx["A"],
    )
    assert newest_search.status_code == 200, newest_search.text
    assert [str(item["item_id"]) for item in newest_search.json()] == [newest["item_id"]]
