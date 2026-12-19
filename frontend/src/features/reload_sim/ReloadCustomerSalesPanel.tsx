import { useEffect, useMemo, useState } from 'react';
import { api } from '../../api/client';
import { moneyAdd } from '../../services/money';
import { moneyInputProps } from '../../utils/numberInput';
import { toast } from '../../ui/toast';
import { Modal } from '../../ui/Modal';
import { Icon } from '../../components/Icon';
import {
  DUPLICATE_CUSTOMER_SALE_MESSAGE,
  DateRangeFilter,
  HISTORY_PAGE_SIZE,
  HistoryPagination,
  SERVER_PAGE_SIZE,
  VERSION_CONFLICT_MESSAGE,
  formatRs,
  isDuplicateCustomerSale,
  isVersionConflict,
  matchesSearch,
  queryString,
  todayIso,
  useReloadSimBrands,
  type ReloadSimBrand,
} from './reloadSimShared';

type PaymentMethod = 'CASH' | 'ONLINE';

type CustomerSaleRow = {
  id: string;
  brand_id: string;
  brand_name: string | null;
  payment_method: PaymentMethod | string;
  amount: string | number;
  business_date: string;
  notes: string | null;
  created_by: string | null;
  version: number;
};

type EditForm = {
  brand_id: string;
  payment_method: PaymentMethod;
  amount: string;
  business_date: string;
  notes: string;
  version: number;
};

export function ReloadCustomerSalesPanel({
  canEdit,
  onError,
  dateFrom: controlledFrom,
  dateTo: controlledTo,
  brandFilter: controlledBrand,
  searchQuery: controlledSearch,
  brands: controlledBrands,
  refreshToken = 0,
  hideFilters = false,
}: {
  canEdit: boolean;
  onError?: (message: string) => void;
  dateFrom?: string;
  dateTo?: string;
  brandFilter?: string;
  searchQuery?: string;
  brands?: ReloadSimBrand[];
  refreshToken?: number;
  hideFilters?: boolean;
}) {
  const fetchedBrands = useReloadSimBrands();
  const brands = controlledBrands ?? fetchedBrands;

  const [localDateFrom, setLocalDateFrom] = useState(todayIso);
  const [localDateTo, setLocalDateTo] = useState(todayIso);
  const [localBrandFilter, setLocalBrandFilter] = useState('');
  const [localSearch, setLocalSearch] = useState('');

  const dateFrom = controlledFrom ?? localDateFrom;
  const dateTo = controlledTo ?? localDateTo;
  const brandFilter = controlledBrand ?? localBrandFilter;
  const searchQuery = controlledSearch ?? localSearch;

  const [rows, setRows] = useState<CustomerSaleRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMoreServer, setHasMoreServer] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [page, setPage] = useState(1);

  const [editing, setEditing] = useState<CustomerSaleRow | null>(null);
  const [editForm, setEditForm] = useState<EditForm | null>(null);
  const [editError, setEditError] = useState('');
  const [editConflict, setEditConflict] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);

  function refresh() {
    setReloadKey((key) => key + 1);
  }

  useEffect(() => {
    setPage(1);
  }, [dateFrom, dateTo, brandFilter, searchQuery]);

  useEffect(() => {
    let alive = true;
    if (dateFrom && dateTo && dateTo < dateFrom) {
      setLoadError('End date cannot be before start date');
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError('');
    const qs = queryString({
      date_from: dateFrom,
      date_to: dateTo,
      brand_id: brandFilter,
      limit: String(SERVER_PAGE_SIZE),
      offset: '0',
    });
    api<CustomerSaleRow[]>(`/reload-sim/customer-sales?${qs}`)
      .then((data) => {
        if (!alive) return;
        const list = Array.isArray(data) ? data : [];
        setRows(list);
        setHasMoreServer(list.length === SERVER_PAGE_SIZE);
      })
      .catch((err) => {
        if (!alive) return;
        const message = (err as Error).message || 'Could not load reload customer sales.';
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
  }, [dateFrom, dateTo, brandFilter, reloadKey, refreshToken]);

  async function loadMoreFromServer() {
    if (loadingMore || !hasMoreServer) return;
    setLoadingMore(true);
    try {
      const qs = queryString({
        date_from: dateFrom,
        date_to: dateTo,
        brand_id: brandFilter,
        limit: String(SERVER_PAGE_SIZE),
        offset: String(rows.length),
      });
      const data = await api<CustomerSaleRow[]>(`/reload-sim/customer-sales?${qs}`);
      const list = Array.isArray(data) ? data : [];
      setRows((prev) => {
        const seen = new Set(prev.map((row) => row.id));
        return [...prev, ...list.filter((row) => !seen.has(row.id))];
      });
      setHasMoreServer(list.length === SERVER_PAGE_SIZE);
    } catch (err) {
      const message = (err as Error).message || 'Could not load more reload customer sales.';
      onError?.(message);
      toast.error(message);
    } finally {
      setLoadingMore(false);
    }
  }

  const filteredRows = useMemo(
    () =>
      rows.filter((row) =>
        matchesSearch(searchQuery, [row.brand_name, row.notes, row.payment_method, row.created_by, row.business_date]),
      ),
    [rows, searchQuery],
  );

  const totalsByBrandPayment = useMemo(() => {
    const map = new Map<string, { brand_name: string; payment_method: string; total: string }>();
    for (const row of filteredRows) {
      const key = `${row.brand_id}:${row.payment_method}`;
      const previous = map.get(key);
      map.set(key, {
        brand_name: row.brand_name || 'Unknown brand',
        payment_method: row.payment_method,
        total: moneyAdd(previous?.total || '0.00', row.amount),
      });
    }
    return [...map.values()].sort((a, b) => {
      const byBrand = a.brand_name.localeCompare(b.brand_name);
      return byBrand !== 0 ? byBrand : a.payment_method.localeCompare(b.payment_method);
    });
  }, [filteredRows]);

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / HISTORY_PAGE_SIZE));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const pageRows = useMemo(
    () => filteredRows.slice((safePage - 1) * HISTORY_PAGE_SIZE, safePage * HISTORY_PAGE_SIZE),
    [filteredRows, safePage],
  );

  function openEdit(row: CustomerSaleRow) {
    setEditing(row);
    setEditForm({
      brand_id: row.brand_id,
      payment_method: row.payment_method === 'ONLINE' ? 'ONLINE' : 'CASH',
      amount: String(row.amount),
      business_date: row.business_date,
      notes: row.notes || '',
      version: Number(row.version),
    });
    setEditError('');
    setEditConflict(false);
  }

  function closeEdit() {
    if (savingEdit) return;
    setEditing(null);
    setEditForm(null);
    setEditError('');
    setEditConflict(false);
  }

  async function saveEdit() {
    if (!editing || !editForm || savingEdit) return;
    setEditError('');
    setEditConflict(false);
    if (!editForm.brand_id) {
      setEditError('Select a brand');
      return;
    }
    if (!editForm.amount.trim() || !(Number(editForm.amount) > 0)) {
      setEditError('Amount must be greater than 0');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(editForm.business_date)) {
      setEditError('Enter a valid business date');
      return;
    }
    setSavingEdit(true);
    try {
      await api(`/reload-sim/customer-sales/${editing.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          brand_id: editForm.brand_id,
          payment_method: editForm.payment_method,
          amount: editForm.amount,
          business_date: editForm.business_date,
          notes: editForm.notes.trim() || null,
          version: editForm.version,
        }),
      });
      setEditing(null);
      setEditForm(null);
      toast.success('Reload customer sale updated');
      refresh();
    } catch (err) {
      const message = (err as Error).message || 'Could not update reload customer sale';
      if (isVersionConflict(message)) {
        setEditError(VERSION_CONFLICT_MESSAGE);
        setEditConflict(true);
        toast.error(VERSION_CONFLICT_MESSAGE);
      } else if (isDuplicateCustomerSale(message)) {
        setEditError(DUPLICATE_CUSTOMER_SALE_MESSAGE);
        toast.error(DUPLICATE_CUSTOMER_SALE_MESSAGE);
      } else {
        setEditError(message);
        toast.error(message);
      }
    } finally {
      setSavingEdit(false);
    }
  }

  function reloadAfterConflict() {
    setEditing(null);
    setEditForm(null);
    setEditError('');
    setEditConflict(false);
    refresh();
  }

  const editBrands: ReloadSimBrand[] = brands;

  return (
    <section className="glass panel" aria-label="Reload customer sales">
      <div className="section-head">
        <div>
          <span className="eyebrow">RELOAD HISTORY</span>
          <h3>Reload Customer Sales</h3>
          <p className="muted">Daily total reload amounts sold to customers, recorded per brand and payment method.</p>
        </div>
        {!hideFilters && (
          <button type="button" className="btn-secondary btn-sm" onClick={refresh} disabled={loading}>
            {loading ? 'Loading…' : 'Refresh'}
          </button>
        )}
      </div>

      <div className="detail-card" aria-label="Totals by brand and payment">
        <b>Totals by brand and payment</b>
        {totalsByBrandPayment.length === 0 ? (
          <span className="muted">No customer sales in this range.</span>
        ) : (
          totalsByBrandPayment.map((item) => (
            <div
              key={`${item.brand_name}:${item.payment_method}`}
              style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--space-3)' }}
            >
              <span>{item.brand_name} · {item.payment_method}</span>
              <b>{formatRs(item.total)}</b>
            </div>
          ))
        )}
      </div>

      {!hideFilters && (
        <>
          <DateRangeFilter
            dateFrom={dateFrom}
            dateTo={dateTo}
            onFromChange={setLocalDateFrom}
            onToChange={setLocalDateTo}
            brandId={brandFilter}
            onBrandChange={setLocalBrandFilter}
            brands={brands}
          />
          <div className="search-row" style={{ marginTop: 'var(--space-2)' }}>
            <input
              aria-label="Search reload customer sales"
              placeholder="Search notes or brand…"
              value={localSearch}
              onChange={(event) => setLocalSearch(event.target.value)}
            />
          </div>
        </>
      )}

      {loadError && (
        <div className="error-banner" role="alert">
          <span>{loadError}</span>
          <button type="button" className="btn-secondary btn-sm" onClick={refresh}>Retry</button>
        </div>
      )}

      {loading && rows.length === 0 ? (
        <p className="muted"><span className="spinner" /> Loading customer sales…</p>
      ) : filteredRows.length === 0 ? (
        <p className="muted">No reload customer sales for this range.</p>
      ) : (
        <>
          <div className="data-table-wrap">
            <table className="data-table data-table--compact data-table--wide">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Brand</th>
                  <th>Payment</th>
                  <th className="num">Amount</th>
                  <th>Notes</th>
                  <th>Created By</th>
                  {canEdit && <th className="actions">Actions</th>}
                </tr>
              </thead>
              <tbody>
                {pageRows.map((row) => (
                  <tr key={row.id}>
                    <td>{row.business_date}</td>
                    <td>{row.brand_name || '—'}</td>
                    <td>{row.payment_method}</td>
                    <td className="num">{formatRs(row.amount)}</td>
                    <td>{row.notes || '—'}</td>
                    <td>{row.created_by || '—'}</td>
                    {canEdit && (
                      <td className="actions">
                        <button
                          type="button"
                          className="btn-secondary btn-sm"
                          onClick={() => openEdit(row)}
                        >
                          Edit
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <HistoryPagination
            page={safePage}
            totalItems={filteredRows.length}
            onPageChange={setPage}
            hasMoreServer={hasMoreServer}
            loadingMore={loadingMore}
            onLoadMoreServer={() => void loadMoreFromServer()}
            label="Reload customer sales"
          />
        </>
      )}

      {editing && editForm && (
        <Modal ariaLabel="Edit reload customer sale" onBackdropClick={closeEdit}>
          <div className="modal-card" style={{ width: 'min(520px, 100%)' }}>
            <div className="modal-header">
              <h3>Edit reload customer sale</h3>
              <button
                type="button"
                className="modal-close"
                aria-label="Close edit reload customer sale"
                onClick={closeEdit}
              >
                <Icon name="close-x" size={16} />
              </button>
            </div>
            <div className="modal-body" style={{ display: 'grid', gap: 'var(--space-3)' }}>
              {editError && (
                <div className="error-banner" role="alert">
                  <span>{editError}</span>
                  {editConflict && (
                    <button type="button" className="btn-secondary btn-sm" onClick={reloadAfterConflict}>
                      Reload data
                    </button>
                  )}
                </div>
              )}
              <input type="hidden" name="version" value={editForm.version} readOnly />
              <div className="field">
                <label>Brand</label>
                <select
                  aria-label="Edit brand"
                  value={editForm.brand_id}
                  onChange={(event) =>
                    setEditForm((current) =>
                      current ? { ...current, brand_id: event.target.value } : current,
                    )
                  }
                >
                  {editBrands.length === 0 && (
                    <option value={editForm.brand_id}>{editing.brand_name || 'Current brand'}</option>
                  )}
                  {editBrands
                    .filter((brand) => brand.is_active !== false || brand.id === editForm.brand_id)
                    .map((brand) => (
                      <option key={brand.id} value={brand.id}>
                        {brand.name}
                      </option>
                    ))}
                  {editBrands.length > 0 &&
                    !editBrands.some((brand) => brand.id === editForm.brand_id) && (
                      <option value={editForm.brand_id}>
                        {editing.brand_name || 'Current brand'}
                      </option>
                    )}
                </select>
              </div>
              <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
                <legend className="muted" style={{ fontSize: 'var(--text-xs)', marginBottom: 4 }}>Payment Method</legend>
                <div className="inline-control" role="radiogroup" aria-label="Edit payment method">
                  <label className="check">
                    <input
                      type="radio"
                      name="edit-reload-payment-method"
                      value="CASH"
                      checked={editForm.payment_method === 'CASH'}
                      onChange={() =>
                        setEditForm((current) =>
                          current ? { ...current, payment_method: 'CASH' } : current,
                        )
                      }
                    />
                    Edit CASH
                  </label>
                  <label className="check">
                    <input
                      type="radio"
                      name="edit-reload-payment-method"
                      value="ONLINE"
                      checked={editForm.payment_method === 'ONLINE'}
                      onChange={() =>
                        setEditForm((current) =>
                          current ? { ...current, payment_method: 'ONLINE' } : current,
                        )
                      }
                    />
                    Edit ONLINE
                  </label>
                </div>
              </fieldset>
              <div className="field">
                <label>Amount (Rs.)</label>
                <input
                  {...moneyInputProps(editForm.amount, (value) =>
                    setEditForm((current) => (current ? { ...current, amount: value } : current)),
                  )}
                  aria-label="Edit amount (Rs.)"
                />
              </div>
              <div className="field">
                <label>Business Date</label>
                <input
                  type="date"
                  aria-label="Edit business date"
                  value={editForm.business_date}
                  onChange={(event) =>
                    setEditForm((current) =>
                      current ? { ...current, business_date: event.target.value } : current,
                    )
                  }
                />
              </div>
              <div className="field">
                <label>Notes</label>
                <input
                  aria-label="Edit notes"
                  value={editForm.notes}
                  onChange={(event) =>
                    setEditForm((current) =>
                      current ? { ...current, notes: event.target.value } : current,
                    )
                  }
                />
              </div>
            </div>
            <div className="modal-actions">
              <button type="button" className="btn-ghost" onClick={closeEdit} disabled={savingEdit}>
                Cancel
              </button>
              <button
                type="button"
                className="btn-primary"
                onClick={() => void saveEdit()}
                disabled={savingEdit}
              >
                {savingEdit ? 'Saving…' : 'Save'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}

export default ReloadCustomerSalesPanel;
