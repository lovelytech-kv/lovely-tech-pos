from pathlib import Path

ROOT = Path(__file__).parents[2]
BACKEND = ROOT / "backend"
FRONTEND = ROOT / "frontend" / "src"


def _read(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def test_exchange_process_route_is_registered_and_atomic():
    router = _read(BACKEND / "app" / "api" / "router.py")
    route = _read(BACKEND / "app" / "api" / "routes" / "exchanges.py")

    assert "exchanges" in router
    assert 'router = APIRouter(prefix="/exchanges"' in route
    assert '@router.post("/process")' in route
    # One call must build the return, the replacement sale and the link.
    assert "ReturnService(db).complete(" in route
    assert "SaleService(db).complete(" in route
    assert "ExchangeService(db).complete(" in route
    assert 'db.commit()' in route
    # A failure anywhere must roll the whole exchange back.
    assert "db.rollback()" in route


def test_exchange_process_settles_only_the_net_difference():
    route = _read(BACKEND / "app" / "api" / "routes" / "exchanges.py")

    # The full sale payment is recorded, then the full return refund is paid
    # out; the drawer therefore nets to the real exchange difference.
    assert "record_refund_payment(" in route
    assert "amount=returned.refund_total" in route
    assert "difference_amount" in route


def test_exchange_history_endpoint_exists():
    route = _read(BACKEND / "app" / "api" / "routes" / "exchanges.py")

    assert '@router.get("")' in route
    assert "Exchange.created_at.desc()" in route
    assert '"exchange_no"' in route
    assert '"difference_amount"' in route


def test_customer_history_includes_returns():
    route = _read(BACKEND / "app" / "api" / "routes" / "customers.py")

    assert "from app.models.sales import Customer, Sale, CreditSettlement, Repair, SaleLine, Return" in route
    assert "select(Return, Sale)" in route
    assert "Return.original_sale_id" in route
    assert "Sale.customer_id==customer.id" in route
    assert '"returns"' in route
    assert '"refund_total":ret.refund_total' in route


def test_expense_category_creation_has_duplicate_guard():
    route = _read(BACKEND / "app" / "api" / "routes" / "admin.py")

    assert "func.lower(ExpenseCategory.name)==name.lower()" in route
    assert "409" in route


def test_target_progress_uses_percentage_and_cumulative_period():
    targets = _read(BACKEND / "app" / "services" / "targets.py")
    reports = _read(BACKEND / "app" / "api" / "routes" / "reports.py")
    home = _read(FRONTEND / "features" / "home" / "HomeDashboard.tsx")
    user_targets = _read(FRONTEND / "features" / "users" / "UserTargetsPanel.tsx")
    pos_home = _read(FRONTEND / "features" / "pos" / "POSHome.tsx")

    # The API response key is `percentage`, never `progress`.
    assert "percentage: Decimal" in targets
    assert "'percentage':x.percentage" in reports
    assert "percentage" in home
    # Chunk 43 moved the Targets panel from the removed Admin tab into Users.
    assert "t.percentage" in user_targets
    assert "t.progress" not in user_targets
    assert "t.progress" not in pos_home
    # Progress must be calculated across the target period, not only today.
    assert "period_start" in targets
    assert "period_end" in targets


def test_cashier_targets_hide_profit_rows():
    home = _read(FRONTEND / "features" / "home" / "HomeDashboard.tsx")
    targets = _read(BACKEND / "app" / "services" / "targets.py")

    assert "if (!isAdmin && String(t?.target_type || '').toUpperCase().includes('PROFIT')) return false;" in home
    assert "isAdmin" in home
    assert "PROFIT" in targets


def test_header_shows_live_expected_cash():
    header = _read(FRONTEND / "components" / "AppHeader.tsx")
    events = _read(FRONTEND / "lib" / "cashEvents.ts")

    assert "/day/status" in header
    assert "expected_cash" in header
    assert "header-cash-pill" in header
    assert "CASH_CHANGED_EVENT" in header
    assert "ltpos:cash-changed" in events


def test_cash_changing_actions_notify_the_header():
    pos_home = _read(FRONTEND / "features" / "pos" / "POSHome.tsx")
    day_end = _read(FRONTEND / "features" / "finance" / "DayEnd.tsx")
    returns = _read(FRONTEND / "features" / "returns" / "ReturnsWorkspace.tsx")

    assert "notifyCashChanged()" in pos_home
    assert "notifyCashChanged()" in day_end
    assert "notifyCashChanged()" in returns


def test_returns_workspace_has_guided_exchange_flow():
    returns = _read(FRONTEND / "features" / "returns" / "ReturnsWorkspace.tsx")

    assert "Process Exchange" in returns
    assert "exchange-steps" in returns
    assert "exchange-search" in returns
    assert "/exchanges/process" in returns
    assert "Exchange history" in returns


def test_customer_detail_renders_unified_timeline():
    pos_home = _read(FRONTEND / "features" / "pos" / "POSHome.tsx")

    assert "buildCustomerTimeline" in pos_home
    assert "customer-timeline" in pos_home
    assert "'RETURN'" in pos_home
    assert "'REPAIR'" in pos_home
    assert "'WARRANTY'" in pos_home
