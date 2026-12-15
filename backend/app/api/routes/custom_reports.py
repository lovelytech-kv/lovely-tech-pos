"""Admin-only custom report builder (Chunk 28).

An Admin chooses a report type and an ordered subset of whitelisted columns,
optionally saves a few validated filters, and can run the report at any time
against live data.

Security model
--------------
* ``report_type`` must be one of ``SALES`` / ``PURCHASES`` / ``REPAIRS`` /
  ``ITEMS``.
* Every column key is resolved through a static server-side mapping.  A key
  that is not in the mapping is rejected with 400 before any SQL is built.
* Filter keys and values are validated against static allow-lists.  User text
  is only ever passed as a bound parameter (``ilike``) and never concatenated
  into SQL.
* Every endpoint re-checks that the caller is an Admin; the saved rows are not
  branch-scoped because the shop runs one branch, but every query still filters
  on the caller's branch where the underlying table has a branch column.
"""
from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.api.deps import db_session, require_permission
from app.core.time import local_date_range_bounds
from app.models.inventory import Purchase, PurchaseLine, StockMovement
from app.models.master import Category, Item, Supplier, User
from app.models.sales import Customer, Payment, Repair, Sale
from app.models.saved_report import SavedReport

router = APIRouter(prefix='/reports/custom', tags=['custom-reports'])

REPORT_TYPES = ('SALES', 'PURCHASES', 'REPAIRS', 'ITEMS')
ROW_LIMIT = 5000

# Ordered label maps double as the execution whitelist.  Adding a column here
# is the only way to make it selectable from the UI.
COLUMNS: dict[str, tuple[tuple[str, str], ...]] = {
    'SALES': (
        ('invoice_no', 'Invoice No'),
        ('date', 'Date'),
        ('customer_name', 'Customer'),
        ('total_amount', 'Total Amount'),
        ('payment_method', 'Payment Method'),
        ('status', 'Status'),
        ('cashier_name', 'Cashier'),
        ('subtotal', 'Subtotal'),
        ('discount_total', 'Discount'),
        ('total_cost', 'Cost'),
        ('document_type', 'Document Type'),
    ),
    'PURCHASES': (
        ('purchase_date', 'Purchase Date'),
        ('reference_no', 'Reference'),
        ('supplier_name', 'Supplier'),
        ('item_code', 'Item Code'),
        ('description', 'Description'),
        ('quantity', 'Quantity'),
        ('unit_cost', 'Unit Cost'),
        ('line_total', 'Line Total'),
        ('status', 'Status'),
        ('notes', 'Notes'),
    ),
    'REPAIRS': (
        ('repair_no', 'Repair No'),
        ('date_in', 'Date In'),
        ('status', 'Status'),
        ('customer_name', 'Customer'),
        ('contact_no', 'Contact'),
        ('device_brand', 'Device Brand'),
        ('model', 'Model'),
        ('reported_fault', 'Reported Fault'),
        ('total_amount', 'Total Amount'),
        ('labour_amount', 'Labour'),
        ('final_amount', 'Final Amount'),
        ('advance_payment', 'Advance'),
        ('warranty_period', 'Warranty Period'),
        ('authorized_by', 'Authorized By'),
    ),
    'ITEMS': (
        ('item_code', 'Item Code'),
        ('description', 'Description'),
        ('brand', 'Brand'),
        ('model', 'Model'),
        ('category_name', 'Category'),
        ('sale_price', 'Sale Price'),
        ('stock', 'Stock'),
        ('low_stock_threshold', 'Low Stock Alert'),
        ('is_active', 'Active'),
        ('buy_cost', 'Buy Cost'),
    ),
}

COLUMN_KEYS = {kind: {key for key, _ in cols} for kind, cols in COLUMNS.items()}

FILTER_ALLOWED: dict[str, dict[str, set[str]]] = {
    'SALES': {
        'status': {'COMPLETED', 'VOID'},
        'payment_method': {'CASH', 'CARD', 'ONLINE'},
    },
    'PURCHASES': {
        'status': {'PENDING_COST', 'COMPLETED'},
    },
    'REPAIRS': {
        'status': {
            'RECEIVED', 'CHECKING', 'REPAIRING', 'WAITING FOR PART',
            'READY', 'DELIVERED', 'CANCELLED',
        },
    },
    'ITEMS': {
        'active': {'true', 'false'},
    },
}


class CustomReportIn(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    description: str | None = Field(default=None, max_length=1000)
    report_type: str = Field(min_length=1, max_length=32)
    columns: list[str] = Field(min_length=1, max_length=20)
    filters: dict[str, Any] | None = None


class CustomReportOut(BaseModel):
    report_id: UUID
    name: str
    description: str | None
    report_type: str
    columns: list[str]
    filters: dict[str, Any]
    created_by: UUID | None
    created_by_name: str | None
    created_at: datetime


def _require_admin(user: User) -> None:
    if user.role.code.upper() != 'ADMIN':
        raise HTTPException(403, 'Admin only')


def _clean_report_type(value: str) -> str:
    kind = str(value or '').strip().upper()
    if kind not in REPORT_TYPES:
        raise HTTPException(400, 'Report type must be SALES, PURCHASES, REPAIRS or ITEMS')
    return kind


def _clean_columns(report_type: str, raw: Any) -> list[str]:
    if not isinstance(raw, list) or not raw:
        raise HTTPException(400, 'Choose at least one column')
    allowed = COLUMN_KEYS[report_type]
    cleaned: list[str] = []
    for value in raw:
        if not isinstance(value, str) or value not in allowed:
            raise HTTPException(400, f'Unsupported column: {value}')
        if value not in cleaned:
            cleaned.append(value)
    if not cleaned:
        raise HTTPException(400, 'Choose at least one column')
    return cleaned


def _clean_filters(report_type: str, raw: Any) -> dict[str, Any]:
    if raw is None:
        return {}
    if not isinstance(raw, dict):
        raise HTTPException(400, 'Filters must be an object')
    allowed = FILTER_ALLOWED[report_type]
    cleaned: dict[str, Any] = {}
    for key, value in raw.items():
        if key == 'search':
            if not isinstance(value, str):
                raise HTTPException(400, 'Search filter must be text')
            text = value.strip()
            if text:
                cleaned['search'] = text[:120]
            continue
        if report_type == 'ITEMS' and key == 'category_id':
            if not isinstance(value, str):
                raise HTTPException(400, 'Category filter must be a valid id')
            cleaned['category_id'] = str(_validate_uuid(value, 'Category'))
            continue
        if key not in allowed:
            raise HTTPException(400, f'Unsupported filter: {key}')
        if value is None or value == '':
            continue
        text = str(value).strip()
        if text not in allowed[key]:
            raise HTTPException(400, f'Unsupported value for filter {key}: {text}')
        cleaned[key] = text
    return cleaned


def _validate_uuid(value: str, label: str) -> UUID:
    try:
        return UUID(str(value))
    except (ValueError, TypeError):
        raise HTTPException(400, f'{label} must be a valid id')


def _build_sales(branch_id, columns, filters, date_from, date_to):
    payment_method = (
        select(func.string_agg(Payment.payment_method, ', '))
        .where(Payment.sale_id == Sale.id)
        .correlate(Sale)
        .scalar_subquery()
    )
    exprs = {
        'invoice_no': Sale.invoice_no,
        'date': Sale.sale_datetime,
        'customer_name': Customer.name,
        'total_amount': Sale.grand_total,
        'payment_method': payment_method,
        'status': Sale.status,
        'cashier_name': User.display_name,
        'subtotal': Sale.subtotal,
        'discount_total': Sale.discount_total,
        'total_cost': Sale.total_cost,
        'document_type': Sale.document_type,
    }
    bound_start, bound_end = local_date_range_bounds(date_from, date_to)
    conditions = [
        Sale.branch_id == branch_id,
        Sale.sale_datetime >= bound_start,
        Sale.sale_datetime < bound_end,
    ]
    if filters.get('status'):
        conditions.append(Sale.status == filters['status'])
    if filters.get('payment_method'):
        conditions.append(
            Sale.id.in_(
                select(Payment.sale_id).where(
                    Payment.payment_method == filters['payment_method']
                )
            )
        )
    if filters.get('search'):
        term = f"%{filters['search']}%"
        conditions.append(or_(Sale.invoice_no.ilike(term), Customer.name.ilike(term)))
    stmt = (
        select(*[exprs[key].label(key) for key in columns])
        .select_from(Sale)
        .outerjoin(Customer, Customer.id == Sale.customer_id)
        .outerjoin(User, User.id == Sale.cashier_id)
        .where(*conditions)
        .order_by(Sale.sale_datetime.desc())
    )
    return stmt


def _build_purchases(branch_id, columns, filters, date_from, date_to):
    exprs = {
        'purchase_date': Purchase.purchase_date,
        'reference_no': Purchase.reference_no,
        'supplier_name': Supplier.name,
        'item_code': Item.item_code,
        'description': Item.description,
        'quantity': PurchaseLine.quantity,
        'unit_cost': PurchaseLine.unit_cost,
        'line_total': PurchaseLine.quantity * PurchaseLine.unit_cost,
        'status': Purchase.status,
        'notes': PurchaseLine.notes,
    }
    conditions = [
        Purchase.branch_id == branch_id,
        Purchase.purchase_date.between(date_from, date_to),
    ]
    if filters.get('status'):
        conditions.append(Purchase.status == filters['status'])
    if filters.get('search'):
        term = f"%{filters['search']}%"
        conditions.append(
            or_(
                Purchase.reference_no.ilike(term),
                Item.item_code.ilike(term),
                Item.description.ilike(term),
            )
        )
    stmt = (
        select(*[exprs[key].label(key) for key in columns])
        .select_from(PurchaseLine)
        .join(Purchase, Purchase.id == PurchaseLine.purchase_id)
        .join(Item, Item.id == PurchaseLine.item_id)
        .outerjoin(Supplier, Supplier.id == Purchase.supplier_id)
        .where(*conditions)
        .order_by(Purchase.purchase_date.desc(), Item.item_code)
    )
    return stmt


def _build_repairs(branch_id, columns, filters, date_from, date_to):
    exprs = {
        'repair_no': Repair.repair_no,
        'date_in': Repair.date_in,
        'status': Repair.status,
        'customer_name': Repair.customer_name,
        'contact_no': Repair.contact_no,
        'device_brand': Repair.device_brand,
        'model': Repair.model,
        'reported_fault': Repair.reported_fault,
        'total_amount': Repair.total_amount,
        'labour_amount': Repair.labour_amount,
        'final_amount': Repair.final_amount,
        'advance_payment': Repair.advance_payment,
        'warranty_period': Repair.warranty_period,
        'authorized_by': User.display_name,
    }
    bound_start, bound_end = local_date_range_bounds(date_from, date_to)
    conditions = [
        Repair.branch_id == branch_id,
        Repair.date_in >= bound_start,
        Repair.date_in < bound_end,
    ]
    if filters.get('status'):
        conditions.append(Repair.status == filters['status'])
    if filters.get('search'):
        term = f"%{filters['search']}%"
        conditions.append(
            or_(
                Repair.repair_no.ilike(term),
                Repair.customer_name.ilike(term),
                Repair.contact_no.ilike(term),
                Repair.device_brand.ilike(term),
                Repair.model.ilike(term),
            )
        )
    stmt = (
        select(*[exprs[key].label(key) for key in columns])
        .select_from(Repair)
        .outerjoin(User, User.id == Repair.authorized_by)
        .where(*conditions)
        .order_by(Repair.date_in.desc())
    )
    return stmt


def _build_items(branch_id, columns, filters):
    stock = (
        select(func.coalesce(func.sum(StockMovement.quantity_delta), 0))
        .where(
            StockMovement.item_id == Item.id,
            StockMovement.branch_id == branch_id,
        )
        .correlate(Item)
        .scalar_subquery()
    )
    exprs = {
        'item_code': Item.item_code,
        'description': Item.description,
        'brand': Item.brand,
        'model': Item.model,
        'category_name': Category.name,
        'sale_price': Item.master_sale_price,
        'stock': stock,
        'low_stock_threshold': Item.low_stock_threshold,
        'is_active': Item.is_active,
        'buy_cost': Item.buy_cost,
    }
    conditions = []
    if filters.get('active') in {'true', 'false'}:
        conditions.append(Item.is_active.is_(filters['active'] == 'true'))
    if filters.get('category_id'):
        conditions.append(Item.category_id == _validate_uuid(filters['category_id'], 'Category'))
    if filters.get('search'):
        term = f"%{filters['search']}%"
        conditions.append(
            or_(
                Item.item_code.ilike(term),
                Item.description.ilike(term),
                Item.brand.ilike(term),
                Item.model.ilike(term),
            )
        )
    stmt = (
        select(*[exprs[key].label(key) for key in columns])
        .select_from(Item)
        .outerjoin(Category, Category.id == Item.category_id)
        .where(*conditions)
        .order_by(Item.item_code)
    )
    return stmt


def _execute(
    db: Session,
    *,
    report_type: str,
    columns: list[str],
    filters: dict[str, Any],
    branch_id,
    date_from: date,
    date_to: date,
) -> tuple[list[dict[str, Any]], bool]:
    if report_type == 'SALES':
        stmt = _build_sales(branch_id, columns, filters, date_from, date_to)
    elif report_type == 'PURCHASES':
        stmt = _build_purchases(branch_id, columns, filters, date_from, date_to)
    elif report_type == 'REPAIRS':
        stmt = _build_repairs(branch_id, columns, filters, date_from, date_to)
    else:
        # ITEMS is a current snapshot; the date range is intentionally ignored.
        stmt = _build_items(branch_id, columns, filters)

    stmt = stmt.limit(ROW_LIMIT + 1)
    result = db.execute(stmt)
    raw_rows = result.fetchall()
    truncated = len(raw_rows) > ROW_LIMIT
    if truncated:
        raw_rows = raw_rows[:ROW_LIMIT]
    rows = [{key: row._mapping[key] for key in columns} for row in raw_rows]
    return rows, truncated


def _serialize_report(report: SavedReport, creator: str | None = None) -> CustomReportOut:
    return CustomReportOut(
        report_id=report.id,
        name=report.name,
        description=report.description,
        report_type=report.report_type,
        columns=list(report.columns_json or []),
        filters=dict(report.filters_json or {}),
        created_by=report.created_by,
        created_by_name=creator,
        created_at=report.created_at,
    )


@router.get('', response_model=list[CustomReportOut])
def list_saved_reports(
    user: User = Depends(require_permission('REPORT_VIEW')),
    db: Session = Depends(db_session),
):
    _require_admin(user)
    rows = db.execute(
        select(SavedReport, User.display_name)
        .outerjoin(User, User.id == SavedReport.created_by)
        .order_by(SavedReport.created_at.desc())
    ).all()
    return [_serialize_report(report, creator) for report, creator in rows]


@router.post('', response_model=CustomReportOut)
def create_saved_report(
    payload: CustomReportIn,
    user: User = Depends(require_permission('REPORT_VIEW')),
    db: Session = Depends(db_session),
):
    _require_admin(user)
    report_type = _clean_report_type(payload.report_type)
    columns = _clean_columns(report_type, payload.columns)
    filters = _clean_filters(report_type, payload.filters)
    name = payload.name.strip()
    if not name:
        raise HTTPException(400, 'Report name is required')
    report = SavedReport(
        name=name,
        description=(payload.description or '').strip() or None,
        columns_json=columns,
        filters_json=filters or None,
        report_type=report_type,
        created_by=user.id,
    )
    db.add(report)
    db.commit()
    db.refresh(report)
    return _serialize_report(report, user.display_name)


@router.delete('/{report_id}')
def delete_saved_report(
    report_id: UUID,
    user: User = Depends(require_permission('REPORT_VIEW')),
    db: Session = Depends(db_session),
):
    _require_admin(user)
    report = db.get(SavedReport, report_id)
    if report is None:
        raise HTTPException(404, 'Saved report not found')
    db.delete(report)
    db.commit()
    return {'report_id': str(report_id), 'deleted': True}


def _load_and_run(db: Session, user: User, report_id: UUID, date_from: date, date_to: date):
    if date_to < date_from:
        raise HTTPException(400, 'End date cannot be before start date')
    report = db.get(SavedReport, report_id)
    if report is None:
        raise HTTPException(404, 'Saved report not found')
    report_type = _clean_report_type(report.report_type)
    columns = _clean_columns(report_type, report.columns_json)
    filters = _clean_filters(report_type, report.filters_json)
    rows, truncated = _execute(
        db,
        report_type=report_type,
        columns=columns,
        filters=filters,
        branch_id=user.branch_id,
        date_from=date_from,
        date_to=date_to,
    )
    labels = dict(COLUMNS[report_type])
    return report, report_type, columns, filters, labels, rows, truncated


@router.get('/run')
def run_saved_report(
    report_id: UUID,
    date_from: date = Query(alias='from'),
    date_to: date = Query(alias='to'),
    user: User = Depends(require_permission('REPORT_VIEW')),
    db: Session = Depends(db_session),
):
    _require_admin(user)
    report, report_type, columns, filters, labels, rows, truncated = _load_and_run(
        db, user, report_id, date_from, date_to
    )
    return {
        'report_id': str(report.id),
        'name': report.name,
        'report_type': report_type,
        'columns': [{'key': key, 'label': labels[key]} for key in columns],
        'filters': filters,
        'rows': rows,
        'row_count': len(rows),
        'truncated': truncated,
        'from': date_from,
        'to': date_to,
    }


@router.get('/{report_id}/export/{file_format}')
def export_saved_report(
    report_id: UUID,
    file_format: str,
    date_from: date = Query(alias='from'),
    date_to: date = Query(alias='to'),
    user: User = Depends(require_permission('REPORT_VIEW')),
    db: Session = Depends(db_session),
):
    _require_admin(user)
    fmt = file_format.lower()
    if fmt not in {'xlsx', 'pdf'}:
        raise HTTPException(400, 'Format must be xlsx or pdf')
    report, _report_type, columns, _filters, labels, rows, _truncated = _load_and_run(
        db, user, report_id, date_from, date_to
    )

    table_rows: list[list[Any]] = [[labels[key] for key in columns]]
    for row in rows:
        line: list[Any] = []
        for key in columns:
            value = row.get(key)
            if isinstance(value, Decimal):
                value = float(value)
            elif isinstance(value, (date, datetime)):
                value = value.isoformat()
            elif value is None:
                value = ''
            line.append(value)
        table_rows.append(line)

    from io import BytesIO
    from fastapi.responses import StreamingResponse

    safe_name = ''.join(ch if ch.isalnum() or ch in '-_' else '-' for ch in report.name)[:40] or 'custom'
    filename = f'lovely-tech-custom-{safe_name}-{date_from}-to-{date_to}.{fmt}'
    buf = BytesIO()
    if fmt == 'xlsx':
        from openpyxl import Workbook
        wb = Workbook()
        ws = wb.active
        ws.title = 'Report'
        for line in table_rows:
            ws.append(line)
        wb.save(buf)
        media = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    else:
        from reportlab.lib import colors
        from reportlab.lib.pagesizes import A4, landscape
        from reportlab.lib.styles import getSampleStyleSheet
        from reportlab.platypus import Paragraph, SimpleDocTemplate, Table, TableStyle
        doc = SimpleDocTemplate(buf, pagesize=landscape(A4))
        styles = getSampleStyleSheet()
        data = [[str(value) for value in line] for line in table_rows]
        table = Table(data, repeatRows=1)
        table.setStyle(TableStyle([
            ('GRID', (0, 0), (-1, -1), 0.5, colors.black),
            ('BACKGROUND', (0, 0), (-1, 0), colors.lightgrey),
            ('FONTSIZE', (0, 0), (-1, -1), 7),
        ]))
        doc.build([
            Paragraph(f'Lovely Tech POS - {report.name}', styles['Title']),
            table,
        ])
        media = 'application/pdf'
    buf.seek(0)
    return StreamingResponse(
        buf,
        media_type=media,
        headers={'Content-Disposition': f'attachment; filename="{filename}"'},
    )
