from decimal import Decimal

from app.services.sales import calculate_tendered_amount


def test_cash_overpay_tendered_includes_change():
    assert calculate_tendered_amount(
        Decimal("350"), Decimal("350"), Decimal("150"), ["CASH"]
    ) == Decimal("500.00")


def test_cash_exact_has_no_change():
    assert calculate_tendered_amount(
        Decimal("350"), Decimal("350"), Decimal("0"), ["CASH"]
    ) == Decimal("350.00")


def test_partial_or_credit_sale_tendered_is_amount_paid():
    assert calculate_tendered_amount(
        Decimal("200"), Decimal("0"), Decimal("0"), []
    ) == Decimal("200.00")


def test_split_payment_tendered_is_cash_portion_only():
    assert calculate_tendered_amount(
        Decimal("350"), Decimal("200"), Decimal("0"), ["CASH", "CARD"]
    ) == Decimal("200.00")


def test_split_payment_with_cash_change():
    assert calculate_tendered_amount(
        Decimal("350"), Decimal("300"), Decimal("100"), ["CASH", "CARD"]
    ) == Decimal("400.00")


def test_card_only_sale_tendered_is_amount_paid():
    assert calculate_tendered_amount(
        Decimal("350"), Decimal("0"), Decimal("0"), ["CARD"]
    ) == Decimal("350.00")
