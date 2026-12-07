from __future__ import annotations

import uuid
from datetime import datetime, timezone
from decimal import Decimal, ROUND_HALF_UP

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models.sales import Customer, Payment, Return, Sale, CreditSettlement
from app.services.numbering import NumberingService
from app.services.ledger import build_credit_settlement_movements, post_ledger_entries

CENT = Decimal("0.01")
ZERO = Decimal("0")


class SettlementError(ValueError):
    pass


class SettlementService:
    METHODS = {"CASH", "CARD", "ONLINE"}

    def __init__(self, session: Session):
        self.session = session

    @staticmethod
    def _money(value) -> Decimal:
        return Decimal(value or 0).quantize(CENT, rounding=ROUND_HALF_UP)

    def customer_outstanding(
        self, *, branch_id, customer_id, sale_id: uuid.UUID | None = None
    ) -> Decimal:
        """Current credit balance for one customer.

        A credit sale is a completed sale that was not fully paid at the time of
        sale.  Only the unpaid part of each such sale is credit, so a returned
        cash sale can never create a negative credit balance for the customer.

        Formula (per credit sale):
            unpaid = grand_total - sale payments
            credit = max(0, unpaid - completed returns for the sale)

        Customer outstanding:
            sum(credit) - credit settlements

        ``Return.refund_total`` is already net of any return charge and is
        reduced exactly once here.  A refund payment (cash paid back to the
        customer) is not subtracted again; it only moves cash, not the debt.
        """
        sale_stmt = select(Sale.id, Sale.grand_total).where(
            Sale.branch_id == branch_id,
            Sale.customer_id == customer_id,
            Sale.status == "COMPLETED",
        )
        if sale_id is not None:
            sale_stmt = sale_stmt.where(Sale.id == sale_id)
        sales = self.session.execute(sale_stmt).all()
        if not sales:
            return ZERO

        sale_ids = [row.id for row in sales]
        paid_rows = self.session.execute(
            select(Payment.sale_id, func.coalesce(func.sum(Payment.amount), 0))
            .where(Payment.sale_id.in_(sale_ids))
            .group_by(Payment.sale_id)
        ).all()
        paid_by_sale = {row[0]: Decimal(row[1] or 0) for row in paid_rows}

        return_rows = self.session.execute(
            select(Return.original_sale_id, func.coalesce(func.sum(Return.refund_total), 0))
            .where(
                Return.original_sale_id.in_(sale_ids),
                Return.status == "COMPLETED",
            )
            .group_by(Return.original_sale_id)
        ).all()
        returned_by_sale = {row[0]: Decimal(row[1] or 0) for row in return_rows}

        credit_total = ZERO
        for sid, grand_total in sales:
            unpaid = self._money(grand_total) - paid_by_sale.get(sid, ZERO)
            if unpaid <= ZERO:
                # Fully paid at sale time: a cash sale, not credit.  Its returns
                # are refunded through the drawer and must not offset other debt.
                continue
            returned = returned_by_sale.get(sid, ZERO)
            credit_total += max(ZERO, unpaid - returned)

        settled = self.session.scalar(
            select(func.coalesce(func.sum(CreditSettlement.amount), 0)).where(
                CreditSettlement.branch_id == branch_id,
                CreditSettlement.customer_id == customer_id,
            )
        ) or 0
        outstanding = credit_total - Decimal(settled)
        return max(ZERO, self._money(outstanding))

    def settle(
        self,
        *,
        branch_id,
        customer_id,
        user_id,
        amount,
        payment_method,
        sale_id=None,
        reference=None,
        proof_reference=None,
        idempotency_key=None,
    ):
        if amount <= 0:
            raise SettlementError("Settlement amount must be positive")
        if idempotency_key:
            existing = self.session.scalar(
                select(CreditSettlement)
                .where(CreditSettlement.idempotency_key == idempotency_key)
                .with_for_update()
            )
            if existing is not None:
                if (
                    existing.customer_id != customer_id
                    or existing.payment_method != payment_method.upper()
                    or Decimal(existing.amount) != Decimal(amount)
                    or existing.sale_id != sale_id
                    or existing.reference != reference
                ):
                    raise SettlementError(
                        "Idempotency key was already used for a different settlement"
                    )
                return existing
        method = payment_method.upper()
        if method not in self.METHODS:
            raise SettlementError("Unsupported payment method")
        customer = self.session.scalar(
            select(Customer)
            .where(Customer.id == customer_id, Customer.is_active.is_(True))
            .with_for_update()
        )
        if not customer:
            raise SettlementError("Customer not found")
        # Credit is the unpaid part of completed sales, less completed returns
        # and earlier credit settlements.  Returns must reduce the balance even
        # when the customer has not yet been refunded in cash.
        outstanding = self.customer_outstanding(
            branch_id=branch_id, customer_id=customer_id, sale_id=sale_id
        )
        amount = self._money(amount)
        if amount > outstanding:
            raise SettlementError("Settlement exceeds customer outstanding")
        row = CreditSettlement(
            branch_id=branch_id,
            customer_id=customer_id,
            sale_id=sale_id,
            payment_method=method,
            amount=amount,
            settlement_datetime=datetime.now(timezone.utc),
            previous_outstanding=outstanding,
            remaining_outstanding=self._money(outstanding - amount),
            reference=reference,
            proof_reference=proof_reference,
            proof_no=NumberingService.next_number(self.session, "REC", str(branch_id)),
            idempotency_key=idempotency_key,
        )
        self.session.add(row)
        self.session.flush()
        post_ledger_entries(self.session, build_credit_settlement_movements(row))
        return row
