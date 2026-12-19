import { useState } from 'react';
import { DateRangeFilter, todayIso, useReloadSimBrands } from './reloadSimShared';
import { ReloadTopupsPanel } from './ReloadTopupsPanel';
import { ReloadCustomerSalesPanel } from './ReloadCustomerSalesPanel';

type ReloadHistoryType = 'ALL' | 'TOPUPS' | 'CUSTOMER_SALES';

export function ReloadHistoryPanel({
  canEdit,
  onError,
}: {
  canEdit: boolean;
  onError?: (message: string) => void;
}) {
  const brands = useReloadSimBrands();
  const [dateFrom, setDateFrom] = useState(todayIso);
  const [dateTo, setDateTo] = useState(todayIso);
  const [brandFilter, setBrandFilter] = useState('');
  const [entryType, setEntryType] = useState<ReloadHistoryType>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [refreshToken, setRefreshToken] = useState(0);

  return (
    <div className="reload-history-panel" style={{ display: 'grid', gap: 'var(--space-4)' }}>
      <section className="glass panel" aria-label="Reload history filters">
        <div className="section-head">
          <div>
            <span className="eyebrow">HISTORY</span>
            <h3>Reload History</h3>
            <p className="muted">
              Browse reload top-ups and customer sales. Use Dashboard quick actions to add new entries.
            </p>
          </div>
          <button
            type="button"
            className="btn-secondary btn-sm"
            onClick={() => setRefreshToken((token) => token + 1)}
          >
            Refresh
          </button>
        </div>

        <DateRangeFilter
          dateFrom={dateFrom}
          dateTo={dateTo}
          onFromChange={setDateFrom}
          onToChange={setDateTo}
          brandId={brandFilter}
          onBrandChange={setBrandFilter}
          brands={brands}
        />

        <div className="form-grid compact" style={{ marginTop: 'var(--space-2)' }}>
          <label>
            Type filter
            <select
              aria-label="Filter by type"
              value={entryType}
              onChange={(event) => setEntryType(event.target.value as ReloadHistoryType)}
            >
              <option value="ALL">All entries</option>
              <option value="TOPUPS">Top-ups only</option>
              <option value="CUSTOMER_SALES">Customer Sales only</option>
            </select>
          </label>
          <label>
            Search notes or brand
            <input
              aria-label="Search reload history"
              placeholder="Search notes or brand…"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
            />
          </label>
        </div>
      </section>

      {(entryType === 'ALL' || entryType === 'TOPUPS') && (
        <ReloadTopupsPanel
          canEdit={canEdit}
          onError={onError}
          dateFrom={dateFrom}
          dateTo={dateTo}
          brandFilter={brandFilter}
          searchQuery={searchQuery}
          brands={brands}
          refreshToken={refreshToken}
          hideFilters
        />
      )}

      {(entryType === 'ALL' || entryType === 'CUSTOMER_SALES') && (
        <ReloadCustomerSalesPanel
          canEdit={canEdit}
          onError={onError}
          dateFrom={dateFrom}
          dateTo={dateTo}
          brandFilter={brandFilter}
          searchQuery={searchQuery}
          brands={brands}
          refreshToken={refreshToken}
          hideFilters
        />
      )}
    </div>
  );
}

export default ReloadHistoryPanel;
