import { useEffect, useState } from 'react';
import { api, checkServerHealth } from '../../api/client';
import { Icon, type IconName } from '../../components/Icon';
import { formatQty, money } from '../../services/money';
import { todayLocal } from '../../utils/date';
import { nowServer } from '../../lib/time';
import { useShopProfile } from '../settings/ShopContext';
import { BackupStatusWidget } from '../backup/BackupStatusWidget';
import { UpdateAvailableWidget } from './UpdateAvailableWidget';

type HomeDashboardUser = { display_name: string; role: string; branch_id?: string };

type HomeDashboardNavOptions = { purchasesStatus?: 'PENDING' };

type HomeDashboardProps = {
  user: HomeDashboardUser;
  onNavigate: (key: string, options?: HomeDashboardNavOptions) => void;
};

const HIDDEN_KEY = 'ltpos_home_hidden_widgets';

type WidgetKey =
  | 'today_sales'
  | 'pending_repairs'
  | 'low_stock'
  | 'target_progress'
  | 'recent_sales'
  | 'backup_status';

type WidgetPrefs = Record<WidgetKey, boolean>;

const DASHBOARD_WIDGETS: { key: WidgetKey; label: string; hiddenId: string }[] = [
  { key: 'today_sales', label: "Today's Sales", hiddenId: 'today-sales' },
  { key: 'pending_repairs', label: 'Pending Repairs', hiddenId: 'pending-repairs' },
  { key: 'low_stock', label: 'Low Stock Alerts', hiddenId: 'low-stock' },
  { key: 'target_progress', label: 'Target Progress', hiddenId: 'target-progress' },
  { key: 'recent_sales', label: 'Recent Sales', hiddenId: 'recent-activity' },
  { key: 'backup_status', label: 'Backup Status', hiddenId: 'backup-status' },
];

const DEFAULT_WIDGETS: WidgetPrefs = {
  today_sales: true,
  pending_repairs: true,
  low_stock: true,
  target_progress: true,
  recent_sales: true,
  backup_status: true,
};

const WIDGET_HIDDEN: Record<WidgetKey, string> = DASHBOARD_WIDGETS.reduce(
  (acc, widget) => ({ ...acc, [widget.key]: widget.hiddenId }),
  {} as Record<WidgetKey, string>,
);

const QUICK_ACTIONS: { key: string; icon: IconName; label: string }[] = [
  { key: 'Sales', icon: 'plus', label: 'New Sale' },
  { key: 'Repairs', icon: 'wrench', label: 'New Repair' },
  { key: 'Customers', icon: 'users', label: 'Find Customer' },
  { key: 'Documents', icon: 'file-text', label: 'Reprint' },
  { key: 'Reports', icon: 'chart', label: 'Reports' },
  { key: 'Cash/Day', icon: 'cash-register', label: 'Cash / Day' },
];

function loadHidden(): string[] {
  try {
    const raw = localStorage.getItem(HIDDEN_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function saveHidden(ids: string[]): void {
  try {
    localStorage.setItem(HIDDEN_KEY, JSON.stringify(ids));
  } catch {
    // ignore
  }
}

export function HomeDashboard({ user, onNavigate }: HomeDashboardProps) {
  const isAdmin = user.role.toUpperCase() === 'ADMIN';

  const { getShopName, getLogoDataUrl } = useShopProfile();
  const shopName = getShopName();
  const shopLogo = getLogoDataUrl();

  const [now, setNow] = useState<Date>(nowServer());
  const [salesSummary, setSalesSummary] = useState<any>(null);
  const [dayStatus, setDayStatus] = useState<any>(null);
  const [targets, setTargets] = useState<any[]>([]);
  const [pendingCosts, setPendingCosts] = useState<any[]>([]);
  const [reviewCount, setReviewCount] = useState<number | null>(null);
  const [lanStatus, setLanStatus] = useState<'checking' | 'online' | 'offline'>('checking');
  const [hidden, setHidden] = useState<string[]>(loadHidden);
  const [widgets, setWidgets] = useState<WidgetPrefs>(DEFAULT_WIDGETS);
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [prefError, setPrefError] = useState('');
  const [repairs, setRepairs] = useState<any[]>([]);
  const [stockRows, setStockRows] = useState<any[]>([]);
  const [recentSales, setRecentSales] = useState<any[]>([]);

  // Live clock — updates every second, cleaned up on unmount.
  useEffect(() => {
    const id = window.setInterval(() => setNow(nowServer()), 1000);
    return () => window.clearInterval(id);
  }, []);

  // Load dashboard data — one try/catch per endpoint so a single failure cannot crash the screen.
  useEffect(() => {
    const today = todayLocal();
    (async () => {
      try {
        setSalesSummary(
          await api('/reports/sales-summary', {
            method: 'POST',
            body: JSON.stringify({ start: today, end: today }),
          }),
        );
      } catch (e) {
        console.warn('[HomeDashboard] sales-summary failed:', e);
      }
      try {
        setDayStatus(await api('/day/status'));
      } catch (e) {
        console.warn('[HomeDashboard] day/status failed:', e);
      }
      try {
        await checkServerHealth();
        setLanStatus('online');
      } catch {
        setLanStatus('offline');
      }
      try {
        setRepairs(await api<any[]>('/repairs'));
      } catch (e) {
        console.warn('[HomeDashboard] repairs failed:', e);
      }
      try {
        setStockRows(await api<any[]>('/inventory/summary'));
      } catch (e) {
        console.warn('[HomeDashboard] inventory summary failed:', e);
      }
      try {
        const recent = await api<{ items?: any[] }>('/sales?limit=5');
        setRecentSales(Array.isArray(recent?.items) ? recent.items : []);
      } catch (e) {
        console.warn('[HomeDashboard] recent sales failed:', e);
      }
      try {
        setTargets(
          await api('/reports/target-progress', {
            method: 'POST',
            body: JSON.stringify({ start: today, end: today }),
          }),
        );
      } catch (e) {
        console.warn('[HomeDashboard] target-progress failed:', e);
      }
      if (isAdmin) {
        try {
          setPendingCosts(await api('/purchases/pending-costs'));
        } catch (e) {
          console.warn('[HomeDashboard] pending-costs failed:', e);
        }
        try {
          setReviewCount((await api<any[]>('/items/pending-review')).length);
        } catch (e) {
          console.warn('[HomeDashboard] pending-review failed:', e);
        }
      }
    })();
  }, [isAdmin]);

  // Per-user dashboard layout. Admins get the server-backed preference; other
  // roles always see the defaults and cannot open the customization modal.
  useEffect(() => {
    if (!isAdmin) return;
    let alive = true;
    (async () => {
      try {
        const pref = await api<{ widgets?: Partial<WidgetPrefs> }>('/preferences/dashboard');
        if (!alive || !pref?.widgets) return;
        const next = { ...DEFAULT_WIDGETS };
        for (const widget of DASHBOARD_WIDGETS) {
          const value = pref.widgets[widget.key];
          if (typeof value === 'boolean') next[widget.key] = value;
        }
        setWidgets(next);
      } catch (e) {
        console.warn('[HomeDashboard] dashboard preferences failed:', e);
      }
    })();
    return () => {
      alive = false;
    };
  }, [isAdmin]);

  const isWidgetOn = (key: WidgetKey): boolean =>
    widgets[key] && !hidden.includes(WIDGET_HIDDEN[key]);

  async function toggleWidget(key: WidgetKey, value: boolean) {
    const next = { ...widgets, [key]: value };
    setWidgets(next);
    setPrefError('');
    const hiddenId = WIDGET_HIDDEN[key];
    if (value) {
      setHidden((current) => {
        const updated = current.filter((id) => id !== hiddenId);
        saveHidden(updated);
        return updated;
      });
    }
    try {
      await api('/preferences/dashboard', {
        method: 'PUT',
        body: JSON.stringify({ widgets: next }),
      });
    } catch (e) {
      console.warn('[HomeDashboard] save dashboard preferences failed:', e);
      setPrefError('Could not save this layout to your account. It will reset when you reload.');
      // Keep the immediate hide/show by falling back to the localStorage list.
      if (!value) {
        setHidden((current) => {
          const updated = current.includes(hiddenId) ? current : [...current, hiddenId];
          saveHidden(updated);
          return updated;
        });
      }
    }
  }

  const dateStr = new Intl.DateTimeFormat('en-GB', {
    weekday: 'long',
    day: '2-digit',
    month: 'long',
    year: 'numeric',
  }).format(now);
  const timeStr = new Intl.DateTimeFormat('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(now);

  const closeWidget = (id: string) => {
    const next = hidden.includes(id) ? hidden : [...hidden, id];
    setHidden(next);
    saveHidden(next);
  };
  const restoreAll = () => {
    setHidden([]);
    saveHidden([]);
  };

  const isDayOpen = String(dayStatus?.status ?? '').toUpperCase() === 'OPEN';
  const cashInHand =
    dayStatus?.expected_cash ?? dayStatus?.cash_in_hand ?? null;

  const pendingRepairRows = repairs.filter(
    (row) => !['DELIVERED', 'CANCELLED'].includes(String(row?.status || '').toUpperCase()),
  );
  const lowStockRows = stockRows
    .filter((row) => {
      const stock = Number(row?.stock ?? 0);
      const threshold = Number(row?.low_stock_threshold ?? 5);
      return Number.isFinite(stock) && Number.isFinite(threshold) && stock <= threshold;
    })
    .sort((a, b) => Number(a?.stock ?? 0) - Number(b?.stock ?? 0));

  // Cashiers see sales targets only.  The backend nulls profit fields for
  // non-Admin roles, but filtering here also guarantees no profit row leaks
  // through if a future target type is added.
  const targetRows = targets.filter((t: any) => {
    if (t?.target_value == null || t?.percentage == null) return false;
    if (!isAdmin && String(t?.target_type || '').toUpperCase().includes('PROFIT')) return false;
    return true;
  });

  return (
    <div style={{ display: 'grid', gap: '1rem' }}>
      {/* SECTION 1 — Hero */}
      <div className="glass-panel dashboard-hero">
        <div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', marginBottom: '4px' }}>
        {shopLogo && <img src={shopLogo} alt="" style={{ width: 22, height: 22, borderRadius: 6, objectFit: 'contain', background: 'var(--surface-2)' }} />}
        <span style={{ fontSize: 'var(--text-xs)', fontWeight: 600, color: 'var(--muted)', letterSpacing: '0.05em', textTransform: 'uppercase' }}>{shopName}</span>
        </div>
        <span className="eyebrow">WELCOME BACK</span>
        <h2
          style={{
          margin: '4px 0 0',
          fontSize: 'var(--text-xl)',
          letterSpacing: '-0.02em',
          }}
        >
         Welcome, {user.display_name}
        </h2>
        </div>
        <div
          className="date-time-display"
          style={{ flexDirection: 'column', alignItems: 'center', gap: '4px', textAlign: 'center' }}
        >
          <span className="date" style={{ fontSize: 'var(--text-2xl)', fontWeight: 600, color: 'var(--text)', letterSpacing: '-0.02em' }}>
            {dateStr}
          </span>
          <span className="time" style={{ fontSize: 'var(--text-3xl)', fontWeight: 700, color: 'var(--accent)', lineHeight: 1 }}>
            {timeStr}
          </span>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
          <span className={`status-badge ${isDayOpen ? 'status-success' : 'status-warning'}`}>
            {isDayOpen ? 'Day Open' : 'Day Closed'}
          </span>
          <span
            className={`status-badge ${
              lanStatus === 'online'
                ? 'status-success'
                : lanStatus === 'offline'
                ? 'status-danger'
                : 'status-warning'
            }`}
          >
            {lanStatus === 'online' ? 'LAN Online' : lanStatus === 'offline' ? 'LAN Offline' : 'LAN Checking'}
          </span>
        </div>
      </div>

      {/* SECTION 2 — Today's stats */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '0.75rem' }}>
        {isAdmin && (
          <button
            type="button"
            className="metric metric-animated"
            data-queue="cost-pending"
            onClick={() => onNavigate('Purchases', { purchasesStatus: 'PENDING' })}
            style={{
              textAlign: 'left',
              cursor: 'pointer',
              font: 'inherit',
              border: '1px solid var(--line)',
              borderLeft: `3px solid ${pendingCosts.length > 0 ? 'var(--accent)' : 'var(--line)'}`,
            }}
            title="Open purchase history filtered to lines missing a cost"
          >
            <small className="eyebrow" style={{ fontSize: 'var(--text-xs)' }}>ADMIN QUEUE</small>
            <span>Cost Pending</span>
            <b>{pendingCosts.length}</b>
            <small style={{ fontSize: 'var(--text-xs)', color: 'var(--muted)' }}>Purchase lines missing cost</small>
          </button>
        )}
        {isAdmin && (
          <button
            type="button"
            className="metric metric-animated"
            data-queue="review-queue"
            onClick={() => onNavigate('Settings')}
            style={{
              textAlign: 'left',
              cursor: 'pointer',
              font: 'inherit',
              border: '1px solid var(--line)',
              borderLeft: `3px solid ${(reviewCount ?? 0) > 0 ? 'var(--accent)' : 'var(--line)'}`,
            }}
            title="Open the item buy cost review queue in Settings → Administration"
          >
            <small className="eyebrow" style={{ fontSize: 'var(--text-xs)' }}>ADMIN QUEUE</small>
            <span>Review Queue</span>
            <b style={{ color: (reviewCount ?? 0) > 0 ? 'var(--accent)' : 'var(--muted)' }}>{reviewCount ?? 0}</b>
            <small style={{ fontSize: 'var(--text-xs)', color: 'var(--muted)' }}>Items missing buy cost</small>
          </button>
        )}
        <div className="metric metric-animated">
          <span>Sales Today</span>
          <b>{salesSummary ? `${salesSummary.sales_count ?? 0} ${(salesSummary.sales_count ?? 0) === 1 ? 'bill' : 'bills'}` : '0 bills'}</b>
          <small style={{ fontSize: 'var(--text-xs)', color: 'var(--muted)' }}>
            {salesSummary ? `Rs. ${money(salesSummary.sales_total)}` : 'Rs. 0.00'}
          </small>
        </div>
        <div className="metric metric-animated">
          <span>Repairs Active</span>
          <b>{pendingRepairRows.length}</b>
          <small style={{ fontSize: 'var(--text-xs)', color: 'var(--muted)' }}>Awaiting hand-over</small>
        </div>
        {!isAdmin && (
          <div className="metric metric-animated">
            <span>Cost Pending</span>
            <b>—</b>
            <small style={{ fontSize: 'var(--text-xs)', color: 'var(--muted)' }}>Admin only</small>
          </div>
        )}
        <div className="metric metric-animated">
          <span>Cash In Hand</span>
          <b>{`Rs. ${money(cashInHand ?? 0)}`}</b>
          <small style={{ fontSize: 'var(--text-xs)', color: 'var(--muted)' }}>Expected at day-end</small>
        </div>
      </div>

      {/* SECTION 3 — Quick Actions */}
      <div className="glass-panel" style={{ padding: '1.25rem' }}>
        <div className="section-head">
          <div>
            <span className="eyebrow">QUICK ACTIONS</span>
            <h2 style={{ margin: '4px 0 0', fontSize: 'var(--text-lg)', letterSpacing: '-0.02em' }}>Common tasks</h2>
          </div>
        </div>
        <div className="home-quick-actions-grid">
          {QUICK_ACTIONS.map((a) => (
            <button
              key={a.key}
              type="button"
              onClick={() => onNavigate(a.key)}
              style={{
                minHeight: '90px',
                minWidth: '90px',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '0.4rem',
                padding: '0.75rem',
                border: '1px solid var(--line)',
                borderRadius: '12px',
                background: 'var(--surface-2)',
                color: 'var(--text)',
                cursor: 'pointer',
                fontWeight: 600,
                fontSize: 'var(--text-sm)',
              }}
            >
              <span style={{ lineHeight: 1, color: 'var(--accent)' }}><Icon name={a.icon} size={30} /></span>
              <span>{a.label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* SECTION 4 — Widgets */}
      <div className="dashboard-widgets-head">
        <div>
          <span className="eyebrow">DASHBOARD</span>
          <h2 style={{ margin: '4px 0 0', fontSize: 'var(--text-lg)', letterSpacing: '-0.02em' }}>Your widgets</h2>
        </div>
        {isAdmin && (
          <button
            type="button"
            className="btn-secondary"
            onClick={() => setCustomizeOpen(true)}
          >
            <Icon name="sliders" size={16} /> Customize Dashboard
          </button>
        )}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '0.75rem' }}>
        {isAdmin && !hidden.includes('update-available') && (
          <UpdateAvailableWidget isAdmin={isAdmin} onClose={() => closeWidget('update-available')} />
        )}

        {isWidgetOn('today_sales') && (
          <div className="surface-card" style={{ padding: '1rem' }}>
            <WidgetHead title="Today's Sales" onClose={() => closeWidget(WIDGET_HIDDEN.today_sales)} />
            {salesSummary ? (
              <div className="home-widget-stats">
                <div><span>Bills</span><b>{salesSummary.sales_count ?? 0}</b></div>
                <div><span>Total</span><b>Rs. {money(salesSummary.sales_total)}</b></div>
                <div><span>Cash</span><b>Rs. {money(salesSummary.cash_total)}</b></div>
                <div><span>Card</span><b>Rs. {money(salesSummary.card_total)}</b></div>
                <div><span>Online</span><b>Rs. {money(salesSummary.online_total)}</b></div>
              </div>
            ) : (
              <p className="muted" style={{ margin: 0, fontSize: 'var(--text-sm)' }}>No sales data yet.</p>
            )}
          </div>
        )}

        {isWidgetOn('pending_repairs') && (
          <div className="surface-card" style={{ padding: '1rem' }}>
            <WidgetHead
              title="Pending Repairs"
              onClose={() => closeWidget(WIDGET_HIDDEN.pending_repairs)}
              actionLabel="Open Repairs"
              onAction={() => onNavigate('Repairs')}
            />
            <div className="home-widget-count">
              <b>{pendingRepairRows.length}</b>
              <span>Waiting for hand-over</span>
            </div>
            {pendingRepairRows.length === 0 ? (
              <p className="muted" style={{ margin: 0, fontSize: 'var(--text-sm)' }}>No pending repair jobs.</p>
            ) : (
              pendingRepairRows.slice(0, 4).map((r: any) => (
                <div key={r.repair_id} className="stock-row" style={{ fontSize: 'var(--text-sm)' }}>
                  <span>
                    {r.repair_no} · {[r.device_brand, r.model].filter(Boolean).join(' ') || 'Device'}
                  </span>
                  <b>{r.customer_name || 'Walk-in'}</b>
                </div>
              ))
            )}
          </div>
        )}

        {isWidgetOn('low_stock') && (
          <div className="surface-card" style={{ padding: '1rem' }}>
            <WidgetHead
              title="Low Stock Alerts"
              onClose={() => closeWidget(WIDGET_HIDDEN.low_stock)}
              actionLabel="Review Stock"
              onAction={() => onNavigate('Stock')}
            />
            {lowStockRows.length === 0 ? (
              <p className="muted" style={{ margin: 0, fontSize: 'var(--text-sm)' }}>All stock levels are healthy.</p>
            ) : (
              lowStockRows.slice(0, 5).map((r: any) => (
                <div key={r.item_id} className="stock-row" style={{ fontSize: 'var(--text-sm)' }}>
                  <span>{r.item_code} · {r.description}</span>
                  <b>{r.stock} / {r.low_stock_threshold ?? 5}</b>
                </div>
              ))
            )}
          </div>
        )}

        {isWidgetOn('target_progress') && (
          <div className="surface-card" style={{ padding: '1rem' }}>
            <WidgetHead title="Target Progress" onClose={() => closeWidget(WIDGET_HIDDEN.target_progress)} />
            {targetRows.length === 0 ? (
              <p className="muted" style={{ margin: 0, fontSize: 'var(--text-sm)' }}>No active targets.</p>
            ) : (
              targetRows.map((t: any) => (
                <div key={t.target_id} className="target-row">
                  <div className="target-row-head">
                    <span>{String(t.target_type).replaceAll('_', ' ')}</span>
                    <small className="muted">
                      {t.user_name || 'Branch'}{t.period_type ? ` · ${t.period_type}` : ''}
                    </small>
                  </div>
                  <div className="target-row-bar">
                    <progress max="100" value={Math.min(100, Number(t.percentage) || 0)} />
                    <b>{Number(t.percentage).toFixed(1)}%</b>
                  </div>
                  {t.achieved != null && t.target_value != null && (
                    <small className="muted">
                      {String(t.target_type).includes('COUNT')
                        ? `${Number(t.achieved)} / ${Number(t.target_value)}`
                        : `Rs. ${money(t.achieved)} / Rs. ${money(t.target_value)}`}
                    </small>
                  )}
                </div>
              ))
            )}
          </div>
        )}

        {isWidgetOn('recent_sales') && (
          <div className="surface-card" style={{ padding: '1rem' }}>
            <WidgetHead
              title="Recent Sales"
              onClose={() => closeWidget(WIDGET_HIDDEN.recent_sales)}
              actionLabel="View All"
              onAction={() => onNavigate('SalesHistory')}
            />
            {recentSales.length === 0 ? (
              <p className="muted" style={{ margin: 0, fontSize: 'var(--text-sm)' }}>No sales recorded today.</p>
            ) : (
              recentSales.map((sale: any) => (
                <div key={sale.sale_id} className="stock-row" style={{ fontSize: 'var(--text-sm)' }}>
                  <span>
                    <b>{sale.invoice_no}</b>
                    {sale.sale_datetime ? ` · ${new Date(sale.sale_datetime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}
                  </span>
                  <b>Rs. {money(sale.grand_total)}</b>
                </div>
              ))
            )}
          </div>
        )}

        {isWidgetOn('backup_status') && (
          <BackupStatusWidget
            isAdmin={isAdmin}
            onNavigate={onNavigate}
            onClose={() => closeWidget(WIDGET_HIDDEN.backup_status)}
          />
        )}

        {isAdmin && !hidden.includes('pending-costs') && (
          <div className="surface-card" style={{ padding: '1rem' }}>
            <WidgetHead
              title="Purchases — Cost Pending"
              onClose={() => closeWidget('pending-costs')}
              actionLabel="Review in Purchases"
              onAction={() => onNavigate('Purchases', { purchasesStatus: 'PENDING' })}
            />
            <p className="muted" style={{ margin: '0 0 0.5rem', fontSize: 'var(--text-xs)' }}>Purchase lines missing cost — review in Purchases.</p>
            {pendingCosts.length === 0 ? (
              <p className="muted" style={{ margin: 0, fontSize: 'var(--text-sm)' }}>No pending costs.</p>
            ) : (
              pendingCosts.slice(0, 5).map((p: any) => (
                <div key={p.purchase_line_id} className="stock-row" style={{ fontSize: 'var(--text-sm)' }}>
                  <span>
                    {p.reference_no || 'Purchase'} · Qty {formatQty(p.quantity)}
                  </span>
                  <b>{p.purchase_date}</b>
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {isAdmin && customizeOpen && (
        <div
          className="modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-labelledby="customize-dashboard-title"
          onClick={(event) => {
            if (event.target === event.currentTarget) setCustomizeOpen(false);
          }}
        >
          <div className="modal-card" style={{ width: 'min(460px, 100%)' }}>
            <div className="modal-header">
              <h3 id="customize-dashboard-title">Customize Dashboard</h3>
              <button
                type="button"
                className="modal-close"
                aria-label="Close customize dashboard"
                onClick={() => setCustomizeOpen(false)}
              >
                ×
              </button>
            </div>
            <div style={{ padding: '1rem 1.25rem', display: 'grid', gap: '0.45rem' }}>
              <p className="muted" style={{ margin: '0 0 0.35rem', fontSize: 'var(--text-sm)' }}>
                Choose which widgets appear on your dashboard. This layout is saved to your account.
              </p>
              {DASHBOARD_WIDGETS.map((widget) => (
                <label key={widget.key} className="widget-toggle-row">
                  <span>{widget.label}</span>
                  <input
                    type="checkbox"
                    role="switch"
                    aria-label={`Show ${widget.label}`}
                    checked={widgets[widget.key]}
                    onChange={(event) => void toggleWidget(widget.key, event.target.checked)}
                  />
                </label>
              ))}
              {prefError && (
                <p className="error-banner" style={{ margin: '0.4rem 0 0', fontSize: 'var(--text-xs)' }}>{prefError}</p>
              )}
            </div>
            <div className="modal-actions" style={{ padding: '0 1.25rem 1.25rem' }}>
              <button type="button" onClick={() => setCustomizeOpen(false)}>Done</button>
            </div>
          </div>
        </div>
      )}

      {/* Restore hidden widgets */}
      {hidden.length > 0 && (
        <div style={{ textAlign: 'center' }}>
          <button type="button" className="btn-secondary" onClick={restoreAll}>
            Restore hidden widgets ({hidden.length})
          </button>
        </div>
      )}
    </div>
  );
}

function WidgetHead({ title, onClose, actionLabel, onAction }: { title: string; onClose: () => void; actionLabel?: string; onAction?: () => void }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
      <h3 style={{ margin: 0, fontSize: 'var(--text-sm)', fontWeight: 700, letterSpacing: '-0.02em' }}>{title}</h3>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
        {actionLabel && onAction && (
          <button type="button" className="ghost" onClick={onAction} style={{ fontSize: 'var(--text-xs)' }}>
            {actionLabel}
          </button>
        )}
        <button
          type="button"
          className="icon-button"
          aria-label={`Hide ${title}`}
          onClick={onClose}
          style={{ width: '26px', height: '26px' }}
        >
          <Icon name="close-x" size={15} />
        </button>
      </div>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string | number }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
      <span style={{ color: 'var(--muted)' }}>{label}</span>
      <b>{value}</b>
    </div>
  );
}

export default HomeDashboard;