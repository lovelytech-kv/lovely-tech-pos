import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { api } from '../../api/client';
import { moneyAdd } from '../../services/money';
import { moneyInputProps } from '../../utils/numberInput';
import { toast } from '../../ui/toast';
import { Modal } from '../../ui/Modal';
import { Icon } from '../../components/Icon';
import {
  BrandPicker,
  DUPLICATE_CUSTOMER_SALE_MESSAGE,
  DateRangeFilter,
  VERSION_CONFLICT_MESSAGE,
  formatRs,
  isDuplicateCustomerSale,
  isVersionConflict,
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

type CreateForm = {
  brand_id: string;
  payment_method: PaymentMethod;
  amount: string;
  business_date: string;
  notes: string;
};

type EditForm = {
  brand_id: string;
  payment_method: PaymentMethod;
  amount: string;
  business_date: string;
  notes: string;
  version: number;
};

function emptyCreateForm(): CreateForm {
  return {
    brand_id: '',
    payment_method: 'CASH',
    amount: '',
    business_date: todayIso(),
    notes: '',
  };
}

export function ReloadCustomerSalesPanel({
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
  const [rows, setRows] = useState<CustomerSaleRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  const [form, setForm] = useState<CreateForm>(() => emptyCreateForm());
  const [formError, setFormError] = useState('');
  const [creating, setCreating] = useState(false);

  const [editing, setEditing] = useState<CustomerSaleRow | null>(null);
  const [editForm, setEditForm] = useState<EditForm | null>(null);
  const [editError, setEditError] = useState('');
  const [editConflict, setEditConflict] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);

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
    const qs = queryString({
      date_from: dateFrom,
      date_to: dateTo,
      brand_id: brandFilter,
    });
    api<CustomerSaleRow[]>(`/reload-sim/customer-sales?${qs}`)
      .then((data) => {
        if (alive) setRows(Array.isArray(data) ? data : []);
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
  }, [dateFrom, dateTo, brandFilter, reloadKey]);

  const totalsByBrandPayment = useMemo(() => {
    const map = new Map<string, { brand_name: string; payment_method: string; total: string }>();
    for (const row of rows) {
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
  }, [rows]);

  async function createCustomerSale(event?: FormEvent) {
    event?.preventDefault();
    if (creating) return;
    setFormError('');
    if (!form.brand_id) {
      setFormError('Select a brand');
      return;
    }
    if (!form.amount.trim() || !(Number(form.amount) > 0)) {
      setFormError('Amount must be greater than 0');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(form.business_date)) {
      setFormError('Enter a valid business date');
      return;
    }
    setCreating(true);
    try {
      await api('/reload-sim/customer-sales', {
        method: 'POST',
        body: JSON.stringify({
          brand_id: form.brand_id,
          payment_method: form.payment_method,
          amount: form.amount,
          business_date: form.business_date,
          notes: form.notes.trim() || null,
        }),
      });
      setForm((current) => ({ ...current, amount: '', notes: '' }));
      toast.success('Reload customer sale recorded');
      refresh();
    } catch (err) {
      const message = (err as Error).message || 'Could not record reload customer sale';
      const friendly = isDuplicateCustomerSale(message)
        ? DUPLICATE_CUSTOMER_SALE_MESSAGE
        : message;
      setFormError(friendly);
      toast.error(friendly);
    } finally {
      setCreating(false);
    }
  }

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
          <span className="eyebrow">RELOAD</span>
          <h3>Reload Customer Sales (Day-End Totals)</h3>
          <p className="muted">Daily total reload amounts sold to customers, entered once per brand and payment method.</p>
        </div>
        <button type="button" onClick={refresh} disabled={loading}>
          {loading ? 'Loading…' : 'Refresh'}
        </button>
      </div>

      <div className="detail-card" aria-label="Totals by brand and payment">
        <b>Totals by brand and payment</b>
        {totalsByBrandPayment.length === 0 ? (
          <span className="muted">No customer sales in this range.</span>
        ) : (
          totalsByBrandPayment.map((item) => (
            <div
              key={`${item.brand_name}:${item.payment_method}`}
              style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}
            >
              <span>{item.brand_name} · {item.payment_method}</span>
              <b>{formatRs(item.total)}</b>
            </div>
          ))
        )}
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

      {loadError && (
        <div className="error-banner" role="alert">
          <span>{loadError}</span>
          <button type="button" className="btn-secondary btn-sm" onClick={refresh}>Retry</button>
        </div>
      )}

      <form onSubmit={(event) => void createCustomerSale(event)}>
        <div className="form-grid compact">
          <BrandPicker
            label="Brand"
            value={form.brand_id}
            onChange={(value) => setForm((current) => ({ ...current, brand_id: value }))}
            brands={brands}
          />
          <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="muted" style={{ fontSize: 'var(--text-xs)', marginBottom: 4 }}>Payment Method</legend>
            <div className="inline-control" role="radiogroup" aria-label="Payment Method">
              <label className="check">
                <input
                  type="radio"
                  name="create-reload-payment-method"
                  value="CASH"
                  checked={form.payment_method === 'CASH'}
                  onChange={() => setForm((current) => ({ ...current, payment_method: 'CASH' }))}
                />
                CASH
              </label>
              <label className="check">
                <input
                  type="radio"
                  name="create-reload-payment-method"
                  value="ONLINE"
                  checked={form.payment_method === 'ONLINE'}
                  onChange={() => setForm((current) => ({ ...current, payment_method: 'ONLINE' }))}
                />
                ONLINE
              </label>
            </div>
          </fieldset>
          <label>
            Amount (Rs.)
            <input
              {...moneyInputProps(form.amount, (value) =>
                setForm((current) => ({ ...current, amount: value })),
              )}
              aria-label="Amount (Rs.)"
              placeholder="0.00"
            />
          </label>
          <label>
            Business Date
            <input
              type="date"
              aria-label="Business Date"
              value={form.business_date}
              onChange={(event) =>
                setForm((current) => ({ ...current, business_date: event.target.value }))
              }
            />
          </label>
          <label>
            Notes
            <input
              aria-label="Notes"
              value={form.notes}
              placeholder="Optional"
              onChange={(event) =>
                setForm((current) => ({ ...current, notes: event.target.value }))
              }
            />
          </label>
          <div style={{ alignSelf: 'end' }}>
            <button type="submit" className="primary" disabled={creating}>
              {creating ? 'Saving…' : 'Add Customer Sale'}
            </button>
          </div>
        </div>
        <p className="muted" style={{ fontSize: 'var(--text-xs)', marginTop: 0 }}>
          Enter the total reload amount sold to customers for this brand and payment method. POS cash drawer includes CASH totals only.
        </p>
        {formError && <p className="field-error" role="alert">{formError}</p>}
      </form>

      {loading && rows.length === 0 ? (
        <p className="muted"><span className="spinner" /> Loading customer sales…</p>
      ) : rows.length === 0 ? (
        <p className="muted">No reload customer sales for this range.</p>
      ) : (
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
              {rows.map((row) => (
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
            <div className="modal-body" style={{ display: 'grid', gap: '0.75rem' }}>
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
