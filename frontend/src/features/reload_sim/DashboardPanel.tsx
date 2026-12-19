import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import { Icon } from '../../components/Icon';
import { formatRs, todayIso, useReloadSimBrands } from './reloadSimShared';
import {
  AddCustomerSaleModal,
  AddSimBuyModal,
  AddSimSaleModal,
  AddTopupModal,
} from './ReloadSimEntryModals';

type QuickActionModal = 'topup' | 'customer-sale' | 'sim-buy' | 'sim-sale' | null;

type ReloadBrandRow = {
  brand_id: string;
  brand_name: string | null;
  topups_amount?: string | number;
  customer_sales_amount?: string | number;
  running_balance?: string | number;
  profit?: string | number | null;
};

type SimBrandRow = {
  brand_id: string;
  brand_name: string | null;
  buy_qty?: number;
  sale_qty?: number;
  stock_qty?: number;
  buy_amount?: string | number;
  sale_amount?: string | number;
  profit?: string | number | null;
};

type ReloadSection = {
  total_topups_amount?: string | number;
  total_topups_drawer_amount?: string | number;
  total_topups_owner_amount?: string | number;
  total_customer_sales_amount?: string | number;
  total_customer_cash_amount?: string | number;
  total_customer_online_amount?: string | number;
  per_brand?: ReloadBrandRow[];
};

type SimSection = {
  total_buy_amount?: string | number;
  total_sale_amount?: string | number;
  total_stock_units?: number;
  profit?: string | number | null;
  per_brand?: SimBrandRow[];
};

type DashboardResponse = {
  reload?: ReloadSection;
  sim?: SimSection;
};

type WalletRow = {
  brand_id: string;
  brand_name: string | null;
  wallet_running_balance?: string | number;
  balance?: string | number;
};

export function DashboardPanel({
  canViewProfit,
  canAdd = true,
  onError,
}: {
  canViewProfit: boolean;
  canAdd?: boolean;
  onError?: (message: string) => void;
}) {
  const brands = useReloadSimBrands();
  const [activeModal, setActiveModal] = useState<QuickActionModal>(null);
  const [dateFrom, setDateFrom] = useState(todayIso);
  const [dateTo, setDateTo] = useState(todayIso);
  const [dashboard, setDashboard] = useState<DashboardResponse | null>(null);
  const [wallets, setWallets] = useState<WalletRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  function refresh() {
    setReloadKey((key) => key + 1);
  }

  useEffect(() => {
    let alive = true;
    if (dateFrom && dateTo && dateTo < dateFrom) {
      setLoadError('End date cannot be before start date');
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError('');
    const params = new URLSearchParams();
    if (dateFrom) params.set('date_from', dateFrom);
    if (dateTo) params.set('date_to', dateTo);
    Promise.all([
      api<DashboardResponse>(`/reload-sim/dashboard?${params.toString()}`),
      api<WalletRow[]>('/reload-sim/wallet-balance').catch(() => [] as WalletRow[]),
    ])
      .then(([dashboardData, walletRows]) => {
        if (!alive) return;
        setDashboard(dashboardData && typeof dashboardData === 'object' ? dashboardData : {});
        setWallets(Array.isArray(walletRows) ? walletRows : []);
      })
      .catch((err) => {
        if (!alive) return;
        const message = (err as Error).message || 'Could not load Reload & SIM dashboard.';
        setLoadError(message);
        onError?.(message);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dateFrom, dateTo, reloadKey]);

  const reload = dashboard?.reload ?? {};
  const sim = dashboard?.sim ?? {};
  const reloadBrands = Array.isArray(reload.per_brand) ? reload.per_brand : [];
  const simBrands = Array.isArray(sim.per_brand) ? sim.per_brand : [];

  return (
    <section className="glass panel" aria-label="Reload & SIM dashboard">
      <div className="section-head">
        <div>
          <span className="eyebrow">RELOAD &amp; SIM</span>
          <h3>Dashboard</h3>
          <p className="muted">Reload and SIM activity for the selected business date range. Separate from POS reports.</p>
        </div>
        <button type="button" className="btn-secondary btn-sm" onClick={refresh} disabled={loading}>
          {loading ? 'Loading…' : 'Refresh'}
        </button>
      </div>

      {canAdd && (
        <div
          className="button-row"
          role="group"
          aria-label="Reload & SIM quick actions"
          style={{ flexWrap: 'wrap', marginBottom: 'var(--space-3)' }}
        >
          <button
            type="button"
            className="btn-primary btn-sm"
            onClick={() => setActiveModal('topup')}
          >
            <Icon name="plus" size={14} /> Add Topup
          </button>
          <button
            type="button"
            className="btn-secondary btn-sm"
            onClick={() => setActiveModal('customer-sale')}
          >
            <Icon name="plus" size={14} /> Enter Customer Sales
          </button>
          <button
            type="button"
            className="btn-secondary btn-sm"
            onClick={() => setActiveModal('sim-buy')}
          >
            <Icon name="plus" size={14} /> Add SIM Buy
          </button>
          <button
            type="button"
            className="btn-secondary btn-sm"
            onClick={() => setActiveModal('sim-sale')}
          >
            <Icon name="plus" size={14} /> Add SIM Sale
          </button>
        </div>
      )}

      <div className="form-grid compact">
        <label>
          From date
          <input
            type="date"
            aria-label="From date"
            value={dateFrom}
            onChange={(event) => setDateFrom(event.target.value)}
          />
        </label>
        <label>
          To date
          <input
            type="date"
            aria-label="To date"
            value={dateTo}
            onChange={(event) => setDateTo(event.target.value)}
          />
        </label>
      </div>

      {loadError && (
        <div className="error-banner" role="alert">
          <span>{loadError}</span>
          <button type="button" className="btn-secondary btn-sm" onClick={refresh}>Retry</button>
        </div>
      )}

      <h4 style={{ margin: '1rem 0 0.5rem' }}>Reload</h4>
      <div className="report-grid reload-metric-grid">
        <div className="metric">
          <span>Total Top-ups</span>
          <b>{formatRs(reload.total_topups_amount)}</b>
        </div>
        <div className="metric">
          <span>Drawer Top-ups</span>
          <b>{formatRs(reload.total_topups_drawer_amount)}</b>
        </div>
        <div className="metric">
          <span>Owner Top-ups</span>
          <b>{formatRs(reload.total_topups_owner_amount)}</b>
        </div>
        <div className="metric">
          <span>Customer Sales</span>
          <b>{formatRs(reload.total_customer_sales_amount)}</b>
        </div>
        <div className="metric">
          <span>Cash Sales</span>
          <b>{formatRs(reload.total_customer_cash_amount)}</b>
        </div>
        <div className="metric">
          <span>Online Sales</span>
          <b>{formatRs(reload.total_customer_online_amount)}</b>
        </div>
      </div>

      <div className="detail-card" style={{ marginTop: '0.75rem' }}>
        <b>Per-brand reload</b>
        {reloadBrands.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>No reload activity for this range.</p>
        ) : (
          <div className="data-table-wrap">
            <table className="data-table data-table--compact data-table--wide">
              <thead>
                <tr>
                  <th>Brand</th>
                  <th className="num">Top-ups</th>
                  <th className="num">Customer Sales</th>
                  <th className="num">Running Balance</th>
                  {canViewProfit && <th className="num">Profit</th>}
                </tr>
              </thead>
              <tbody>
                {reloadBrands.map((row) => (
                  <tr key={row.brand_id}>
                    <td>{row.brand_name || row.brand_id}</td>
                    <td className="num">{formatRs(row.topups_amount)}</td>
                    <td className="num">{formatRs(row.customer_sales_amount)}</td>
                    <td className="num">{formatRs(row.running_balance)}</td>
                    {canViewProfit && (
                      <td className="num">
                        {row.profit === null || row.profit === undefined
                          ? '—'
                          : formatRs(row.profit)}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="detail-card" style={{ marginTop: '0.75rem' }}>
        <b>Wallet Balance by Brand</b>
        {wallets.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>No wallet balances.</p>
        ) : (
          <div className="data-table-wrap">
            <table className="data-table data-table--compact data-table--wide">
              <thead>
                <tr>
                  <th>Brand</th>
                  <th className="num">Wallet Balance</th>
                </tr>
              </thead>
              <tbody>
                {wallets.map((row) => (
                  <tr key={row.brand_id}>
                    <td>{row.brand_name || row.brand_id}</td>
                    <td className="num">
                      {formatRs(row.wallet_running_balance ?? row.balance ?? 0)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <h4 style={{ margin: '1.25rem 0 0.5rem' }}>SIM</h4>
      <div className="report-grid">
        <div className="metric">
          <span>Total SIM Buy Amount</span>
          <b>{formatRs(sim.total_buy_amount)}</b>
        </div>
        <div className="metric">
          <span>Total SIM Sale Amount</span>
          <b>{formatRs(sim.total_sale_amount)}</b>
        </div>
        <div className="metric">
          <span>Total SIM Stock (units)</span>
          <b>{Number(sim.total_stock_units ?? 0)}</b>
        </div>
        {canViewProfit && (
          <div className="metric">
            <span>SIM Profit</span>
            <b>{formatRs(sim.profit ?? 0)}</b>
          </div>
        )}
      </div>

      <div className="detail-card" style={{ marginTop: '0.75rem' }}>
        <b>Per-brand SIM</b>
        {simBrands.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>No SIM activity for this range.</p>
        ) : (
          <div className="data-table-wrap">
            <table className="data-table data-table--compact data-table--wide">
              <thead>
                <tr>
                  <th>Brand</th>
                  <th className="num">Buy Qty</th>
                  <th className="num">Sale Qty</th>
                  <th className="num">Stock Qty</th>
                  <th className="num">Buy Amount</th>
                  <th className="num">Sale Amount</th>
                  {canViewProfit && <th className="num">Profit</th>}
                </tr>
              </thead>
              <tbody>
                {simBrands.map((row) => (
                  <tr key={row.brand_id}>
                    <td>{row.brand_name || row.brand_id}</td>
                    <td className="num">{Number(row.buy_qty ?? 0)}</td>
                    <td className="num">{Number(row.sale_qty ?? 0)}</td>
                    <td className="num">{Number(row.stock_qty ?? 0)}</td>
                    <td className="num">{formatRs(row.buy_amount)}</td>
                    <td className="num">{formatRs(row.sale_amount)}</td>
                    {canViewProfit && (
                      <td className="num">
                        {row.profit === null || row.profit === undefined
                          ? '—'
                          : formatRs(row.profit)}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {canAdd && activeModal === 'topup' && (
        <AddTopupModal
          brands={brands}
          onClose={() => setActiveModal(null)}
          onSaved={refresh}
        />
      )}
      {canAdd && activeModal === 'customer-sale' && (
        <AddCustomerSaleModal
          brands={brands}
          onClose={() => setActiveModal(null)}
          onSaved={refresh}
        />
      )}
      {canAdd && activeModal === 'sim-buy' && (
        <AddSimBuyModal
          brands={brands}
          onClose={() => setActiveModal(null)}
          onSaved={refresh}
        />
      )}
      {canAdd && activeModal === 'sim-sale' && (
        <AddSimSaleModal
          brands={brands}
          onClose={() => setActiveModal(null)}
          onSaved={refresh}
        />
      )}
    </section>
  );
}

export default DashboardPanel;
