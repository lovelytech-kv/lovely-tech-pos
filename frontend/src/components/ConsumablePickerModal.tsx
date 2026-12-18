import { useEffect, useState } from 'react';
import { api } from '../api/client';
import { Icon } from './Icon';
import { Modal } from '../ui/Modal';

type ConsumableItem = {
  item_id: string;
  item_code: string;
  description: string;
  stock?: string | number | null;
  item_kind?: string | null;
  tracking_method?: string | null;
};

type Props = {
  repairId: string;
  onAttach: (itemId: string, quantity: string) => Promise<void>;
  onClose: () => void;
  onError?: (message: string) => void;
};

/**
 * Chunk 8a — consumable picker for repairs. Searches only CONSUMABLE items
 * through the inventory search kind filter and lets the user attach a
 * quantity to the selected repair. Costs are never shown to cashiers here;
 * the admin repair detail is the source of truth for FIFO cost.
 */
export function ConsumablePickerModal({ repairId, onAttach, onClose, onError }: Props) {
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [items, setItems] = useState<ConsumableItem[]>([]);
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState('');

  useEffect(() => {
    const id = window.setTimeout(() => setDebouncedQuery(query.trim()), 250);
    return () => window.clearTimeout(id);
  }, [query]);

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError('');
    api<ConsumableItem[]>(
      `/inventory/items/search?q=${encodeURIComponent(debouncedQuery)}&kind=CONSUMABLE`,
    )
      .then((rows) => {
        if (!live) return;
        const list = Array.isArray(rows) ? rows : [];
        setItems(list.filter((row) => !row.item_kind || row.item_kind === 'CONSUMABLE'));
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
  }, [debouncedQuery]);

  function quantityFor(itemId: string): string {
    return quantities[itemId] ?? '1';
  }

  async function attach(item: ConsumableItem) {
    const raw = quantityFor(item.item_id).trim();
    const numeric = Number(raw);
    if (!raw || !Number.isFinite(numeric) || numeric <= 0) {
      setError('Enter a quantity greater than zero.');
      return;
    }
    setBusyId(item.item_id);
    setError('');
    try {
      await onAttach(item.item_id, raw);
      onClose();
    } catch (err) {
      const message = (err as Error).message;
      setError(message);
      onError?.(message);
    } finally {
      setBusyId('');
    }
  }

  return (
    <Modal onBackdropClick={onClose}>
      <div
        className="modal-card unit-picker-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Add Consumable"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="modal-header">
          <div>
            <span className="eyebrow">REPAIR CONSUMABLE</span>
            <h3>Add Consumable</h3>
          </div>
          <button type="button" className="modal-close" onClick={onClose} aria-label="Close">
            <Icon name="close-x" size={18} />
          </button>
        </div>
        <div className="modal-body" data-repair-id={repairId}>
          <div className="search-row unit-picker-search">
            <input
              autoFocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search consumable / barcode / item code"
              aria-label="Search consumables"
            />
          </div>

          {loading && <p className="muted unit-picker-status">Loading consumables…</p>}
          {!loading && error && <p className="field-error unit-picker-status" role="alert">{error}</p>}
          {!loading && !error && items.length === 0 && (
            <div className="empty-state unit-picker-empty">
              <b>No consumables found</b>
              <span>Create consumable items in the Items workspace, then purchase them to add stock.</span>
            </div>
          )}

          {!loading && !error && items.length > 0 && (
            <div className="unit-picker-list" role="list">
              {items.map((item) => (
                <div key={item.item_id} className="unit-picker-row" role="listitem">
                  <div className="unit-picker-main">
                    <b className="unit-picker-code">{item.item_code}</b>
                    <span>{item.description}</span>
                    <span className="unit-picker-lot">Stock: {item.stock ?? '—'}</span>
                  </div>
                  <div className="consumable-picker-qty">
                    <input
                      type="text"
                      inputMode="decimal"
                      value={quantityFor(item.item_id)}
                      onChange={(event) => {
                        const value = event.target.value;
                        setQuantities((prev) => ({ ...prev, [item.item_id]: value }));
                      }}
                      aria-label={`Quantity for ${item.item_code}`}
                    />
                  </div>
                  <button
                    type="button"
                    className="btn-primary btn-sm"
                    disabled={busyId === item.item_id}
                    aria-label={`Add ${item.item_code}`}
                    onClick={() => void attach(item)}
                  >
                    {busyId === item.item_id ? 'Adding…' : 'Add'}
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
