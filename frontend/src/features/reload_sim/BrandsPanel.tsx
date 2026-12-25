import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import { toast } from '../../ui/toast';
import { useModal } from '../../ui/modals';
import { Modal } from '../../ui/Modal';
import { Icon } from '../../components/Icon';
import type { ReloadSimBrand } from './reloadSimShared';

type Props = {
  canManage: boolean;
  onError?: (message: string) => void;
};

const PROFIT_INPUT_PATTERN = /^\d*\.?\d{0,2}$/;
const BRAND_IN_USE_MESSAGE = 'Brand is in use — deactivate instead';

function validateProfit(value: string): string {
  const trimmed = value.trim();
  if (trimmed === '') return '';
  if (!PROFIT_INPUT_PATTERN.test(trimmed)) return 'Profit % must be a number between 0 and 100';
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
    return 'Profit % must be between 0 and 100';
  }
  return '';
}

/**
 * Admin brand management for the Reload & SIM tab.
 * Component-level guard mirrors the backend RELOAD_SIM_BRAND_MANAGE check.
 */
export function BrandsPanel({ canManage }: Props) {
  const modal = useModal();
  const [rows, setRows] = useState<ReloadSimBrand[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [search, setSearch] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  const [newName, setNewName] = useState('');
  const [newPercent, setNewPercent] = useState('');
  const [createError, setCreateError] = useState('');
  const [busy, setBusy] = useState('');

  const [editing, setEditing] = useState<ReloadSimBrand | null>(null);
  const [editName, setEditName] = useState('');
  const [editPercent, setEditPercent] = useState('');
  const [editActive, setEditActive] = useState(true);
  const [editError, setEditError] = useState('');

  function refresh() {
    setReloadKey((key) => key + 1);
  }

  useEffect(() => {
    if (!canManage) return;
    let alive = true;
    const timer = window.setTimeout(() => {
      setLoading(true);
      setLoadError('');
      api<ReloadSimBrand[]>(
        `/reload-sim/brands?q=${encodeURIComponent(search.trim())}&include_inactive=true`,
      )
        .then((data) => {
          if (alive) setRows(Array.isArray(data) ? data : []);
        })
        .catch((err) => {
          if (alive) setLoadError((err as Error).message || 'Could not load brands.');
        })
        .finally(() => {
          if (alive) setLoading(false);
        });
    }, search.trim() ? 300 : 0);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [canManage, search, reloadKey]);

  if (!canManage) return null;

  async function createBrand() {
    if (busy) return;
    setCreateError('');
    const name = newName.trim();
    if (!name) {
      setCreateError('Brand name is required');
      return;
    }
    const profitError = validateProfit(newPercent);
    if (profitError) {
      setCreateError(profitError);
      return;
    }
    setBusy('create');
    try {
      await api('/reload-sim/brands', {
        method: 'POST',
        body: JSON.stringify({
          name,
          reload_profit_percent: newPercent.trim() === '' ? null : newPercent.trim(),
        }),
      });
      setNewName('');
      setNewPercent('');
      toast.success('Brand created');
      refresh();
    } catch (err) {
      const message = (err as Error).message || 'Could not create brand';
      const friendly = /already exists|duplicate/i.test(message)
        ? 'Brand already exists'
        : message;
      setCreateError(friendly);
      toast.error(friendly);
    } finally {
      setBusy('');
    }
  }

  function openEdit(row: ReloadSimBrand) {
    setEditing(row);
    setEditName(row.name);
    setEditPercent(
      row.reload_profit_percent === null || row.reload_profit_percent === undefined
        ? ''
        : String(row.reload_profit_percent),
    );
    setEditActive(row.is_active);
    setEditError('');
  }

  function closeEdit() {
    if (busy === 'edit') return;
    setEditing(null);
    setEditError('');
  }

  async function saveEdit() {
    if (!editing || busy === 'edit') return;
    setEditError('');
    const name = editName.trim();
    if (!name) {
      setEditError('Brand name is required');
      return;
    }
    const profitError = validateProfit(editPercent);
    if (profitError) {
      setEditError(profitError);
      return;
    }
    setBusy('edit');
    try {
      await api(`/reload-sim/brands/${editing.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          name,
          is_active: editActive,
          reload_profit_percent: editPercent.trim() === '' ? null : editPercent.trim(),
        }),
      });
      setEditing(null);
      toast.success('Brand updated');
      refresh();
    } catch (err) {
      const message = (err as Error).message || 'Could not update brand';
      const friendly = /already exists|duplicate/i.test(message)
        ? 'Brand already exists'
        : message;
      setEditError(friendly);
      toast.error(friendly);
    } finally {
      setBusy('');
    }
  }

  async function toggleActive(row: ReloadSimBrand) {
    if (busy) return;
    setActionError('');
    setBusy(`toggle-${row.id}`);
    try {
      await api(`/reload-sim/brands/${row.id}`, {
        method: 'PUT',
        body: JSON.stringify({ is_active: !row.is_active }),
      });
      toast.success(row.is_active ? 'Brand deactivated' : 'Brand activated');
      refresh();
    } catch (err) {
      const message = (err as Error).message || 'Could not update brand';
      setActionError(message);
      toast.error(message);
    } finally {
      setBusy('');
    }
  }

  async function removeBrand(row: ReloadSimBrand) {
    if (busy) return;
    setActionError('');
    const confirmed = await modal.confirm({
      title: 'Delete brand?',
      message: `Delete "${row.name}"? Brands used by reload/SIM entries cannot be deleted — deactivate instead.`,
      confirmText: 'Delete brand',
    });
    if (!confirmed) return;
    setBusy(`delete-${row.id}`);
    try {
      await api(`/reload-sim/brands/${row.id}`, { method: 'DELETE' });
      toast.success('Brand deleted');
      refresh();
    } catch (err) {
      const message = (err as Error).message || 'Could not delete brand';
      const friendly = /in use|referenced|deactivate|cannot delete/i.test(message)
        ? BRAND_IN_USE_MESSAGE
        : message;
      setActionError(friendly);
      toast.error(friendly);
    } finally {
      setBusy('');
    }
  }

  return (
    <section className="glass panel" aria-label="Reload & SIM brands">
      <div className="section-head">
        <div>
          <span className="eyebrow">ADMIN</span>
          <h3>Reload &amp; SIM Brands</h3>
          <p className="muted">
            Manage reload/SIM brands and their reload profit percentage. Brands in use cannot be deleted.
          </p>
        </div>
        <button type="button" className="btn-secondary btn-sm" onClick={refresh} disabled={loading}>
          {loading ? 'Loading…' : 'Refresh'}
        </button>
      </div>

      {loadError && (
        <div className="error-banner" role="alert">
          <span>{loadError}</span>
          <button type="button" className="btn-secondary btn-sm" onClick={refresh}>Retry</button>
        </div>
      )}
      {actionError && (
        <div className="error-banner" role="alert">
          <span>{actionError}</span>
          <button type="button" className="btn-secondary btn-sm" onClick={() => setActionError('')}>Dismiss</button>
        </div>
      )}

      <div className="form-grid compact">
        <label>
          Brand name
          <input
            aria-label="Brand name"
            value={newName}
            maxLength={100}
            placeholder="e.g. Dialog"
            onChange={(event) => setNewName(event.target.value)}
          />
        </label>
        <label>
          Reload profit % (optional)
          <input
            type="text"
            inputMode="decimal"
            aria-label="Reload profit % (optional)"
            value={newPercent}
            placeholder="e.g. 4.5"
            onChange={(event) => {
              const value = event.target.value;
              if (value === '' || PROFIT_INPUT_PATTERN.test(value)) setNewPercent(value);
            }}
          />
        </label>
        <div style={{ alignSelf: 'end' }}>
          <button
            type="button"
            className="primary"
            disabled={!!busy || !newName.trim()}
            onClick={() => void createBrand()}
          >
            {busy === 'create' ? 'Saving…' : 'Add Brand'}
          </button>
        </div>
      </div>
      {createError && <p className="field-error" role="alert">{createError}</p>}

      <div className="search-row" style={{ marginTop: 8 }}>
        <input
          aria-label="Search brands"
          placeholder="Search brands…"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <button type="button" onClick={refresh} disabled={loading}>Search</button>
      </div>

      {loading && rows.length === 0 ? (
        <p className="muted"><span className="spinner" /> Loading brands…</p>
      ) : rows.length === 0 ? (
        <p className="muted">No brands found.</p>
      ) : (
        <div className="data-table-wrap">
          <table className="data-table data-table--compact data-table--wide">
            <thead>
              <tr>
                <th>Name</th>
                <th className="num">Profit %</th>
                <th>Status</th>
                <th className="actions">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td><b>{row.name}</b></td>
                  <td className="num">
                    {row.reload_profit_percent === null || row.reload_profit_percent === undefined
                      ? '—'
                      : `${row.reload_profit_percent}%`}
                  </td>
                  <td>
                    <span className={row.is_active ? 'sh-status-ok' : 'sh-status-void'}>
                      {row.is_active ? 'Active' : 'Inactive'}
                    </span>
                  </td>
                  <td className="actions">
                    <div className="button-row">
                      <button
                        type="button"
                        className="btn-secondary btn-sm"
                        disabled={!!busy}
                        onClick={() => openEdit(row)}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        className="btn-secondary btn-sm"
                        disabled={!!busy}
                        onClick={() => void toggleActive(row)}
                      >
                        {row.is_active ? 'Deactivate' : 'Activate'}
                      </button>
                      <button
                        type="button"
                        className="btn-danger btn-sm"
                        disabled={!!busy}
                        onClick={() => void removeBrand(row)}
                      >
                        {busy === `delete-${row.id}` ? 'Deleting…' : 'Delete'}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {editing && (
        <Modal
          ariaLabel="Edit brand"
          onBackdropClick={closeEdit}
        >
          <div className="modal-card" style={{ width: 'min(480px, 100%)' }}>
            <div className="modal-header">
              <h3>Edit brand</h3>
              <button
                type="button"
                className="modal-close"
                aria-label="Close edit brand"
                onClick={closeEdit}
              >
                <Icon name="close-x" size={16} />
              </button>
            </div>
            <div className="modal-body" style={{ display: 'grid', gap: '0.75rem' }}>
              {editError && <div className="error-banner" role="alert"><span>{editError}</span></div>}
              <div className="field">
                <label>Brand name</label>
                <input
                  aria-label="Edit brand name"
                  value={editName}
                  maxLength={100}
                  onChange={(event) => setEditName(event.target.value)}
                />
              </div>
              <div className="field">
                <label>Reload profit % (optional)</label>
                <input
                  type="text"
                  inputMode="decimal"
                  aria-label="Edit reload profit %"
                  value={editPercent}
                  onChange={(event) => {
                    const value = event.target.value;
                    if (value === '' || PROFIT_INPUT_PATTERN.test(value)) setEditPercent(value);
                  }}
                />
              </div>
              <label className="check">
                <input
                  type="checkbox"
                  checked={editActive}
                  onChange={(event) => setEditActive(event.target.checked)}
                />
                Active
              </label>
            </div>
            <div className="modal-actions">
              <button type="button" className="btn-ghost" onClick={closeEdit} disabled={busy === 'edit'}>
                Cancel
              </button>
              <button
                type="button"
                className="btn-primary"
                disabled={busy === 'edit'}
                onClick={() => void saveEdit()}
              >
                {busy === 'edit' ? 'Saving…' : 'Save'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}

export default BrandsPanel;
