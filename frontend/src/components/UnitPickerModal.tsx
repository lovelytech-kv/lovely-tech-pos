import { useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import { api } from '../api/client';
import { money } from '../services/money';
import { Icon } from './Icon';
import { Modal } from '../ui/Modal';

export type AvailableUnit = {
  unit_id: string;
  serial_number: string;
  purchase_lot_id: string | null;
  lot_date: string | null;
  is_fifo_next: boolean;
  unit_cost: string | number | null;
  purchase_line_id: string | null;
};

type Props = {
  itemId: string;
  itemLabel?: string;
  isAdmin: boolean;
  title?: string;
  onSelect: (unit: AvailableUnit) => void;
  onClose: () => void;
  onError?: (message: string) => void;
};

function formatLotDate(value?: string | null): string {
  if (!value) return '—';
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(value);
  return match ? match[1] : value;
}

/**
 * Shared unit picker (Chunk 6c) used by POS sale lines and repair parts.
 * Lists FIFO-ordered IN_STOCK units for a unit-tracked item, supports
 * barcode-scanner style exact-match selection and hides costs from cashiers.
 */
export function UnitPickerModal({
  itemId,
  itemLabel,
  isAdmin,
  title = 'Select Unit',
  onSelect,
  onClose,
  onError,
}: Props) {
  const [units, setUnits] = useState<AvailableUnit[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError('');
    api<AvailableUnit[]>(`/inventory/items/${encodeURIComponent(itemId)}/available-units?limit=100`)
      .then((rows) => {
        if (!live) return;
        setUnits(Array.isArray(rows) ? rows : []);
      })
      .catch((err) => {
        if (!live) return;
        const message = (err as Error).message;
        setError(message);
        onError?.(message);
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => { live = false; };
  }, [itemId]);

  const trimmedQuery = query.trim();
  const filtered = useMemo(() => {
    if (!trimmedQuery) return units;
    const term = trimmedQuery.toLowerCase();
    return units.filter((unit) => unit.serial_number.toLowerCase().includes(term));
  }, [units, trimmedQuery]);

  function findExact(value: string): AvailableUnit | undefined {
    const term = value.trim().toLowerCase();
    if (!term) return undefined;
    return units.find((unit) => unit.serial_number.toLowerCase() === term);
  }

  function handleQueryChange(value: string) {
    setQuery(value);
    const exact = findExact(value);
    if (exact) onSelect(exact);
  }

  function handleSearchKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    const exact = findExact(query);
    if (exact) onSelect(exact);
  }

  return (
    <Modal onBackdropClick={onClose}>
      <div
        className="modal-card unit-picker-modal"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="modal-header">
          <div>
            <span className="eyebrow">UNIT TRACKING</span>
            <h3>{title}{itemLabel ? ` — ${itemLabel}` : ''}</h3>
          </div>
          <button type="button" className="modal-close" onClick={onClose} aria-label="Close">
            <Icon name="close-x" size={18} />
          </button>
        </div>
        <div className="modal-body">
          <div className="search-row unit-picker-search">
            <input
              autoFocus
              value={query}
              onChange={(event) => handleQueryChange(event.target.value)}
              onKeyDown={handleSearchKeyDown}
              placeholder="Scan barcode / type unit code and press Enter"
              aria-label="Search or scan unit code"
            />
          </div>

          {loading && <p className="muted unit-picker-status">Loading available units…</p>}
          {!loading && error && <p className="field-error unit-picker-status">{error}</p>}
          {!loading && !error && units.length === 0 && (
            <div className="empty-state unit-picker-empty">
              <b>No available units in stock</b>
              <span>Units appear here once an admin or cashier purchases this item.</span>
            </div>
          )}
          {!loading && !error && units.length > 0 && filtered.length === 0 && (
            <p className="muted unit-picker-status">No unit matches “{trimmedQuery}”.</p>
          )}

          {!loading && filtered.length > 0 && (
            <div className="unit-picker-list" role="list">
              {filtered.map((unit) => (
                <div
                  key={unit.unit_id}
                  className={`unit-picker-row${unit.is_fifo_next ? ' fifo-next' : ''}`}
                  role="listitem"
                >
                  <div className="unit-picker-main">
                    <b className="unit-picker-code">{unit.serial_number}</b>
                    <span className="unit-picker-lot">Lot date: {formatLotDate(unit.lot_date)}</span>
                    <span className="unit-picker-badges">
                      {unit.is_fifo_next && <span className="feature-badge">FIFO</span>}
                      {unit.is_fifo_next && <span className="unit-picker-fifo-hint">(FIFO Next)</span>}
                    </span>
                  </div>
                  {isAdmin && (
                    <div className="unit-picker-cost">
                      Cost Rs. {unit.unit_cost == null ? '—' : money(unit.unit_cost)}
                    </div>
                  )}
                  <button type="button" className="btn-primary btn-sm" onClick={() => onSelect(unit)}>
                    Select
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="modal-actions">
          <button type="button" className="btn-ghost btn-md" onClick={onClose}>Cancel</button>
        </div>
      </div>
    </Modal>
  );
}
