import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { api } from '../../api/client';
import { moneyInputProps, intInputProps } from '../../utils/numberInput';
import { toast } from '../../ui/toast';
import { Modal } from '../../ui/Modal';
import { Icon } from '../../components/Icon';
import {
  BrandPicker,
  DateRangeFilter,
  VERSION_CONFLICT_MESSAGE,
  formatRs,
  isVersionConflict,
  previewTotal,
  queryString,
  todayIso,
  useReloadSimBrands,
  type ReloadSimBrand,
} from './reloadSimShared';

type PaymentMethod = 'CASH' | 'ONLINE';

type SimSaleRow = {
  id: string;
  brand_id: string;
  brand_name: string | null;
  unit_sale_price: string | number;
  quantity: number;
  total_amount: string | number;
  payment_method: PaymentMethod | string;
  business_date: string;
  notes: string | null;
  created_by: string | null;
  version: number;
};

type CreateForm = {
  brand_id: string;
  unit_sale_price: string;
  quantity: string;
  payment_method: PaymentMethod;
  business_date: string;
  notes: string;
};

type EditForm = {
  brand_id: string;
  unit_sale_price: string;
  quantity: string;
  payment_method: PaymentMethod;
  business_date: string;
  notes: string;
  version: number;
};

function emptyCreateForm(): CreateForm {
  return {
    brand_id: '',
    unit_sale_price: '',
    quantity: '1',
    payment_method: 'CASH',
    business_date: todayIso(),
    notes: '',
  };
}

export function SimSalesPanel({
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
  const [rows, setRows] = useState<SimSaleRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  const [form, setForm] = useState<CreateForm>(() => emptyCreateForm());
  const [formError, setFormError] = useState('');
  const [creating, setCreating] = useState(false);

  const [editing, setEditing] = useState<SimSaleRow | null>(null);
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
    api<SimSaleRow[]>(`/reload-sim/sim-sales?${qs}`)
      .then((data) => {
        if (alive) setRows(Array.isArray(data) ? data : []);
      })
      .catch((err) => {
        if (!alive) return;
        const message = (err as Error).message || 'Could not load SIM sales.';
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

  const totalPreview = useMemo(
    () => previewTotal(form.unit_sale_price, form.quantity),
    [form.unit_sale_price, form.quantity],
  );
  const editPreview = useMemo(
    () => (editForm ? previewTotal(editForm.unit_sale_price, editForm.quantity) : '0.00'),
    [editForm],
  );

  async function createSimSale(event?: FormEvent) {
    event?.preventDefault();
    if (creating) return;
    setFormError('');
    if (!form.brand_id) {
      setFormError('Select a brand');
      return;
    }
    if (!form.unit_sale_price.trim() || !(Number(form.unit_sale_price) > 0)) {
      setFormError('Unit sale price must be greater than 0');
      return;
    }
    const quantity = Number(form.quantity);
    if (!Number.isInteger(quantity) || quantity <= 0) {
      setFormError('Quantity must be a positive integer');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(form.business_date)) {
      setFormError('Enter a valid business date');
      return;
    }
    setCreating(true);
    try {
      await api('/reload-sim/sim-sales', {
        method: 'POST',
        body: JSON.stringify({
          brand_id: form.brand_id,
          unit_sale_price: form.unit_sale_price,
          quantity,
          payment_method: form.payment_method,
          business_date: form.business_date,
          notes: form.notes.trim() || null,
        }),
      });
      setForm((current) => ({
        ...current,
        unit_sale_price: '',
        quantity: '1',
        notes: '',
      }));
      toast.success('SIM sale recorded');
      refresh();
    } catch (err) {
      const message = (err as Error).message || 'Could not record SIM sale';
      setFormError(message);
      toast.error(message);
    } finally {
      setCreating(false);
    }
  }

  function openEdit(row: SimSaleRow) {
    setEditing(row);
    setEditForm({
      brand_id: row.brand_id,
      unit_sale_price: String(row.unit_sale_price),
      quantity: String(row.quantity),
      payment_method: row.payment_method === 'ONLINE' ? 'ONLINE' : 'CASH',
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
    if (!editForm.unit_sale_price.trim() || !(Number(editForm.unit_sale_price) > 0)) {
      setEditError('Unit sale price must be greater than 0');
      return;
    }
    const quantity = Number(editForm.quantity);
    if (!Number.isInteger(quantity) || quantity <= 0) {
      setEditError('Quantity must be a positive integer');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(editForm.business_date)) {
      setEditError('Enter a valid business date');
      return;
    }
    setSavingEdit(true);
    try {
      await api(`/reload-sim/sim-sales/${editing.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          brand_id: editForm.brand_id,
          unit_sale_price: editForm.unit_sale_price,
          quantity,
          payment_method: editForm.payment_method,
          business_date: editForm.business_date,
          notes: editForm.notes.trim() || null,
          version: editForm.version,
        }),
      });
      setEditing(null);
      setEditForm(null);
      toast.success('SIM sale updated');
      refresh();
    } catch (err) {
      const message = (err as Error).message || 'Could not update SIM sale';
      if (isVersionConflict(message)) {
        setEditError(VERSION_CONFLICT_MESSAGE);
        setEditConflict(true);
        toast.error(VERSION_CONFLICT_MESSAGE);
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
    <section className="glass panel" aria-label="SIM sales">
      <div className="section-head">
        <div>
          <span className="eyebrow">SIM</span>
          <h3>SIM Sales</h3>
          <p className="muted">SIM units sold to customers. Total amount is computed by the server.</p>
        </div>
        <button type="button" onClick={refresh} disabled={loading}>
          {loading ? 'Loading…' : 'Refresh'}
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

      {loadError && (
        <div className="error-banner" role="alert">
          <span>{loadError}</span>
          <button type="button" className="btn-secondary btn-sm" onClick={refresh}>Retry</button>
        </div>
      )}

      <form onSubmit={(event) => void createSimSale(event)}>
        <div className="form-grid compact">
          <BrandPicker
            label="Brand"
            value={form.brand_id}
            onChange={(value) => setForm((current) => ({ ...current, brand_id: value }))}
            brands={brands}
          />
          <label>
            Unit Sale Price (Rs.)
            <input
              {...moneyInputProps(form.unit_sale_price, (value) =>
                setForm((current) => ({ ...current, unit_sale_price: value })),
              )}
              aria-label="Unit Sale Price (Rs.)"
              placeholder="0.00"
            />
          </label>
          <label>
            Quantity
            <input
              {...intInputProps(form.quantity, (value) =>
                setForm((current) => ({ ...current, quantity: value })),
              )}
              aria-label="Quantity"
            />
          </label>
          <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="muted" style={{ fontSize: 'var(--text-xs)', marginBottom: 4 }}>Payment Method</legend>
            <div className="inline-control" role="radiogroup" aria-label="Payment Method">
              <label className="check">
                <input
                  type="radio"
                  name="create-sim-payment-method"
                  value="CASH"
                  checked={form.payment_method === 'CASH'}
                  onChange={() => setForm((current) => ({ ...current, payment_method: 'CASH' }))}
                />
                CASH
              </label>
              <label className="check">
                <input
                  type="radio"
                  name="create-sim-payment-method"
                  value="ONLINE"
                  checked={form.payment_method === 'ONLINE'}
                  onChange={() => setForm((current) => ({ ...current, payment_method: 'ONLINE' }))}
                />
                ONLINE
              </label>
            </div>
          </fieldset>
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
              {creating ? 'Saving…' : 'Add SIM Sale'}
            </button>
          </div>
        </div>
        <div className="cash-total-box">
          <span>Total Amount</span>
          <strong>{formatRs(totalPreview)}</strong>
        </div>
        <p className="muted" style={{ fontSize: 'var(--text-xs)', marginTop: 0 }}>
          {form.payment_method === 'CASH'
            ? 'CASH sale: included in cash drawer expected balance.'
            : 'ONLINE sale: not included in cash drawer.'}
        </p>
        {formError && <p className="field-error" role="alert">{formError}</p>}
      </form>

      {loading && rows.length === 0 ? (
        <p className="muted"><span className="spinner" /> Loading SIM sales…</p>
      ) : rows.length === 0 ? (
        <p className="muted">No SIM sales for this range.</p>
      ) : (
        <div className="data-table-wrap">
          <table className="data-table data-table--compact data-table--wide">
            <thead>
              <tr>
                <th>Date</th>
                <th>Brand</th>
                <th className="num">Unit Sale Price</th>
                <th className="num">Qty</th>
                <th className="num">Total</th>
                <th>Payment Method</th>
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
                  <td className="num">{formatRs(row.unit_sale_price)}</td>
                  <td className="num">{row.quantity}</td>
                  <td className="num">{formatRs(row.total_amount)}</td>
                  <td>{row.payment_method}</td>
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
        <Modal ariaLabel="Edit SIM sale" onBackdropClick={closeEdit}>
          <div className="modal-card" style={{ width: 'min(520px, 100%)' }}>
            <div className="modal-header">
              <h3>Edit SIM sale</h3>
              <button
                type="button"
                className="modal-close"
                aria-label="Close edit SIM sale"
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
              <div className="field">
                <label>Unit Sale Price (Rs.)</label>
                <input
                  {...moneyInputProps(editForm.unit_sale_price, (value) =>
                    setEditForm((current) =>
                      current ? { ...current, unit_sale_price: value } : current,
                    ),
                  )}
                  aria-label="Edit unit sale price (Rs.)"
                />
              </div>
              <div className="field">
                <label>Quantity</label>
                <input
                  {...intInputProps(editForm.quantity, (value) =>
                    setEditForm((current) =>
                      current ? { ...current, quantity: value } : current,
                    ),
                  )}
                  aria-label="Edit quantity"
                />
              </div>
              <div className="detail-card">
                <span>Total Amount</span>
                <b>{formatRs(editPreview)}</b>
              </div>
              <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
                <legend className="muted" style={{ fontSize: 'var(--text-xs)', marginBottom: 4 }}>Payment Method</legend>
                <div className="inline-control" role="radiogroup" aria-label="Edit payment method">
                  <label className="check">
                    <input
                      type="radio"
                      name="edit-sim-payment-method"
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
                      name="edit-sim-payment-method"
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
              <p className="muted" style={{ fontSize: 'var(--text-xs)', margin: 0 }}>
                {editForm.payment_method === 'CASH'
                  ? 'CASH sale: included in cash drawer expected balance.'
                  : 'ONLINE sale: not included in cash drawer.'}
              </p>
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

export default SimSalesPanel;
