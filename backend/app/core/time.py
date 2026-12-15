"""Business-date helpers.

The shop runs on Sri Lanka time (UTC+5:30, no daylight saving). Business dates
must use the shop's local calendar day, not the UTC date: between 00:00 and
05:29 local the UTC date is still the previous day. Timestamps used for audit
and records stay in UTC — only the business-date default uses this helper.
"""
from datetime import date, datetime, time, timedelta, timezone

# Fixed offset because Sri Lanka has no DST; avoids a tzdata dependency on Windows.
SHOP_TIMEZONE = timezone(timedelta(hours=5, minutes=30), name="Asia/Colombo")


def shop_now() -> datetime:
    """Current time in the shop's timezone."""
    return datetime.now(SHOP_TIMEZONE)


def today_local() -> date:
    """Today's calendar date in the shop's timezone."""
    return shop_now().date()


def to_shop_time(value: datetime) -> datetime:
    """Convert an instant to shop-local time (naive values are treated as UTC)."""
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    return value.astimezone(SHOP_TIMEZONE)


def local_date(value: datetime) -> date:
    """The shop-local business date of an instant."""
    return to_shop_time(value).date()


def local_day_bounds(day: date) -> tuple[datetime, datetime]:
    """Half-open UTC bounds ``[start, end)`` covering one shop-local business day."""
    start = datetime.combine(day, time.min, tzinfo=SHOP_TIMEZONE).astimezone(timezone.utc)
    end = datetime.combine(day + timedelta(days=1), time.min, tzinfo=SHOP_TIMEZONE).astimezone(timezone.utc)
    return start, end


def local_date_range_bounds(start: date, end: date) -> tuple[datetime, datetime]:
    """Half-open UTC bounds covering the shop-local dates ``start`` through ``end``."""
    return local_day_bounds(start)[0], local_day_bounds(end)[1]
