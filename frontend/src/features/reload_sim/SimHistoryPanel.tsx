import { useState } from 'react';
import { DateRangeFilter, todayIso, useReloadSimBrands } from './reloadSimShared';
import { SimBuysPanel } from './SimBuysPanel';
import { SimSalesPanel } from './SimSalesPanel';

type SimHistoryType = 'ALL' | 'BUYS' | 'SALES';

export function SimHistoryPanel({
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
  const [entryType, setEntryType] = useState<SimHistoryType>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [refreshToken, setRefreshToken] = useState(0);

  return (
    <div className="sim-history-panel" style={{ display: 'grid', gap: 'var(--space-4)' }}>
      <section className="glass panel" aria-label="SIM history filters">
        <div className="section-head">
          <div>
            <span className="eyebrow">HISTORY</span>
            <h3>SIM History</h3>
            <p className="muted">
              Browse SIM stock buys and SIM sales. Use Dashboard quick actions to add new entries.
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
              onChange={(event) => setEntryType(event.target.value as SimHistoryType)}
            >
              <option value="ALL">All entries</option>
              <option value="BUYS">SIM Buys only</option>
              <option value="SALES">SIM Sales only</option>
            </select>
          </label>
          <label>
            Search notes or brand
            <input
              aria-label="Search SIM history"
              placeholder="Search notes or brand…"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
            />
          </label>
        </div>
      </section>

      {(entryType === 'ALL' || entryType === 'BUYS') && (
        <SimBuysPanel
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

      {(entryType === 'ALL' || entryType === 'SALES') && (
        <SimSalesPanel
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

export default SimHistoryPanel;
