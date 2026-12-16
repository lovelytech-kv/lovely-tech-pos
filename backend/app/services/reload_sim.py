"""Chunk 7a - Reload & SIM dashboard / wallet calculations.

Read-only helpers.  Nothing here posts to the POS ledger: reload and SIM cash
flow is queried directly from the dedicated tables (and Day End expected cash
queries them directly too).  Profit fields are only added when the caller has
the permission to view them.
"""
from __future__ import annotations

import uuid
from datetime import date
from decimal import Decimal, ROUND_HALF_UP

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models.reload_sim import (
    ReloadCustomerSale,
    ReloadSimBrand,
    ReloadTopup,
    SimBuy,
    SimSale,
)

CENT = Decimal("0.01")
ZERO = Decimal("0")


def money(value) -> Decimal:
    return Decimal(value or 0).quantize(CENT, rounding=ROUND_HALF_UP)


def _key(value) -> str:
    return str(value)


def build_reload_dashboard(
    db: Session,
    *,
    branch_id: uuid.UUID,
    date_from: date,
    date_to: date,
    include_profit: bool,
) -> dict:
    topup_rows = db.execute(
        select(
            ReloadTopup.brand_id,
            ReloadTopup.source,
            func.sum(ReloadTopup.amount),
        )
        .where(
            ReloadTopup.branch_id == branch_id,
            ReloadTopup.business_date.between(date_from, date_to),
        )
        .group_by(ReloadTopup.brand_id, ReloadTopup.source)
    ).all()
    sale_rows = db.execute(
        select(
            ReloadCustomerSale.brand_id,
            ReloadCustomerSale.payment_method,
            func.sum(ReloadCustomerSale.amount),
        )
        .where(
            ReloadCustomerSale.branch_id == branch_id,
            ReloadCustomerSale.business_date.between(date_from, date_to),
        )
        .group_by(ReloadCustomerSale.brand_id, ReloadCustomerSale.payment_method)
    ).all()

    topups_by_brand: dict[str, Decimal] = {}
    drawer_total = ZERO
    owner_total = ZERO
    for brand_id, source, amount in topup_rows:
        key = _key(brand_id)
        value = money(amount)
        topups_by_brand[key] = topups_by_brand.get(key, ZERO) + value
        if source == "DRAWER":
            drawer_total += value
        elif source == "OWNER":
            owner_total += value

    sales_by_brand: dict[str, Decimal] = {}
    cash_total = ZERO
    online_total = ZERO
    for brand_id, method, amount in sale_rows:
        key = _key(brand_id)
        value = money(amount)
        sales_by_brand[key] = sales_by_brand.get(key, ZERO) + value
        if method == "CASH":
            cash_total += value
        elif method == "ONLINE":
            online_total += value

    brand_ids = sorted(set(topups_by_brand) | set(sales_by_brand))
    brands: dict[str, ReloadSimBrand] = {}
    if brand_ids:
        rows = db.scalars(
            select(ReloadSimBrand).where(
                ReloadSimBrand.id.in_([uuid.UUID(key) for key in brand_ids])
            )
        ).all()
        brands = {str(row.id): row for row in rows}

    total_topups = sum(topups_by_brand.values(), ZERO)
    total_sales = sum(sales_by_brand.values(), ZERO)

    per_brand = []
    for key in brand_ids:
        brand = brands.get(key)
        topups_amount = money(topups_by_brand.get(key, ZERO))
        sales_amount = money(sales_by_brand.get(key, ZERO))
        entry = {
            "brand_id": key,
            "brand_name": brand.name if brand else None,
            "topups_amount": topups_amount,
            "customer_sales_amount": sales_amount,
            "running_balance": money(topups_amount - sales_amount),
        }
        if include_profit:
            percent = brand.reload_profit_percent if brand else None
            entry["profit"] = (
                money(sales_amount * Decimal(percent) / Decimal("100"))
                if percent is not None
                else None
            )
        per_brand.append(entry)

    per_brand.sort(
        key=lambda row: ((row["brand_name"] or "").lower(), row["brand_id"])
    )

    return {
        "total_topups_amount": money(total_topups),
        "total_topups_drawer_amount": money(drawer_total),
        "total_topups_owner_amount": money(owner_total),
        "total_customer_sales_amount": money(total_sales),
        "total_customer_cash_amount": money(cash_total),
        "total_customer_online_amount": money(online_total),
        "per_brand": per_brand,
    }


def build_sim_dashboard(
    db: Session,
    *,
    branch_id: uuid.UUID,
    date_from: date,
    date_to: date,
    include_profit: bool,
) -> dict:
    buy_rows = db.execute(
        select(
            SimBuy.brand_id,
            func.sum(SimBuy.quantity),
            func.sum(SimBuy.total_cost),
        )
        .where(
            SimBuy.branch_id == branch_id,
            SimBuy.business_date.between(date_from, date_to),
        )
        .group_by(SimBuy.brand_id)
    ).all()
    sale_rows = db.execute(
        select(
            SimSale.brand_id,
            func.sum(SimSale.quantity),
            func.sum(SimSale.total_amount),
        )
        .where(
            SimSale.branch_id == branch_id,
            SimSale.business_date.between(date_from, date_to),
        )
        .group_by(SimSale.brand_id)
    ).all()

    buys: dict[str, tuple[int, Decimal]] = {}
    for brand_id, qty, amount in buy_rows:
        buys[_key(brand_id)] = (int(qty or 0), money(amount))
    sales: dict[str, tuple[int, Decimal]] = {}
    for brand_id, qty, amount in sale_rows:
        sales[_key(brand_id)] = (int(qty or 0), money(amount))

    brand_ids = sorted(set(buys) | set(sales))
    brands: dict[str, ReloadSimBrand] = {}
    if brand_ids:
        rows = db.scalars(
            select(ReloadSimBrand).where(
                ReloadSimBrand.id.in_([uuid.UUID(key) for key in brand_ids])
            )
        ).all()
        brands = {str(row.id): row for row in rows}

    total_buy_qty = 0
    total_sale_qty = 0
    total_buy_amount = ZERO
    total_sale_amount = ZERO
    per_brand = []
    for key in brand_ids:
        buy_qty, buy_amount = buys.get(key, (0, ZERO))
        sale_qty, sale_amount = sales.get(key, (0, ZERO))
        total_buy_qty += buy_qty
        total_sale_qty += sale_qty
        total_buy_amount += buy_amount
        total_sale_amount += sale_amount
        brand = brands.get(key)
        entry = {
            "brand_id": key,
            "brand_name": brand.name if brand else None,
            "buy_qty": buy_qty,
            "sale_qty": sale_qty,
            "stock_qty": buy_qty - sale_qty,
            "buy_amount": money(buy_amount),
            "sale_amount": money(sale_amount),
        }
        if include_profit:
            entry["profit"] = money(sale_amount - buy_amount)
        per_brand.append(entry)

    per_brand.sort(
        key=lambda row: ((row["brand_name"] or "").lower(), row["brand_id"])
    )

    result = {
        "total_buy_amount": money(total_buy_amount),
        "total_sale_amount": money(total_sale_amount),
        "total_stock_units": total_buy_qty - total_sale_qty,
        "per_brand": per_brand,
    }
    if include_profit:
        result["profit"] = money(total_sale_amount - total_buy_amount)
    return result


def wallet_balances(
    db: Session,
    *,
    branch_id: uuid.UUID,
    brand_id: uuid.UUID | None = None,
) -> list[dict]:
    """All-time per-brand wallet running balance (topups - customer sales)."""
    topups_stmt = (
        select(ReloadTopup.brand_id, func.sum(ReloadTopup.amount))
        .where(ReloadTopup.branch_id == branch_id)
        .group_by(ReloadTopup.brand_id)
    )
    sales_stmt = (
        select(ReloadCustomerSale.brand_id, func.sum(ReloadCustomerSale.amount))
        .where(ReloadCustomerSale.branch_id == branch_id)
        .group_by(ReloadCustomerSale.brand_id)
    )
    brands_stmt = select(ReloadSimBrand)
    if brand_id is not None:
        topups_stmt = topups_stmt.where(ReloadTopup.brand_id == brand_id)
        sales_stmt = sales_stmt.where(ReloadCustomerSale.brand_id == brand_id)
        brands_stmt = brands_stmt.where(ReloadSimBrand.id == brand_id)

    topups: dict[str, Decimal] = {}
    for row_brand_id, amount in db.execute(topups_stmt).all():
        topups[_key(row_brand_id)] = money(amount)
    sales: dict[str, Decimal] = {}
    for row_brand_id, amount in db.execute(sales_stmt).all():
        sales[_key(row_brand_id)] = money(amount)

    if brand_id is not None:
        brands_row = db.scalars(brands_stmt).all()
        brand_ids = [str(b.id) for b in brands_row]
    else:
        brand_ids = sorted(set(topups) | set(sales))
        brands_rows = (
            db.scalars(
                select(ReloadSimBrand)
                .where(ReloadSimBrand.id.in_([uuid.UUID(k) for k in brand_ids]))
            ).all()
            if brand_ids
            else []
        )
        brands_row = list(brands_rows)
    brand_map = {str(b.id): b for b in brands_row}

    out = []
    for key in brand_ids:
        brand = brand_map.get(key)
        topups_amount = money(topups.get(key, ZERO))
        sales_amount = money(sales.get(key, ZERO))
        out.append(
            {
                "brand_id": key,
                "brand_name": brand.name if brand else None,
                "topups_amount": topups_amount,
                "customer_sales_amount": sales_amount,
                "wallet_running_balance": money(topups_amount - sales_amount),
            }
        )
    out.sort(key=lambda row: ((row["brand_name"] or "").lower(), row["brand_id"]))
    return out
