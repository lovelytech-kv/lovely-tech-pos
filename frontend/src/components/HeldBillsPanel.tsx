import { useEffect, useState } from 'react';
import { api } from '../api/client';
import { money } from '../services/money';
import { Icon } from './Icon';
import { Modal } from '../ui/Modal';
import { useOptionalModal } from '../ui/modals';
import { toast } from '../ui/toast';

export type HeldBillType = 'SALE' | 'PURCHASE';

export type HeldBillSummary = {
  id: string;
  hold_type: HeldBillType;
  label: string | null;
  item_count: number;
  total_amount: string | number | null;
  created_at: string;
  updated_at: string;
  cashier_id: string;
  cashier_name: string;
};

export type HeldBillOut = HeldBillSummary & {
  branch_id: string;
  version: number;
  payload: Record<string, any>;
};

type Props = {
  holdType: HeldBillType;
  isAdmin: boolean;
  currentHasItems: boolean;
  replaceMessage?: string;
  onClose: () => void;
  onResumed: (hold: HeldBillOut) => void | Promise<void>;
  onError?: (message: string) => void;
  onChanged: (delta?: number) => void;
};

function formatCreated(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function HeldBillsPanel({
  holdType,
  isAdmin,
  currentHasItems,
  replaceMessage,
  onClose,
  onResumed,
  onError,
  onChanged,
}: Props) {
  const modal = useOptionalModal();
  const [rows, setRows] = useState<HeldBillSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const title = holdType === 'PURCHASE' ? 'Held Purchases' : 'Held Bills';

  async function load() {
    setLoading(true);
    setError('');
    try {
      const result = await api<HeldBillSummary[]>(
        `/held-bills?hold_type=${holdType}&limit=500`,
      );
      setRows(Array.isArray(result) ? result : []);
    } catch (err) {
      const message = errorMessage(err);
      setError(message);
      onError?.(message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [holdType]);

  async function resume(row: HeldBillSummary) {
    if (busyId) return;
    if (currentHasItems) {
      const confirmed = await modal.confirm({
        title: 'Resume held bill',
        message: replaceMessage || 'Current cart will be replaced. Continue?',
        confirmText: 'Resume',
        cancelText: 'Cancel',
      });
      if (!confirmed) return;
    }
    setBusyId(row.id);
    setError('');
    try {
      const full = await api<HeldBillOut>(
        `/held-bills/${encodeURIComponent(row.id)}/resume`,
        { method: 'POST' },
      );
      await onResumed(full);
      onChanged(-1);
      onClose();
    } catch (err) {
      const message = errorMessage(err);
      setError(message);
      toast.error(message);
      onError?.(message);
    } finally {
      setBusyId(null);
    }
  }

  async function remove(row: HeldBillSummary) {
    if (busyId) return;
    const confirmed = await modal.confirm({
      title: 'Delete held bill?',
      message: `Delete ${row.label ? `"${row.label}"` : 'this held bill'}? This cannot be undone.`,
      confirmText: 'Delete',
      cancelText: 'Cancel',
    });
    if (!confirmed) return;
    setBusyId(row.id);
    setError('');
    try {
      await api(`/held-bills/${encodeURIComponent(row.id)}`, { method: 'DELETE' });
      toast.success('Held bill deleted');
      onChanged(-1);
      await load();
    } catch (err) {
      const message = errorMessage(err);
      setError(message);
      toast.error(message);
      onError?.(message);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <Modal onBackdropClick={onClose}>
      <div
        className="modal-card held-bills-modal"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="modal-header">
          <div>
            <span className="eyebrow">HELD BILLS</span>
            <h3>{title}</h3>
          </div>
          <button type="button" className="modal-close" onClick={onClose} aria-label="Close">
            <Icon name="close-x" size={18} />
          </button>
        </div>
        <div className="modal-body">
          <div className="button-row" style={{ justifyContent: 'space-between', marginBottom: '0.75rem' }}>
            <span className="muted">{rows.length} held</span>
            <button type="button" className="btn-secondary btn-sm" onClick={() => void load()} disabled={loading}>
              {loading ? 'Loading…' : 'Refresh'}
            </button>
          </div>
          {error && <p className="field-error" role="alert">{error}</p>}
          {loading && rows.length === 0 && <p className="muted">Loading held bills…</p>}
          {!loading && !error && rows.length === 0 && (
            <div className="empty-state">
              <b>No held bills</b>
            </div>
          )}
          {rows.length > 0 && (
            <div className="data-table-wrap">
              <table className="data-table data-table--compact">
                <thead>
                  <tr>
                    <th>Label</th>
                    <th className="num">Items</th>
                    {holdType === 'SALE' && <th className="num">Total</th>}
                    <th>Created</th>
                    {isAdmin && <th>Cashier</th>}
                    <th className="actions">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.id}>
                      <td>{row.label || '—'}</td>
                      <td className="num">{row.item_count}</td>
                      {holdType === 'SALE' && (
                        <td className="num">
                          {row.total_amount == null ? '—' : `Rs. ${money(row.total_amount)}`}
                        </td>
                      )}
                      <td>{formatCreated(row.created_at)}</td>
                      {isAdmin && <td>{row.cashier_name || '—'}</td>}
                      <td className="actions">
                        <div className="button-row">
                          <button
                            type="button"
                            onClick={() => void resume(row)}
                            className="btn-primary btn-sm"
                            disabled={busyId === row.id}
                          >Resume</button>
                          <button
                            type="button"
                            className="btn-ghost-danger btn-sm"
                            onClick={() => void remove(row)}
                            disabled={busyId === row.id}
                          >Delete</button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        <div className="modal-actions">
          <button type="button" className="btn-ghost btn-md" onClick={onClose}>Close</button>
        </div>
      </div>
    </Modal>
  );
}
