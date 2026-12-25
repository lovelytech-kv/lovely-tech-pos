from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from sqlalchemy import select, func
from app.api.deps import db_session, require_permission
from app.core.time import local_date_range_bounds
from app.models.master import User
from app.schemas.api import DateRangeIn, ReportOut, TargetProgressQueryIn
from app.schemas.profit_separation import ProfitSeparationIn, ProfitSeparationOut
from app.services.reports import ReportService

router = APIRouter(prefix="/reports", tags=["reports"])


def _require_admin(user: User, report_name: str) -> None:
    """Profit/cost-bearing reports are never exported to a cashier."""
    if user.role.code.upper() != "ADMIN":
        raise HTTPException(403, f"{report_name} is Admin-only")


@router.post("/profit-separation", response_model=ProfitSeparationOut)
def profit_separation(payload: ProfitSeparationIn, user: User = Depends(require_permission("REPORT_VIEW")), db: Session = Depends(db_session)):
    """Chunk 8b — Admin-only business section profit separation report (read-only)."""
    _require_admin(user, "Profit separation report")
    if payload.date_from is None or payload.date_to is None:
        raise HTTPException(400, "date_from and date_to are required")
    if payload.date_to < payload.date_from:
        raise HTTPException(400, "End date cannot be before start date")
    from app.services.profit_separation import ProfitSeparationService
    return ProfitSeparationService(db).build(
        branch_id=user.branch_id,
        date_from=payload.date_from,
        date_to=payload.date_to,
    )


@router.post("/sales-summary", response_model=ReportOut)
def sales_summary(payload: DateRangeIn, user: User = Depends(require_permission("REPORT_VIEW")), db: Session = Depends(db_session)):
    if payload.end < payload.start:
        raise HTTPException(400, "End date cannot be before start date")
    s = ReportService(db).sales_summary(branch_id=user.branch_id, start=payload.start, end=payload.end)
    is_admin = user.role.code.upper() == "ADMIN"
    return ReportOut(start=payload.start, end=payload.end, sales_count=s.sales_count, sales_total=s.sales_total, cash_total=s.cash_total, card_total=s.card_total, online_total=s.online_total, cost_total=s.cost_total if is_admin else None, gross_profit=s.gross_profit if is_admin else None, expenses_total=s.expenses_total if is_admin else None, other_income_total=s.other_income_total if is_admin else None, net_profit=s.net_profit if is_admin else None, refunds_total=s.refunds_total if is_admin else None, return_charge_total=s.return_charge_total if is_admin else None, repair_income=s.repair_income, repair_profit=s.repair_profit if is_admin else None, damage_loss_total=s.damage_loss_total if is_admin else None)

@router.post('/sales')
def sales_report(payload: DateRangeIn, user: User = Depends(require_permission('REPORT_VIEW')), db: Session = Depends(db_session)):
    """E6 — completed sales rows for the selected range (same filter as sales-summary)."""
    if payload.end < payload.start:
        raise HTTPException(400, 'End date cannot be before start date')
    from app.models.sales import Sale, Customer
    from app.models.master import User as UserModel
    bound_start, bound_end = local_date_range_bounds(payload.start, payload.end)
    rows = db.execute(
        select(Sale, UserModel, Customer)
        .outerjoin(UserModel, UserModel.id == Sale.cashier_id)
        .outerjoin(Customer, Customer.id == Sale.customer_id)
        .where(
            Sale.branch_id == user.branch_id,
            Sale.sale_datetime >= bound_start,
            Sale.sale_datetime < bound_end,
            Sale.status == 'COMPLETED',
        )
        .order_by(Sale.sale_datetime.desc())
    ).all()
    return [
        {
            'sale_id': str(sale.id),
            'invoice_no': sale.invoice_no,
            'sale_datetime': sale.sale_datetime,
            'cashier_name': cashier.display_name if cashier else '',
            'customer_name': customer.name if customer else '',
            'grand_total': sale.grand_total,
        }
        for sale, cashier, customer in rows
    ]

@router.post('/target-progress')
def target_progress(payload: TargetProgressQueryIn, user: User = Depends(require_permission('REPORT_VIEW')), db: Session = Depends(db_session)):
    if payload.end < payload.start: raise HTTPException(400, 'End date cannot be before start date')
    from app.services.targets import TargetService
    is_admin = user.role.code.upper() == 'ADMIN'
    # Cashiers see only their own targets and branch-wide targets; admins see all or filter by user_id.
    if is_admin:
        filter_uid = payload.user_id
        include_branch = payload.user_id is None
    else:
        filter_uid = user.id
        include_branch = True
    rows = TargetService(db).progress(
        branch_id=user.branch_id, start=payload.start, end=payload.end,
        user_id=filter_uid, include_branch_wide=include_branch,
    )
    return [
        {
            'target_id': str(x.target_id),
            'user_id': str(x.user_id) if x.user_id else None,
            'user_name': x.user_name,
            'period_type': x.period_type,
            'period_start': x.period_start,
            'period_end': x.period_end,
            'target_type': x.target_type,
            'target_value': x.target_value if is_admin or x.target_type not in {'ITEM_SALES_PROFIT', 'REPAIR_PROFIT'} else None,
            'achieved': x.achieved if is_admin or x.target_type not in {'ITEM_SALES_PROFIT', 'REPAIR_PROFIT'} else None,
            'percentage': x.percentage if is_admin or x.target_type not in {'ITEM_SALES_PROFIT', 'REPAIR_PROFIT'} else None,
        }
        for x in rows
    ]


@router.post('/target-history')
def target_history(payload: DateRangeIn, user: User = Depends(require_permission('REPORT_VIEW')), db: Session = Depends(db_session)):
    if payload.end < payload.start: raise HTTPException(400, 'End date cannot be before start date')
    if user.role.code.upper() != 'ADMIN': raise HTTPException(403, 'Admin only')
    from app.models.master import TargetProgressSnapshot
    rows=db.scalars(select(TargetProgressSnapshot).where(TargetProgressSnapshot.branch_id==user.branch_id, TargetProgressSnapshot.period_end.between(payload.start,payload.end)).order_by(TargetProgressSnapshot.period_end.desc(),TargetProgressSnapshot.target_type)).all()
    return [{'snapshot_id':str(x.id),'target_id':str(x.target_id),'target_version':x.target_version,'target_type':x.target_type,'target_value':x.target_value,'achieved':x.achieved_value,'percentage':x.percentage,'period_type':x.period_type,'period_start':x.period_start,'period_end':x.period_end,'captured_at':x.captured_at,'captured_by':str(x.captured_by) if x.captured_by else None} for x in rows]


@router.post('/cashiers')
def cashier_summary(payload: DateRangeIn, user: User = Depends(require_permission('REPORT_VIEW')), db: Session = Depends(db_session)):
    if payload.end < payload.start: raise HTTPException(400, 'End date cannot be before start date')
    if user.role.code.upper() != 'ADMIN': raise HTTPException(403, 'Admin only')
    return [ {'cashier_id':str(x.cashier_id),'cashier_name':x.cashier_name,'sales_count':x.sales_count,'sales_total':x.sales_total,'cost_total':x.cost_total,'gross_profit':x.gross_profit} for x in ReportService(db).cashier_summary(branch_id=user.branch_id,start=payload.start,end=payload.end) ]

@router.post('/cash-in-hands')
def cash_in_hands(payload: DateRangeIn, user: User = Depends(require_permission('CASH_HANDS_VIEW')), db: Session = Depends(db_session)):
    if payload.end < payload.start: raise HTTPException(400, 'End date cannot be before start date')
    value = ReportService(db).cash_in_hands(branch_id=user.branch_id, start=payload.start, end=payload.end)
    return {'start':payload.start,'end':payload.end,'cash_in_hands':value}

@router.post('/comparison')
def report_comparison(payload: DateRangeIn, user: User = Depends(require_permission('REPORT_VIEW')), db: Session = Depends(db_session)):
    if payload.end < payload.start: raise HTTPException(400, 'End date cannot be before start date')
    from datetime import timedelta
    import calendar
    from datetime import date as _date
    span=(payload.end-payload.start).days+1
    prev_end=payload.start-timedelta(days=1); prev_start=prev_end-timedelta(days=span-1)
    s0,e0=payload.start,payload.end
    if s0.day==1 and e0==_date(e0.year,e0.month,calendar.monthrange(e0.year,e0.month)[1]):
        if s0.month==e0.month and s0.year==e0.year:      # a calendar month -> previous calendar month
            prev_end=s0-timedelta(days=1); prev_start=prev_end.replace(day=1)
        elif s0.month==1 and e0.month==12 and s0.year==e0.year:   # a calendar year -> previous year
            prev_start=_date(s0.year-1,1,1); prev_end=_date(s0.year-1,12,31)
    current=ReportService(db).sales_summary(branch_id=user.branch_id,start=payload.start,end=payload.end)
    previous=ReportService(db).sales_summary(branch_id=user.branch_id,start=prev_start,end=prev_end)
    # Cashiers receive the sales comparison only.  Gross/net profit is buy-cost
    # derived and must never leave the server for a non-Admin session.
    is_admin=user.role.code.upper()=='ADMIN'
    current_out={'start':payload.start,'end':payload.end,'sales_total':current.sales_total,'sales_count':current.sales_count}
    previous_out={'start':prev_start,'end':prev_end,'sales_total':previous.sales_total,'sales_count':previous.sales_count}
    if is_admin:
        current_out['gross_profit']=current.gross_profit
        current_out['net_profit']=current.net_profit
        previous_out['gross_profit']=previous.gross_profit
        previous_out['net_profit']=previous.net_profit
    return {'current':current_out,'previous':previous_out}

@router.post('/stock-age')
def stock_age(payload: DateRangeIn, user: User = Depends(require_permission('STOCK_VIEW')), db: Session = Depends(db_session)):
    _require_admin(user, 'Stock age report')
    from app.models.inventory import PurchaseLot
    from app.models.master import Item
    from datetime import date
    as_of=payload.end
    rows=db.execute(select(PurchaseLot,Item).join(Item,Item.id==PurchaseLot.item_id).where(PurchaseLot.branch_id==user.branch_id,PurchaseLot.remaining_quantity>0).order_by(PurchaseLot.lot_date,Item.item_code)).all()
    return [{'item_id':str(item.id),'item_code':item.item_code,'description':item.description,'lot_id':str(lot.id),'lot_date':lot.lot_date,'remaining_quantity':lot.remaining_quantity,'unit_cost':lot.unit_cost,'age_days':(as_of-lot.lot_date).days} for lot,item in rows]

@router.post('/purchases')
def purchase_report(payload: DateRangeIn, user: User = Depends(require_permission('REPORT_VIEW')), db: Session = Depends(db_session)):
    _require_admin(user, 'Purchase report')
    from app.models.inventory import Purchase, PurchaseLine
    rows=db.execute(select(Purchase.purchase_date,Purchase.reference_no,PurchaseLine.item_id,PurchaseLine.quantity,PurchaseLine.unit_cost).join(PurchaseLine,PurchaseLine.purchase_id==Purchase.id).where(Purchase.branch_id==user.branch_id,Purchase.purchase_date.between(payload.start,payload.end)).order_by(Purchase.purchase_date)).all()
    return [{'purchase_date':r.purchase_date,'reference_no':r.reference_no,'item_id':str(r.item_id),'quantity':r.quantity,'unit_cost':r.unit_cost} for r in rows]

@router.post('/repairs')
def repair_report(payload: DateRangeIn, user: User = Depends(require_permission('REPORT_VIEW')), db: Session = Depends(db_session)):
    from app.models.sales import Repair, RepairPayment
    payment_total=select(func.coalesce(func.sum(RepairPayment.amount),0)).where(RepairPayment.repair_id==Repair.id).scalar_subquery()
    bound_start, bound_end = local_date_range_bounds(payload.start, payload.end)
    rows=db.scalars(select(Repair).where(Repair.branch_id==user.branch_id,Repair.date_in>=bound_start,Repair.date_in<bound_end).order_by(Repair.date_in)).all()
    return [{'repair_id':str(r.id),'repair_no':r.repair_no,'date_in':r.date_in,'status':r.status,'total_amount':r.total_amount,'labour_amount':r.labour_amount,'payments_total':db.scalar(select(func.coalesce(func.sum(RepairPayment.amount),0)).where(RepairPayment.repair_id==r.id)) or 0} for r in rows]

@router.post('/warranty')
def warranty_report(payload: DateRangeIn, user: User = Depends(require_permission('REPORT_VIEW')), db: Session = Depends(db_session)):
    from app.models.warranty import WarrantyClaim
    bound_start, bound_end = local_date_range_bounds(payload.start, payload.end)
    rows=db.scalars(select(WarrantyClaim).where(WarrantyClaim.branch_id==user.branch_id,WarrantyClaim.created_at>=bound_start,WarrantyClaim.created_at<bound_end).order_by(WarrantyClaim.created_at)).all()
    return [{'claim_id':str(x.id),'claim_no':x.claim_no,'item_id':str(x.item_id),'quantity':x.holding_quantity,'decision':x.admin_decision,'outcome':x.replacement_outcome,'created_at':x.created_at} for x in rows]

@router.post('/cash-drawer')
def cash_drawer_report(payload: DateRangeIn, user: User = Depends(require_permission('DAY_MANAGE')), db: Session = Depends(db_session)):
    _require_admin(user, 'Cash drawer report')
    from app.models.finance import DaySession, DayEnd
    rows=db.execute(select(DaySession,DayEnd).join(DayEnd,DayEnd.day_session_id==DaySession.id).where(DaySession.branch_id==user.branch_id,DaySession.business_date.between(payload.start,payload.end)).order_by(DaySession.business_date)).all()
    return [{'business_date':day.business_date,'opening_cash':day.opening_cash,'expected_cash':end.expected_cash,'actual_cash':end.actual_cash,'difference':end.difference,'reload_total':end.reload_total,'reason':end.reason} for day,end in rows]

@router.post('/export/{report_type}/{file_format}')
def export_report(report_type: str, file_format: str, payload: DateRangeIn, user: User = Depends(require_permission('REPORT_VIEW')), db: Session = Depends(db_session)):
    if payload.end < payload.start:
        raise HTTPException(400,'End date cannot be before start date')
    fmt=file_format.lower()
    if fmt not in {'xlsx','pdf'}:
        raise HTTPException(400,'Format must be xlsx or pdf')
    report_type=report_type.lower()
    is_admin=user.role.code.upper()=='ADMIN'
    rows: list[tuple[str, object]] = []

    if report_type=='profit':
        if not is_admin: raise HTTPException(403,'Admin only')
        if (payload.end-payload.start).days+1 > 366: raise HTTPException(400,'Date range cannot exceed 366 days')
        from app.services import ledger_reports
        summary=ledger_reports.build_summary(db,branch_id=user.branch_id,date_from=payload.start,date_to=payload.end)
        b=summary.profit.breakdown
        rows=[('Metric','Amount'),
              ('Revenue',b.revenue),('COGS',b.cogs),('Expenses',b.expenses),('Losses',b.losses),
              ('Other Income',b.other_income),('Return Charge Income',b.return_charge_income),
              ('Revenue Reversal',b.revenue_reversal),('COGS Reversal',b.cogs_reversal),
              ('Expense Reversal',b.expense_reversal),('',''),('Net Profit',summary.profit.amount),
              ('',''),('Date','Profit')]
        rows += [(str(day.date),day.amount) for day in summary.profit.by_day]
    elif report_type=='sales':
        from app.models.sales import Sale, Customer
        from app.models.master import User as UserModel
        rows=[('Invoice','Date','Cashier','Customer','Total')]
        bound_start, bound_end = local_date_range_bounds(payload.start, payload.end)
        data=db.execute(
            select(Sale, UserModel, Customer)
            .outerjoin(UserModel, UserModel.id == Sale.cashier_id)
            .outerjoin(Customer, Customer.id == Sale.customer_id)
            .where(
                Sale.branch_id == user.branch_id,
                Sale.sale_datetime >= bound_start,
                Sale.sale_datetime < bound_end,
                Sale.status == 'COMPLETED',
            )
            .order_by(Sale.sale_datetime.desc())
        ).all()
        rows += [
            (r.invoice_no, str(r.sale_datetime), u.display_name if u else '', c.name if c else '', r.grand_total)
            for r, u, c in data
        ]
        s=ReportService(db).sales_summary(branch_id=user.branch_id,start=payload.start,end=payload.end)
        rows.append(('', '', '', '', ''))
        rows += [
            ('Sales Total', s.sales_total, '', '', ''),
            ('Bills', s.sales_count, '', '', ''),
            ('Cash', s.cash_total, '', '', ''),
            ('Card', s.card_total, '', '', ''),
            ('Online', s.online_total, '', '', ''),
        ]
        if is_admin:
            rows += [
                ('Cost', s.cost_total, '', '', ''),
                ('Gross Profit', s.gross_profit, '', '', ''),
                ('Refunds', s.refunds_total, '', '', ''),
                ('Return Charges', s.return_charge_total, '', '', ''),
                ('Expenses', s.expenses_total, '', '', ''),
                ('Other Income', s.other_income_total, '', '', ''),
                ('Net Profit', s.net_profit, '', '', ''),
            ]
    elif report_type=='cash-in-hands':
        if not is_admin: raise HTTPException(403,'Admin only')
        if (payload.end-payload.start).days+1 > 366: raise HTTPException(400,'Date range cannot exceed 366 days')
        from app.services import ledger_reports
        summary=ledger_reports.build_summary(db,branch_id=user.branch_id,date_from=payload.start,date_to=payload.end)
        b=summary.cash_in_hands.breakdown
        rows=[('Metric','Amount'),
              ('Cash In',b.cash_in),('Non-Cash In',b.non_cash_in),
              ('Cash Out',b.cash_out),('Non-Cash Out',b.non_cash_out),
              ('',''),('Cash In Hands',summary.cash_in_hands.amount),
              ('',''),('Date','Cash In Hands')]
        rows += [(str(day.date),day.amount) for day in summary.cash_in_hands.by_day]
    elif report_type=='cash-flow':
        if not is_admin: raise HTTPException(403,'Admin only')
        if (payload.end-payload.start).days+1 > 366: raise HTTPException(400,'Date range cannot exceed 366 days')
        from app.services import ledger_reports
        summary=ledger_reports.build_summary(db,branch_id=user.branch_id,date_from=payload.start,date_to=payload.end)
        rows=[('Method','In','Out','Net')]
        for label,bucket in (('Cash',summary.cash_flow.cash),('Card',summary.cash_flow.card),('Online',summary.cash_flow.online),('Total',summary.cash_flow.total)):
            rows.append((label,bucket.inflow,bucket.outflow,bucket.net))
    elif report_type=='purchases':
        if not is_admin: raise HTTPException(403,'Admin only')
        from app.models.inventory import Purchase, PurchaseLine
        rows=[('Date', 'Reference', 'Item ID', 'Quantity', 'Unit Cost')]
        data=db.execute(select(Purchase.purchase_date,Purchase.reference_no,PurchaseLine.item_id,PurchaseLine.quantity,PurchaseLine.unit_cost).join(PurchaseLine,PurchaseLine.purchase_id==Purchase.id).where(Purchase.branch_id==user.branch_id,Purchase.purchase_date.between(payload.start,payload.end)).order_by(Purchase.purchase_date)).all()
        rows += [(str(r.purchase_date),r.reference_no or '',str(r.item_id),r.quantity,r.unit_cost) for r in data]
    elif report_type=='repairs':
        from app.models.sales import Repair, RepairPayment
        rows=[('Repair No','Date In','Status','Total Amount','Labour Amount','Payments Total')]
        bound_start, bound_end = local_date_range_bounds(payload.start, payload.end)
        repairs=db.scalars(select(Repair).where(Repair.branch_id==user.branch_id,Repair.date_in>=bound_start,Repair.date_in<bound_end).order_by(Repair.date_in)).all()
        rows += [(r.repair_no,str(r.date_in),r.status,r.total_amount,r.labour_amount,db.scalar(select(func.coalesce(func.sum(RepairPayment.amount),0)).where(RepairPayment.repair_id==r.id)) or 0) for r in repairs]
    elif report_type=='warranty':
        from app.models.warranty import WarrantyClaim
        rows=[('Claim No','Created','Item ID','Quantity','Decision','Outcome')]
        bound_start, bound_end = local_date_range_bounds(payload.start, payload.end)
        claims=db.scalars(select(WarrantyClaim).where(WarrantyClaim.branch_id==user.branch_id,WarrantyClaim.created_at>=bound_start,WarrantyClaim.created_at<bound_end).order_by(WarrantyClaim.created_at)).all()
        rows += [(x.claim_no,str(x.created_at),str(x.item_id),x.holding_quantity,x.admin_decision or '',x.replacement_outcome or '') for x in claims]
    elif report_type=='stock':
        from app.models.master import Item
        from app.models.inventory import StockMovement
        rows=[('Item Code','Description','Stock','Active')]
        data=db.execute(select(Item.item_code,Item.description,func.coalesce(func.sum(StockMovement.quantity_delta),0),Item.is_active).outerjoin(StockMovement,(StockMovement.item_id==Item.id)&(StockMovement.branch_id==user.branch_id)).where(Item.is_active.is_(True)).group_by(Item.id).order_by(Item.item_code)).all()
        rows += [(r[0],r[1],r[2],r[3]) for r in data]
    elif report_type=='cash-drawer':
        if not is_admin: raise HTTPException(403,'Admin only')
        if (payload.end-payload.start).days+1 > 366: raise HTTPException(400,'Date range cannot exceed 366 days')
        from app.models.finance import DaySession, DayEnd
        from app.services import ledger_reports
        summary=ledger_reports.build_summary(db,branch_id=user.branch_id,date_from=payload.start,date_to=payload.end)
        sessions={day.business_date:(day,end) for day,end in db.execute(
            select(DaySession,DayEnd).outerjoin(DayEnd,DayEnd.day_session_id==DaySession.id).where(
                DaySession.branch_id==user.branch_id,
                DaySession.business_date.between(payload.start,payload.end),
            )).all()}
        rows=[('Date','Opening','Inflow','Outflow','Reload','Net Drawer','Expected','Actual','Difference')]
        for item in summary.cash_drawer.by_day:
            day,end=sessions.get(item.date,(None,None))
            rows.append((str(item.date),day.opening_cash if day else '',item.inflow,item.outflow,
                         item.reload,item.amount,end.expected_cash if end else '',
                         end.actual_cash if end else '',end.difference if end else ''))
        rows.append(('Total','','','','',summary.cash_drawer.amount,'','',''))
    else:
        raise HTTPException(400,'Unsupported report export type')

    from io import BytesIO
    from fastapi.responses import StreamingResponse
    filename=f'lovely-tech-{report_type}-{payload.start}-to-{payload.end}.{fmt}'
    buf=BytesIO()
    if fmt=='xlsx':
        from openpyxl import Workbook
        wb=Workbook(); ws=wb.active; ws.title='Report'
        for row in rows: ws.append([float(v) if hasattr(v,'as_tuple') else v for v in row])
        wb.save(buf); media='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    else:
        from reportlab.platypus import SimpleDocTemplate, Table, TableStyle, Paragraph
        from reportlab.lib import colors
        from reportlab.lib.pagesizes import A4, landscape
        from reportlab.lib.styles import getSampleStyleSheet
        doc=SimpleDocTemplate(buf,pagesize=landscape(A4)); styles=getSampleStyleSheet()
        data=[[str(v) for v in row] for row in rows]
        table=Table(data,repeatRows=1)
        table.setStyle(TableStyle([('GRID',(0,0),(-1,-1),0.5,colors.black),('BACKGROUND',(0,0),(-1,0),colors.lightgrey),('FONTSIZE',(0,0),(-1,-1),8)]))
        doc.build([Paragraph(f'Lovely Tech POS — {report_type.replace("-"," ").title()}',styles['Title']),table]); media='application/pdf'
    buf.seek(0)
    return StreamingResponse(buf,media_type=media,headers={'Content-Disposition':f'attachment; filename="{filename}"'})

