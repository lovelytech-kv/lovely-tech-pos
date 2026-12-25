from __future__ import annotations
from dataclasses import dataclass
from datetime import date, datetime, timezone
from decimal import Decimal
from sqlalchemy import select, func, or_
from sqlalchemy.orm import Session
from app.core.time import local_date_range_bounds
from app.models.master import Target, TargetProgressSnapshot, User
from app.models.sales import Sale, SaleLine, Repair, RepairPart

@dataclass(frozen=True)
class TargetProgress:
    target_id: object
    target_type: str
    target_value: Decimal
    achieved: Decimal
    percentage: Decimal
    user_id: object = None
    user_name: str | None = None
    period_type: str | None = None
    period_start: date | None = None
    period_end: date | None = None

class TargetService:
    def __init__(self, session: Session): self.session=session
    def snapshot_completed_periods(self, *, branch_id, as_of: date, captured_by=None):
        """Persist immutable progress snapshots for targets whose period has ended."""
        targets=self.session.scalars(select(Target).where(Target.branch_id==branch_id, Target.period_end<=as_of)).all()
        created=[]
        for t in targets:
            existing=self.session.scalar(select(TargetProgressSnapshot).where(TargetProgressSnapshot.target_id==t.id, TargetProgressSnapshot.target_version==t.version))
            if existing:
                continue
            progress=self.progress(branch_id=branch_id,start=t.period_start,end=t.period_end)
            current=next((x for x in progress if x.target_id==t.id),None)
            if current is None:
                continue
            row=TargetProgressSnapshot(target_id=t.id,branch_id=t.branch_id,target_version=t.version,target_type=t.target_type,target_value=current.target_value,achieved_value=current.achieved,percentage=current.percentage,period_type=t.period_type,period_start=t.period_start,period_end=t.period_end,captured_at=datetime.now(timezone.utc),captured_by=captured_by)
            self.session.add(row); created.append(row)
        self.session.flush()
        return created

    def progress(self, *, branch_id, start:date, end:date, user_id=None, include_branch_wide: bool = True):
        stmt = select(Target).where(
            Target.branch_id == branch_id,
            Target.period_start <= end,
            Target.period_end >= start,
        )
        if user_id is not None:
            if include_branch_wide:
                stmt = stmt.where(or_(Target.user_id == user_id, Target.user_id.is_(None)))
            else:
                stmt = stmt.where(Target.user_id == user_id)
        targets = self.session.scalars(stmt.order_by(Target.period_start.desc(), Target.target_type)).all()
        user_ids = {t.user_id for t in targets if t.user_id is not None}
        user_names: dict = {}
        if user_ids:
            for u in self.session.scalars(select(User).where(User.id.in_(user_ids))).all():
                user_names[u.id] = u.display_name or u.username
        out=[]
        for t in targets:
            code=t.target_type
            # Progress is cumulative for the target's own period. A weekly,
            # monthly or yearly target opened on the dashboard must show
            # period-to-date progress, not just the single-day query window.
            period_start = t.period_start
            period_end = min(t.period_end, end)
            bound_start,bound_end=local_date_range_bounds(period_start,period_end)
            sale_filters = [
                Sale.branch_id == branch_id,
                Sale.sale_datetime >= bound_start,
                Sale.sale_datetime < bound_end,
                Sale.status == 'COMPLETED',
            ]
            if t.user_id is not None:
                sale_filters.append(Sale.cashier_id == t.user_id)
            sales_q = select(func.coalesce(func.sum(Sale.grand_total), 0)).where(*sale_filters)
            sales_cost_q = select(func.coalesce(func.sum(Sale.total_cost), 0)).where(*sale_filters)
            if code=='SALES_AMOUNT': achieved=Decimal(self.session.scalar(sales_q) or 0)
            elif code=='ITEM_SALES_PROFIT': achieved=Decimal(self.session.scalar(sales_q) or 0)-Decimal(self.session.scalar(sales_cost_q) or 0)
            elif code=='BILLS_COUNT': achieved=Decimal(self.session.scalar(select(func.count(Sale.id)).where(*sale_filters)) or 0)
            elif code=='ITEMS_SOLD_COUNT': achieved=Decimal(self.session.scalar(select(func.coalesce(func.sum(SaleLine.quantity),0)).join(Sale,Sale.id==SaleLine.sale_id).where(*sale_filters)) or 0)
            elif code=='REPAIR_INCOME': achieved=Decimal(self.session.scalar(select(func.coalesce(func.sum(Repair.final_amount),0)).where(Repair.branch_id==branch_id,Repair.date_in>=bound_start,Repair.date_in<bound_end,Repair.status.in_(['DELIVERED','RETURNED TO CUSTOMER']))) or 0)
            elif code=='REPAIR_PROFIT':
                achieved=Decimal(self.session.scalar(select(func.coalesce(func.sum(Repair.final_amount),0)).where(Repair.branch_id==branch_id,Repair.date_in>=bound_start,Repair.date_in<bound_end,Repair.status.in_(['DELIVERED','RETURNED TO CUSTOMER']))) or 0)
                part_cost=Decimal(self.session.scalar(select(func.coalesce(func.sum(RepairPart.fifo_cost),0)).join(Repair,Repair.id==RepairPart.repair_id).where(Repair.branch_id==branch_id,Repair.date_in>=bound_start,Repair.date_in<bound_end,Repair.status.in_(['DELIVERED','RETURNED TO CUSTOMER']))) or 0)
                achieved-=part_cost
            else: achieved=Decimal('0')
            target=Decimal(t.target_value)
            pct=(achieved/target*100) if target>0 else Decimal('0')
            out.append(TargetProgress(
                t.id, code, target, achieved, pct,
                user_id=t.user_id,
                user_name=user_names.get(t.user_id) if t.user_id else None,
                period_type=t.period_type,
                period_start=t.period_start,
                period_end=t.period_end,
            ))
        return out
