import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { api } from '../../api/client';
import { moneyInputProps } from '../../utils/numberInput';
import { toast } from '../../ui/toast';
import { Modal } from '../../ui/Modal';
import { Icon } from '../../components/Icon';
import {
  BrandPicker,
  DateRangeFilter,
  VERSION_CONFLICT_MESSAGE,
  formatRs,
  isVersionConflict,
  queryString,
  sumAmounts,
  todayIso,
  useReloadSimBrands,
  type ReloadSimBrand,
} from './reloadSimShared';

type TopupRow = {
  id: string;
  brand_id: string;
  brand_name: string | null;
  amount: string | number;
  source: 'DRAWER' | 'OWNER' | string;
  business_date: string;
  notes: string | null;
  created_by: string | null;
  version: number;
};

type CreateForm = {
  brand_id: string;
  amount: string;
  source: 'DRAWER' | 'OWNER';
  business_date: string;
  notes: string;
};

type EditForm = {
  brand_id: string;
  amount: string;
  source: 'DRAWER' | 'OWNER';
  business_date: string;
  notes: string;
  version: number;
};

function emptyCreateForm(): CreateForm {
  return {
    brand_id: '',
    amount: '',
    source: 'DRAWER',
    business_date: todayIso(),
    notes: '',
  };
}

export function ReloadTopupsPanel({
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
  const [rows, setRows] = useState<TopupRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  const [form, setForm] = useState<CreateForm>(() => emptyCreateForm());
  const [formError, setFormError] = useState('');
  const [creating, setCreating] = useState(false);

  const [editing, setEditing] = useState<TopupRow | null>(null);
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
    api<TopupRow[]>(`/reload-sim/topups?${qs}`)
      .then((data) => {
        if (alive) setRows(Array.isArray(data) ? data : []);
      })
      .catch((err) => {
        if (!alive) return;
        const message = (err as Error).message || 'Could not load reload top-ups.';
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

  const total = useMemo(() => sumAmounts(rows), [rows]);

  async function createTopup(event?: FormEvent) {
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
      await api('/reload-sim/topups', {
        method: 'POST',
        body: JSON.stringify({
          brand_id: form.brand_id,
          amount: form.amount,
          source: form.source,
          business_date: form.business_date,
          notes: form.notes.trim() || null,
        }),
      });
      setForm((current) => ({ ...current, amount: '', notes: '' }));
      toast.success('Reload top-up recorded');
      refresh();
    } catch (err) {
      const message = (err as Error).message || 'Could not record reload top-up';
      setFormError(message);
      toast.error(message);
    } finally {
      setCreating(false);
    }
  }

  function openEdit(row: TopupRow) {
    setEditing(row);
    setEditForm({
      brand_id: row.brand_id,
      amount: String(row.amount),
      source: row.source === 'OWNER' ? 'OWNER' : 'DRAWER',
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
      await api(`/reload-sim/topups/${editing.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          brand_id: editForm.brand_id,
          amount: editForm.amount,
          source: editForm.source,
          business_date: editForm.business_date,
          notes: editForm.notes.trim() || null,
          version: editForm.version,
        }),
      });
      setEditing(null);
      setEditForm(null);
      toast.success('Reload top-up updated');
      refresh();
    } catch (err) {
      const message = (err as Error).message || 'Could not update reload top-up';
      if (isVersionConflict(message)) {
        setEditError(VERSION_CONFLICT_MESSAGE);
        setEditConflict(true);
      } else {
        setEditError(message);
      }
      toast.error(isVersionConflict(message) ? VERSION_CONFLICT_MESSAGE : message);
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
    <section className="glass panel" aria-label="Reload top-ups">
      <div className="section-head">
        <div>
          <span className="eyebrow">RELOAD</span>
          <h3>Reload Top-ups</h3>
          <p className="muted">Agent wallet top-ups recorded from the cash drawer or owner personal funds.</p>
        </div>
        <button type="button" onClick={refresh} disabled={loading}>
          {loading ? 'Loading…' : 'Refresh'}
        </button>
      </div>

      <div className="status-strip" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))' }}>
        <div>
          <span>Total Top-ups (filtered)</span>
          <b>{formatRs(total)}</b>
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

      <form onSubmit={(event) => void createTopup(event)}>
        <div className="form-grid compact">
          <BrandPicker
            label="Brand"
            value={form.brand_id}
            onChange={(value) => setForm((current) => ({ ...current, brand_id: value }))}
            brands={brands}
          />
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
            Source
            <select
              aria-label="Source"
              value={form.source}
              onChange={(event) =>
                setForm((current) => ({
                  ...current,
                  source: event.target.value === 'OWNER' ? 'OWNER' : 'DRAWER',
                }))
              }
            >
              <option value="DRAWER">From Cash Drawer</option>
              <option value="OWNER">From Owner Personal</option>
            </select>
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
              {creating ? 'Saving…' : 'Add Top-up'}
            </button>
          </div>
        </div>
        <p className="muted" style={{ fontSize: 'var(--text-xs)', marginTop: 0 }}>
          From Cash Drawer: This amount will be subtracted from today&apos;s cash drawer expected balance.
        </p>
        {formError && <p className="field-error" role="alert">{formError}</p>}
      </form>

      {loading && rows.length === 0 ? (
        <p className="muted"><span className="spinner" /> Loading top-ups…</p>
      ) : rows.length === 0 ? (
        <p className="muted">No reload top-ups for this range.</p>
      ) : (
        <div className="data-table-wrap">
          <table className="data-table data-table--compact data-table--wide">
            <thead>
              <tr>
                <th>Date</th>
                <th>Brand</th>
                <th className="num">Amount</th>
                <th>Source</th>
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
                  <td className="num">{formatRs(row.amount)}</td>
                  <td>{row.source}</td>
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
        <Modal ariaLabel="Edit reload top-up" onBackdropClick={closeEdit}>
          <div className="modal-card" style={{ width: 'min(520px, 100%)' }}>
            <div className="modal-header">
              <h3>Edit reload top-up</h3>
              <button
                type="button"
                className="modal-close"
                aria-label="Close edit reload top-up"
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
                <label>Amount (Rs.)</label>
                <input
                  {...moneyInputProps(editForm.amount, (value) =>
                    setEditForm((current) => (current ? { ...current, amount: value } : current)),
                  )}
                  aria-label="Edit amount (Rs.)"
                />
              </div>
              <div className="field">
                <label>Source</label>
                <select
                  aria-label="Edit source"
                  value={editForm.source}
                  onChange={(event) =>
                    setEditForm((current) =>
                      current
                        ? {
                            ...current,
                            source: event.target.value === 'OWNER' ? 'OWNER' : 'DRAWER',
                          }
                        : current,
                    )
                  }
                >
                  <option value="DRAWER">From Cash Drawer</option>
                  <option value="OWNER">From Owner Personal</option>
                </select>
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

export default ReloadTopupsPanel;
