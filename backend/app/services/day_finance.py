from __future__ import annotations
import uuid
from dataclasses import dataclass
from datetime import date, datetime, timezone
from decimal import Decimal, ROUND_HALF_UP
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from app.models.finance import DayEnd, DaySession, OtherCashIn, ReloadEntry
from app.core.time import local_day_bounds
from app.models.sales import Payment, RepairPayment, CreditSettlement, Repair, ReturnPayment, Return, Expense, OtherIncome
from app.services.ledger import (
    build_other_cash_in_movements,
    build_reload_movements,
    post_ledger_entries,
)

CENT=Decimal('0.01')
ZERO=Decimal('0')
class DayFinanceError(ValueError): pass
class DaySessionConflictError(DayFinanceError): pass
@dataclass(frozen=True)
class DayStartResult:
    day_session_id: uuid.UUID
    business_date: date
    opening_cash: Decimal
@dataclass(frozen=True)
class DayEndResult:
    day_session_id: uuid.UUID
    expected_cash: Decimal
    actual_cash: Decimal | None
    difference: Decimal | None

class DayFinanceService:
    CASH_METHOD='CASH'
    DENOMINATIONS = (5000, 2000, 1000, 500, 100, 50, 20)

    def __init__(self, session: Session): self.session=session

    @classmethod
    def validate_denominations(cls, denominations: dict | None, expected: Decimal, *, field_name: str) -> dict[str, int]:
        values = denominations or {}
        normalized: dict[str, int] = {}
        for key, value in values.items():
            try:
                denom = int(key)
            except (TypeError, ValueError) as exc:
                raise DayFinanceError(f"Invalid denomination: {key}") from exc
            if denom not in cls.DENOMINATIONS:
                raise DayFinanceError(f"Unsupported denomination: {denom}")
            if isinstance(value, bool) or int(value) != value or value < 0:
                raise DayFinanceError(f"{field_name} denomination counts must be non-negative integers")
            normalized[str(denom)] = int(value)
        total = sum(Decimal(k) * Decimal(v) for k, v in normalized.items())
        if cls.money(total) != cls.money(expected):
            raise DayFinanceError(f"{field_name} denominations total must equal Rs. {cls.money(expected):.2f}")
        return normalized
    @staticmethod
    def money(v: Decimal)->Decimal: return Decimal(v).quantize(CENT, rounding=ROUND_HALF_UP)
    def _open(self, branch_id, business_date):
        # Shift End deliberately leaves the day in SHIFT_ENDED so Admin can
        # continue it, correct it, or run the proper Day End.  There is no lazy
        # auto-close on the next API call: closing a day is an audited Admin
        # action that records expected cash, actual cash and the difference in
        # a DayEnd row.  Auto-closing here would silently discard a cash
        # difference and leave no Day End record to reconcile.
        return self.session.scalar(select(DaySession).where(DaySession.branch_id==branch_id,DaySession.business_date==business_date,DaySession.status.in_(['OPEN','SHIFT_ENDED'])).with_for_update())
    def start_day(self, *, branch_id, user_id, business_date: date, opening_cash: Decimal, denominations=None, note=None):
        if opening_cash<ZERO: raise DayFinanceError('Opening cash cannot be negative')
        if self._open(branch_id,business_date): raise DaySessionConflictError('Business day is already open')
        normalized_denoms = self.validate_denominations(denominations, opening_cash, field_name='Opening cash')
        row=DaySession(branch_id=branch_id,business_date=business_date,started_at=datetime.now(timezone.utc),started_by=user_id,status='OPEN',opening_cash=self.money(opening_cash),opening_note=note,opening_denominations=normalized_denoms)
        try:
            with self.session.begin_nested():
                self.session.add(row); self.session.flush()
        except IntegrityError as exc:
            constraint = str(getattr(exc, 'orig', exc)).lower()
            if 'uq_day_sessions_branch_date' in constraint or 'day_sessions' in constraint:
                raise DaySessionConflictError('Business day is already open') from exc
            raise
        return DayStartResult(row.id,row.business_date,row.opening_cash)
    def continue_day(self, *, branch_id, business_date: date):
        row=self._open(branch_id,business_date)
        if not row: raise DayFinanceError('No open business day')
        if row.status=='SHIFT_ENDED': row.status='OPEN'; row.shift_end_at=None; row.shift_end_by=None
        return row
    def shift_end(self, *, branch_id, business_date, user_id, actual_cash: Decimal | None = None, denominations=None, is_admin: bool = False):
        row=self._open(branch_id,business_date)
        if not row: raise DayFinanceError('No open business day')
        if actual_cash is None:
            if not is_admin:
                raise DayFinanceError('Drawer cash count is required for Shift End')
            normalized_denoms = None
            actual = None
            expected = self.expected_cash(row)
            diff = None
        else:
            if actual_cash < ZERO:
                raise DayFinanceError('Actual cash cannot be negative')
            actual = self.money(actual_cash)
            normalized_denoms = self.validate_denominations(denominations, actual, field_name='Actual cash')
            expected = self.expected_cash(row)
            diff = self.money(actual - expected)
        row.status='SHIFT_ENDED'; row.shift_end_at=datetime.now(timezone.utc); row.shift_end_by=user_id
        from app.models.security import AuditLog
        self.session.add(AuditLog(
            branch_id=branch_id,
            actor_user_id=user_id,
            action_type='SHIFT_END',
            entity_type='DAY_SESSION',
            entity_id=row.id,
            timestamp=row.shift_end_at,
            after_json={
                'expected_cash': str(expected),
                'actual_cash': str(actual) if actual is not None else None,
                'difference': str(diff) if diff is not None else None,
                'denominations': normalized_denoms,
                'counted': actual is not None,
            },
            source_transaction_id=row.id,
        ))
        self.session.flush(); return row


    def correct_opening(self, *, day_session_id, user_id, version: int | None = None, opening_cash: Decimal, denominations: dict, reason: str):
        day=self.session.scalar(select(DaySession).where(DaySession.id==day_session_id).with_for_update())
        if not day or day.status not in {'OPEN','SHIFT_ENDED'}: raise DayFinanceError('Day is not open')
        if version is not None and day.version != version: raise DayFinanceError('Day session changed; reload before editing')
        if not reason.strip(): raise DayFinanceError('Correction reason is required')
        normalized=self.validate_denominations(denominations,opening_cash,field_name='Opening cash')
        old={'opening_cash':str(day.opening_cash),'opening_denominations':day.opening_denominations}
        day.opening_cash=self.money(opening_cash); day.opening_denominations=normalized; day.version += 1
        from app.models.security import AuditLog
        self.session.add(AuditLog(branch_id=day.branch_id,actor_user_id=user_id,action_type='DAY_OPENING_CORRECTED',entity_type='DAY_SESSION',entity_id=day.id,timestamp=datetime.now(timezone.utc),reason=reason,before_json=old,after_json={'opening_cash':str(day.opening_cash),'opening_denominations':normalized},source_transaction_id=day.id))
        self.session.flush(); return day

    def reopen_closed_day(self, *, branch_id, business_date: date, user_id):
        row=self.session.scalar(select(DaySession).where(DaySession.branch_id==branch_id,DaySession.business_date==business_date,DaySession.status=='CLOSED').order_by(DaySession.created_at.desc()).with_for_update())
        if not row: raise DayFinanceError('Closed business day not found')
        row.status='OPEN'; row.shift_end_at=None; row.shift_end_by=None
        self.session.add(__import__('app.models.security',fromlist=['AuditLog']).AuditLog(branch_id=branch_id,actor_user_id=user_id,action_type='DAY_REOPENED',entity_type='DAY_SESSION',entity_id=row.id,timestamp=datetime.now(timezone.utc),reason='Admin reopened closed business day',source_transaction_id=row.id))
        self.session.flush(); return row

    def add_reload(self, *, day_session_id, user_id, provider, amount, note=None, branch_id=None):
        if amount<=ZERO: raise DayFinanceError('Reload amount must be positive')
        if provider not in {'Dialog', 'Airtel', 'Mobitel', 'Hutch'}:
            raise DayFinanceError('Unsupported reload provider')
        if branch_id is None: raise DayFinanceError('Branch is required to record reload')
        day=self.session.scalar(select(DaySession).where(DaySession.id==day_session_id).with_for_update())
        if not day or day.status not in {'OPEN','SHIFT_ENDED'}: raise DayFinanceError('Day is not open')
        if day.branch_id != branch_id: raise DayFinanceError('Day session does not belong to this branch')
        existing=self.session.scalar(select(ReloadEntry).where(ReloadEntry.day_session_id==day.id).with_for_update())
        if existing is not None:
            raise DayFinanceError('Reload has already been entered for this business day')
        row=ReloadEntry(day_session_id=day.id,provider=provider,amount=self.money(amount),entered_by=user_id,note=note)
        self.session.add(row); self.session.flush()
        post_ledger_entries(self.session, build_reload_movements(row))
        return row
    def add_other_cash_in(self, *, branch_id,day_session_id,user_id,amount,note=None):
        if amount<=ZERO: raise DayFinanceError('Cash-in amount must be positive')
        row=OtherCashIn(branch_id=branch_id,day_session_id=day_session_id,transaction_datetime=datetime.now(timezone.utc),amount=self.money(amount),entered_by=user_id,note=note); self.session.add(row); self.session.flush()
        post_ledger_entries(self.session, build_other_cash_in_movements(row))
        return row
    def expected_cash(self, day: DaySession)->Decimal:
        from app.models.sales import Sale
        day_start, day_end = local_day_bounds(day.business_date)
        cash_sales=self.session.scalar(select(func.coalesce(func.sum(Payment.amount),0)).join(Sale,Sale.id==Payment.sale_id).where(Sale.branch_id==day.branch_id,Sale.status=='COMPLETED',Sale.sale_datetime>=day_start,Sale.sale_datetime<day_end,Payment.payment_method=='CASH')) or 0
        repair_cash=self.session.scalar(select(func.coalesce(func.sum(RepairPayment.amount),0)).join(Repair, Repair.id==RepairPayment.repair_id).where(Repair.branch_id==day.branch_id,RepairPayment.payment_datetime>=day_start,RepairPayment.payment_datetime<day_end,RepairPayment.payment_method=='CASH',RepairPayment.payment_type.in_(('RECEIPT','REVERSAL')))) or 0
        settlement_cash=self.session.scalar(select(func.coalesce(func.sum(CreditSettlement.amount),0)).where(CreditSettlement.branch_id==day.branch_id,CreditSettlement.settlement_datetime>=day_start,CreditSettlement.settlement_datetime<day_end,CreditSettlement.payment_method=='CASH')) or 0
        refund_cash=self.session.scalar(select(func.coalesce(func.sum(ReturnPayment.amount),0)).join(Return, Return.id==ReturnPayment.return_id).where(Return.branch_id==day.branch_id,ReturnPayment.payment_datetime>=day_start,ReturnPayment.payment_datetime<day_end,ReturnPayment.payment_method=='CASH',Return.status=='COMPLETED')) or 0
        reloads=self.session.scalar(select(func.coalesce(func.sum(ReloadEntry.amount),0)).where(ReloadEntry.day_session_id==day.id)) or 0
        other_cash=self.session.scalar(select(func.coalesce(func.sum(OtherCashIn.amount),0)).where(OtherCashIn.day_session_id==day.id)) or 0
        other_income_drawer=self.session.scalar(select(func.coalesce(func.sum(OtherIncome.amount),0)).where(OtherIncome.branch_id==day.branch_id,OtherIncome.income_date==day.business_date,OtherIncome.status=='APPROVED',OtherIncome.payment_method=='CASH',OtherIncome.deduct_from_drawer.is_(True))) or 0
        expense_drawer=self.session.scalar(select(func.coalesce(func.sum(Expense.amount),0)).where(Expense.branch_id==day.branch_id,Expense.expense_date==day.business_date,Expense.status=='APPROVED',Expense.payment_method=='CASH',Expense.deduct_from_drawer.is_(True))) or 0
        other=Decimal(other_cash)+Decimal(other_income_drawer)-Decimal(expense_drawer)
        pos_expected = self._pos_expected_cash(
            day, cash_sales, repair_cash, settlement_cash, refund_cash, reloads, other
        )
        # Chunk 7a - reload/SIM are separate from the POS ledger but still
        # affect the physical cash drawer for the business day.
        reload_sim = self._reload_sim_drawer_cash(day)
        return self.money(pos_expected + reload_sim)

    def _pos_expected_cash(self, day: DaySession, cash_sales, repair_cash, settlement_cash, refund_cash, reloads, other) -> Decimal:
        return self.money(day.opening_cash+Decimal(cash_sales)+Decimal(repair_cash)+Decimal(settlement_cash)-Decimal(refund_cash)+Decimal(reloads)+Decimal(other))

    def _reload_sim_drawer_cash(self, day: DaySession) -> Decimal:
        """Direct (non-ledger) reload/SIM drawer effect for one business day.

        The new tables store the shop-local business date directly, so the
        target ``day.business_date`` is the local calendar date produced by the
        Chunk 1.5 timezone helpers.
        """
        from app.models.reload_sim import (
            ReloadCustomerSale,
            ReloadTopup,
            SimBuy,
            SimSale,
        )
        customer_cash=self.session.scalar(select(func.coalesce(func.sum(ReloadCustomerSale.amount),0)).where(ReloadCustomerSale.branch_id==day.branch_id,ReloadCustomerSale.business_date==day.business_date,ReloadCustomerSale.payment_method=='CASH')) or 0
        topup_drawer=self.session.scalar(select(func.coalesce(func.sum(ReloadTopup.amount),0)).where(ReloadTopup.branch_id==day.branch_id,ReloadTopup.business_date==day.business_date,ReloadTopup.source=='DRAWER')) or 0
        sim_sale_cash=self.session.scalar(select(func.coalesce(func.sum(SimSale.total_amount),0)).where(SimSale.branch_id==day.branch_id,SimSale.business_date==day.business_date,SimSale.payment_method=='CASH')) or 0
        sim_buy_drawer=self.session.scalar(select(func.coalesce(func.sum(SimBuy.total_cost),0)).where(SimBuy.branch_id==day.branch_id,SimBuy.business_date==day.business_date,SimBuy.drawer_effect.is_(True))) or 0
        return Decimal(customer_cash)-Decimal(topup_drawer)+Decimal(sim_sale_cash)-Decimal(sim_buy_drawer)
    def end_day(self, *, day_session_id, user_id, version: int | None = None, actual_cash: Decimal | None = None, denominations=None, reason: str | None = None, note=None, is_admin: bool = False)->DayEndResult:
        day=self.session.scalar(select(DaySession).where(DaySession.id==day_session_id).with_for_update())
        if not day or day.status not in {'OPEN','SHIFT_ENDED'}: raise DayFinanceError('Day is not open')
        if version is not None and day.version != version: raise DayFinanceError('Day session changed; reload before editing')
        expected=self.expected_cash(day)
        if actual_cash is None:
            if not is_admin:
                raise DayFinanceError('Drawer cash count is required for Day End')
            actual = None
            diff = None
            normalized_denoms = None
        else:
            if actual_cash < ZERO:
                raise DayFinanceError('Actual cash cannot be negative')
            actual = self.money(actual_cash)
            diff = self.money(actual - expected)
            normalized_denoms = self.validate_denominations(denominations, actual, field_name='Actual cash')
        clean_reason = (str(reason).strip() if reason is not None else '') or None
        row=DayEnd(day_session_id=day.id,expected_cash=expected,actual_cash=actual,difference=diff,actual_denominations=normalized_denoms,reload_total=self.money(self.session.scalar(select(func.coalesce(func.sum(ReloadEntry.amount),0)).where(ReloadEntry.day_session_id==day.id)) or 0),reason=clean_reason,note=note,completed_by=user_id,completed_at=datetime.now(timezone.utc))
        self.session.add(row)
        from app.services.targets import TargetService
        TargetService(self.session).snapshot_completed_periods(branch_id=day.branch_id, as_of=day.business_date, captured_by=user_id)
        day.status='CLOSED'; day.version += 1; self.session.flush(); return DayEndResult(day.id,expected,actual,diff)

