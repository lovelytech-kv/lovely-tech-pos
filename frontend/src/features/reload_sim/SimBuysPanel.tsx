import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { api } from '../../api/client';
import { moneyAdd } from '../../services/money';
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

type SimBuyRow = {
  id: string;
  brand_id: string;
  brand_name: string | null;
  unit_buy_price: string | number;
  quantity: number;
  total_cost: string | number;
  drawer_effect: boolean;
  business_date: string;
  notes: string | null;
  created_by: string | null;
  version: number;
};

type CreateForm = {
  brand_id: string;
  unit_buy_price: string;
  quantity: string;
  drawer_effect: boolean;
  business_date: string;
  notes: string;
};

type EditForm = {
  brand_id: string;
  unit_buy_price: string;
  quantity: string;
  drawer_effect: boolean;
  business_date: string;
  notes: string;
  version: number;
};

function emptyCreateForm(): CreateForm {
  return {
    brand_id: '',
    unit_buy_price: '',
    quantity: '1',
    drawer_effect: true,
    business_date: todayIso(),
    notes: '',
  };
}

export function SimBuysPanel({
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
  const [rows, setRows] = useState<SimBuyRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  const [form, setForm] = useState<CreateForm>(() => emptyCreateForm());
  const [formError, setFormError] = useState('');
  const [creating, setCreating] = useState(false);

  const [editing, setEditing] = useState<SimBuyRow | null>(null);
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
    api<SimBuyRow[]>(`/reload-sim/sim-buys?${qs}`)
      .then((data) => {
        if (alive) setRows(Array.isArray(data) ? data : []);
      })
      .catch((err) => {
        if (!alive) return;
        const message = (err as Error).message || 'Could not load SIM buys.';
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
    () => previewTotal(form.unit_buy_price, form.quantity),
    [form.unit_buy_price, form.quantity],
  );
  const editPreview = useMemo(
    () => (editForm ? previewTotal(editForm.unit_buy_price, editForm.quantity) : '0.00'),
    [editForm],
  );
  const totalFiltered = useMemo(
    () => rows.reduce((sum, row) => moneyAdd(sum, row.total_cost ?? 0), '0.00'),
    [rows],
  );

  async function createSimBuy(event?: FormEvent) {
    event?.preventDefault();
    if (creating) return;
    setFormError('');
    if (!form.brand_id) {
      setFormError('Select a brand');
      return;
    }
    if (!form.unit_buy_price.trim() || !(Number(form.unit_buy_price) > 0)) {
      setFormError('Unit buy price must be greater than 0');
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
      await api('/reload-sim/sim-buys', {
        method: 'POST',
        body: JSON.stringify({
          brand_id: form.brand_id,
          unit_buy_price: form.unit_buy_price,
          quantity,
          drawer_effect: form.drawer_effect,
          business_date: form.business_date,
          notes: form.notes.trim() || null,
        }),
      });
      setForm((current) => ({
        ...current,
        unit_buy_price: '',
        quantity: '1',
        notes: '',
      }));
      toast.success('SIM buy recorded');
      refresh();
    } catch (err) {
      const message = (err as Error).message || 'Could not record SIM buy';
      setFormError(message);
      toast.error(message);
    } finally {
      setCreating(false);
    }
  }

  function openEdit(row: SimBuyRow) {
    setEditing(row);
    setEditForm({
      brand_id: row.brand_id,
      unit_buy_price: String(row.unit_buy_price),
      quantity: String(row.quantity),
      drawer_effect: Boolean(row.drawer_effect),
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
    if (!editForm.unit_buy_price.trim() || !(Number(editForm.unit_buy_price) > 0)) {
      setEditError('Unit buy price must be greater than 0');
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
      await api(`/reload-sim/sim-buys/${editing.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          brand_id: editForm.brand_id,
          unit_buy_price: editForm.unit_buy_price,
          quantity,
          drawer_effect: editForm.drawer_effect,
          business_date: editForm.business_date,
          notes: editForm.notes.trim() || null,
          version: editForm.version,
        }),
      });
      setEditing(null);
      setEditForm(null);
      toast.success('SIM buy updated');
      refresh();
    } catch (err) {
      const message = (err as Error).message || 'Could not update SIM buy';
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
    <section className="glass panel" aria-label="SIM buys">
      <div className="section-head">
        <div>
          <span className="eyebrow">SIM</span>
          <h3>SIM Buys</h3>
          <p className="muted">SIM stock purchases. Total cost is computed as unit buy price × quantity by the server.</p>
        </div>
        <button type="button" onClick={refresh} disabled={loading}>
          {loading ? 'Loading…' : 'Refresh'}
        </button>
      </div>

      <div className="status-strip" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))' }}>
        <div>
          <span>Total SIM Buy Cost (filtered)</span>
          <b>{formatRs(totalFiltered)}</b>
        </div>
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

      <form onSubmit={(event) => void createSimBuy(event)}>
        <div className="form-grid compact">
          <BrandPicker
            label="Brand"
            value={form.brand_id}
            onChange={(value) => setForm((current) => ({ ...current, brand_id: value }))}
            brands={brands}
          />
          <label>
            Unit Buy Price (Rs.)
            <input
              {...moneyInputProps(form.unit_buy_price, (value) =>
                setForm((current) => ({ ...current, unit_buy_price: value })),
              )}
              aria-label="Unit Buy Price (Rs.)"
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
              {creating ? 'Saving…' : 'Add SIM Buy'}
            </button>
          </div>
        </div>
        <div className="cash-total-box">
          <span>Total Cost</span>
          <strong>{formatRs(totalPreview)}</strong>
        </div>
        <label className="check">
          <input
            type="checkbox"
            checked={form.drawer_effect}
            onChange={(event) =>
              setForm((current) => ({ ...current, drawer_effect: event.target.checked }))
            }
          />
          Deduct from cash drawer
        </label>
        {form.drawer_effect && (
          <p className="muted" style={{ fontSize: 'var(--text-xs)', marginTop: 0 }}>
            This amount will be subtracted from today&apos;s cash drawer expected balance.
          </p>
        )}
        {formError && <p className="field-error" role="alert">{formError}</p>}
      </form>

      {loading && rows.length === 0 ? (
        <p className="muted"><span className="spinner" /> Loading SIM buys…</p>
      ) : rows.length === 0 ? (
        <p className="muted">No SIM buys for this range.</p>
      ) : (
        <div className="data-table-wrap">
          <table className="data-table data-table--compact data-table--wide">
            <thead>
              <tr>
                <th>Date</th>
                <th>Brand</th>
                <th className="num">Unit Buy Price</th>
                <th className="num">Qty</th>
                <th className="num">Total</th>
                <th>Drawer Effect</th>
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
                  <td className="num">{formatRs(row.unit_buy_price)}</td>
                  <td className="num">{row.quantity}</td>
                  <td className="num">{formatRs(row.total_cost)}</td>
                  <td>{row.drawer_effect ? 'Deduct' : 'No'}</td>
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
        <Modal ariaLabel="Edit SIM buy" onBackdropClick={closeEdit}>
          <div className="modal-card" style={{ width: 'min(520px, 100%)' }}>
            <div className="modal-header">
              <h3>Edit SIM buy</h3>
              <button
                type="button"
                className="modal-close"
                aria-label="Close edit SIM buy"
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
                <label>Unit Buy Price (Rs.)</label>
                <input
                  {...moneyInputProps(editForm.unit_buy_price, (value) =>
                    setEditForm((current) =>
                      current ? { ...current, unit_buy_price: value } : current,
                    ),
                  )}
                  aria-label="Edit unit buy price (Rs.)"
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
                <span>Total Cost</span>
                <b>{formatRs(editPreview)}</b>
              </div>
              <label className="check">
                <input
                  type="checkbox"
                  checked={editForm.drawer_effect}
                  onChange={(event) =>
                    setEditForm((current) =>
                      current ? { ...current, drawer_effect: event.target.checked } : current,
                    )
                  }
                />
                Deduct from cash drawer
              </label>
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

export default SimBuysPanel;
