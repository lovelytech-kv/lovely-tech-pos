import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import { money, moneyAdd, moneyTimesQty } from '../../services/money';
import { todayLocal } from '../../utils/date';

export type ReloadSimBrand = {
  id: string;
  name: string;
  is_active: boolean;
  reload_profit_percent?: string | number | null;
};

export const RELOAD_SIM_VIEW = 'RELOAD_SIM_VIEW';
export const RELOAD_SIM_EDIT = 'RELOAD_SIM_EDIT';
export const RELOAD_SIM_BRAND_MANAGE = 'RELOAD_SIM_BRAND_MANAGE';

export type ReloadSimAccess = {
  canView: boolean;
  canEdit: boolean;
  canManageBrands: boolean;
};

/**
 * Maps the signed-in role + effective server permissions to Reload & SIM UI
 * surfaces. Admin bypasses permission checks just like the backend; the
 * backend remains the enforcement boundary for every request.
 */
export function reloadSimAccess(
  role: string,
  permissionCodes: readonly string[] | null | undefined,
): ReloadSimAccess {
  const isAdmin = role.toUpperCase() === 'ADMIN';
  const codes = new Set(permissionCodes ?? []);
  return {
    canView: isAdmin || codes.has(RELOAD_SIM_VIEW),
    canEdit: isAdmin || codes.has(RELOAD_SIM_EDIT),
    canManageBrands: isAdmin || codes.has(RELOAD_SIM_BRAND_MANAGE),
  };
}

export function todayIso(): string {
  return todayLocal();
}

export function activeBrands(brands: ReloadSimBrand[]): ReloadSimBrand[] {
  return brands.filter((brand) => brand.is_active !== false);
}

export function brandsWithCurrent(
  brands: ReloadSimBrand[],
  currentId: string,
  currentName?: string | null,
): ReloadSimBrand[] {
  const list = activeBrands(brands);
  if (!currentId || list.some((brand) => brand.id === currentId)) return list;
  return [
    ...list,
    { id: currentId, name: currentName || 'Current brand', is_active: true },
  ];
}

export function useReloadSimBrands(): ReloadSimBrand[] {
  const [brands, setBrands] = useState<ReloadSimBrand[]>([]);
  useEffect(() => {
    let alive = true;
    api<ReloadSimBrand[]>('/reload-sim/brands')
      .then((rows) => {
        if (alive) setBrands(Array.isArray(rows) ? rows : []);
      })
      .catch(() => {
        if (alive) setBrands([]);
      });
    return () => {
      alive = false;
    };
  }, []);
  return brands;
}

export function DateRangeFilter({
  dateFrom,
  dateTo,
  onFromChange,
  onToChange,
  brandId,
  onBrandChange,
  brands,
}: {
  dateFrom: string;
  dateTo: string;
  onFromChange: (value: string) => void;
  onToChange: (value: string) => void;
  brandId: string;
  onBrandChange: (value: string) => void;
  brands: ReloadSimBrand[];
}) {
  return (
    <div className="form-grid compact">
      <label>
        From date
        <input
          type="date"
          aria-label="From date"
          value={dateFrom}
          onChange={(event) => onFromChange(event.target.value)}
        />
      </label>
      <label>
        To date
        <input
          type="date"
          aria-label="To date"
          value={dateTo}
          onChange={(event) => onToChange(event.target.value)}
        />
      </label>
      <label>
        Brand filter
        <select
          aria-label="Filter by brand"
          value={brandId}
          onChange={(event) => onBrandChange(event.target.value)}
        >
          <option value="">All brands</option>
          {brands.map((brand) => (
            <option key={brand.id} value={brand.id}>
              {brand.name}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

export function BrandPicker({
  label,
  value,
  onChange,
  brands,
  currentId,
  currentName,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  brands: ReloadSimBrand[];
  currentId?: string;
  currentName?: string | null;
}) {
  const options = currentId
    ? brandsWithCurrent(brands, currentId, currentName)
    : activeBrands(brands);
  return (
    <label>
      {label}
      <select aria-label={label} value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">Select brand</option>
        {options.map((brand) => (
          <option key={brand.id} value={brand.id}>
            {brand.name}
          </option>
        ))}
      </select>
    </label>
  );
}

export function queryString(params: Record<string, string | undefined | null>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      search.set(key, String(value));
    }
  }
  return search.toString();
}

export function sumAmounts(rows: Array<{ amount?: string | number | null }>): string {
  return rows.reduce((total, row) => moneyAdd(total, row.amount ?? 0), '0.00');
}

export function previewTotal(price: string, quantity: string | number): string {
  const clean = price.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) return '0.00';
  const qty = Number(quantity);
  if (!Number.isInteger(qty) || qty <= 0) return '0.00';
  return moneyTimesQty(clean, String(qty));
}

export function formatRs(value: string | number | null | undefined): string {
  return `Rs. ${money(value ?? 0)}`;
}

export function isVersionConflict(message: string): boolean {
  return /reload before editing|entry changed|version/i.test(message || '');
}

export function isDuplicateCustomerSale(message: string): boolean {
  return /already exists|duplicate/i.test(message || '');
}

export const DUPLICATE_CUSTOMER_SALE_MESSAGE =
  'An entry already exists for this brand/payment/date — edit the existing entry instead';

export const VERSION_CONFLICT_MESSAGE =
  'This entry changed elsewhere. Reload the data and try again.';

export const HISTORY_PAGE_SIZE = 25;
export const SERVER_PAGE_SIZE = 200;

export function matchesSearch(
  query: string,
  fields: Array<string | number | null | undefined>,
): boolean {
  const term = query.trim().toLowerCase();
  if (!term) return true;
  return fields.some((value) =>
    value !== null && value !== undefined && String(value).toLowerCase().includes(term),
  );
}

export function HistoryPagination({
  page,
  totalItems,
  pageSize = HISTORY_PAGE_SIZE,
  onPageChange,
  hasMoreServer = false,
  loadingMore = false,
  onLoadMoreServer,
  label,
}: {
  page: number;
  totalItems: number;
  pageSize?: number;
  onPageChange: (nextPage: number) => void;
  hasMoreServer?: boolean;
  loadingMore?: boolean;
  onLoadMoreServer?: () => void;
  label: string;
}) {
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const start = totalItems === 0 ? 0 : (safePage - 1) * pageSize + 1;
  const end = Math.min(totalItems, safePage * pageSize);

  if (totalItems === 0 && !hasMoreServer) return null;

  return (
    <div
      className="history-pagination"
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 'var(--space-2)',
        marginTop: 'var(--space-3)',
        fontSize: 'var(--text-xs)',
      }}
      aria-label={`${label} pagination`}
    >
      <span className="muted">
        Showing {start}–{end} of {totalItems}
        {hasMoreServer ? '+' : ''}
      </span>
      <div className="button-row">
        {totalPages > 1 && (
          <>
            <button
              type="button"
              className="btn-secondary btn-sm"
              disabled={safePage <= 1}
              onClick={() => onPageChange(safePage - 1)}
            >
              Previous
            </button>
            <span className="muted" style={{ alignSelf: 'center' }}>
              Page {safePage} of {totalPages}
            </span>
            <button
              type="button"
              className="btn-secondary btn-sm"
              disabled={safePage >= totalPages}
              onClick={() => onPageChange(safePage + 1)}
            >
              Next
            </button>
          </>
        )}
        {hasMoreServer && onLoadMoreServer && (
          <button
            type="button"
            className="ghost btn-sm"
            disabled={loadingMore}
            onClick={onLoadMoreServer}
          >
            {loadingMore ? 'Loading more…' : 'Load more'}
          </button>
        )}
      </div>
    </div>
  );
}
