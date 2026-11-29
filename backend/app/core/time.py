"""Business-date helpers.

The shop runs on Sri Lanka time (UTC+5:30, no daylight saving). Business dates
must use the shop's local calendar day, not the UTC date: between 00:00 and
05:29 local the UTC date is still the previous day. Timestamps used for audit
and records stay in UTC — only the business-date default uses this helper.
"""
from datetime import date, datetime, timedelta, timezone

# Fixed offset because Sri Lanka has no DST; avoids a tzdata dependency on Windows.
SHOP_TIMEZONE = timezone(timedelta(hours=5, minutes=30), name="Asia/Colombo")


def shop_now() -> datetime:
    """Current time in the shop's timezone."""
    return datetime.now(SHOP_TIMEZONE)


def today_local() -> date:
    """Today's calendar date in the shop's timezone."""
    return shop_now().date()
