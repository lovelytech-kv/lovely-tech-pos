from datetime import date, datetime, timezone

from app.core import time as business_time


def test_today_local_uses_shop_day_not_utc_day(monkeypatch):
    """00:00-05:29 Sri Lanka time is still the previous UTC day."""
    # 2026-11-29 02:00 +05:30 == 2026-11-28 20:30 UTC
    fixed = datetime(2026, 11, 29, 2, 0, tzinfo=business_time.SHOP_TIMEZONE)
    monkeypatch.setattr(business_time, "shop_now", lambda: fixed)

    assert fixed.astimezone(timezone.utc).date() == date(2026, 11, 28)
    assert business_time.today_local() == date(2026, 11, 29)


def test_shop_timezone_is_sri_lanka_offset():
    offset = business_time.SHOP_TIMEZONE.utcoffset(None)
    assert offset is not None and offset.total_seconds() == 5.5 * 3600
