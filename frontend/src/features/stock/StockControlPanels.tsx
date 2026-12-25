import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import { useModal } from '../../ui/modals';
import { toast } from '../../ui/toast';
import { intInputProps, signedIntInputProps } from '../../utils/numberInput';

export function StockAdjustPanel({ onError }: { onError: (message: string) => void }) {
  const [item, setItem] = useState('');
  const [search, setSearch] = useState('');
  const [items, setItems] = useState<any[]>([]);
  const [qty, setQty] = useState('');
  const [reason, setReason] = useState('');
  const [units, setUnits] = useState<any[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const chosen = items.find((x: any) => x.item_id === item);
  const serialized = !!chosen?.is_serialized;
  const modal = useModal();

  async function find(termOverride?: string) {
    const q = (termOverride !== undefined ? termOverride : search).trim();
    try {
      setItems(await api<any[]>(`/inventory/items/search?q=${encodeURIComponent(q)}`));
    } catch (e) {
      onError((e as Error).message);
    }
  }

  useEffect(() => {
    const term = search.trim();
    if (!term) return;
    const id = window.setTimeout(() => { void find(term); }, 300);
    return () => window.clearTimeout(id);
  }, [search]);

  async function pickItem(id: string) {
    setItem(id);
    setPicked([]);
    setUnits([]);
    const it = items.find((x: any) => x.item_id === id);
    if (it?.is_serialized) {
      try {
        setUnits(await api<any[]>(`/inventory/serialized/search?q=&item_id=${id}&status=IN_STOCK`));
      } catch (e) {
        onError((e as Error).message);
      }
    }
  }

  async function save() {
    try {
      const adminPassword = (await modal.prompt({
        title: 'Admin re-authentication',
        message: 'Enter admin password to adjust stock',
        placeholder: 'Password',
        confirmText: 'Adjust',
        type: 'password',
      })) || '';
      if (!adminPassword) return;
      await api(`/stock-control/adjust?admin_password=${encodeURIComponent(adminPassword)}`, {
        method: 'POST',
        body: JSON.stringify(
          serialized
            ? { item_id: item, quantity_delta: String(-picked.length), reason: reason.trim(), serialized_unit_ids: picked }
            : { item_id: item, quantity_delta: String(qty), reason: reason.trim() },
        ),
      });
      setQty('');
      setReason('');
      setPicked([]);
      if (serialized) void pickItem(item);
      toast.success('Stock adjustment saved');
    } catch (e) {
      onError((e as Error).message);
    }
  }

  return (
    <div className="form-grid compact">
      <input
        placeholder="Search item / code"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && void find()}
      />
      <button type="button" onClick={() => void find()}>Find Item</button>
      <select value={item} onChange={(e) => void pickItem(e.target.value)}>
        <option value="">Select item</option>
        {items.map((x: any) => (
          <option key={x.item_id} value={x.item_id}>
            {x.item_code} · {x.description} · Stock {x.stock}
          </option>
        ))}
      </select>
      {serialized ? (
        <div className="wide-field">
          <p className="muted">
            IMEI-tracked phone: tick the phones to write off (stock goes down by the number ticked). To add phones use Purchases with their IMEI.
          </p>
          {units.length === 0 ? (
            <p className="muted">No in-stock units.</p>
          ) : (
            units.map((u: any) => (
              <label className="check" key={u.serialized_unit_id}>
                <input
                  type="checkbox"
                  checked={picked.includes(u.serialized_unit_id)}
                  onChange={(e) =>
                    setPicked((p) =>
                      e.target.checked
                        ? [...p, u.serialized_unit_id]
                        : p.filter((x) => x !== u.serialized_unit_id),
                    )
                  }
                />{' '}
                {u.serial_number}
              </label>
            ))
          )}
        </div>
      ) : (
        <input {...signedIntInputProps(qty, setQty)} placeholder="+/- Quantity" />
      )}
      <input placeholder="Required reason" value={reason} onChange={(e) => setReason(e.target.value)} />
      <button type="button" disabled={serialized && picked.length === 0} onClick={() => void save()}>
        Adjust Stock
      </button>
    </div>
  );
}

export function DamageRestockPanel({ onError }: { onError: (message: string) => void }) {
  const [rows, setRows] = useState<any[]>([]);
  const [search, setSearch] = useState('');
  const [items, setItems] = useState<any[]>([]);
  const [item, setItem] = useState('');
  const [qty, setQty] = useState('1');
  const [kind, setKind] = useState('DAMAGE');
  const [reason, setReason] = useState('');
  const [units, setUnits] = useState<any[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const chosen = items.find((x: any) => x.item_id === item);
  const serialized = !!chosen?.is_serialized;
  const modal = useModal();

  async function load() {
    try {
      setRows(await api<any[]>('/stock-control/damage-loss?limit=50'));
    } catch (e) {
      onError((e as Error).message);
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function find(termOverride?: string) {
    const q = (termOverride !== undefined ? termOverride : search).trim();
    try {
      setItems(await api<any[]>(`/inventory/items/search?q=${encodeURIComponent(q)}`));
    } catch (e) {
      onError((e as Error).message);
    }
  }

  useEffect(() => {
    const term = search.trim();
    if (!term) return;
    const id = window.setTimeout(() => { void find(term); }, 300);
    return () => window.clearTimeout(id);
  }, [search]);

  async function pickItem(id: string) {
    setItem(id);
    setPicked([]);
    setUnits([]);
    const it = items.find((x: any) => x.item_id === id);
    if (it?.is_serialized) {
      try {
        setUnits(await api<any[]>(`/inventory/serialized/search?q=&item_id=${id}&status=IN_STOCK`));
      } catch (e) {
        onError((e as Error).message);
      }
    }
  }

  async function record() {
    if (busy) return;
    if (!item || !reason.trim()) {
      onError('Select an item and enter a reason.');
      return;
    }
    const adminPassword = (await modal.prompt({
      title: 'Admin re-authentication',
      message: 'Enter admin password to record damage/loss',
      placeholder: 'Password',
      confirmText: 'Record',
      type: 'password',
    })) || '';
    if (!adminPassword) return;
    try {
      setBusy(true);
      await api(`/stock-control/damage-loss?admin_password=${encodeURIComponent(adminPassword)}`, {
        method: 'POST',
        body: JSON.stringify({
          item_id: item,
          quantity: String(serialized ? picked.length : qty),
          reason: reason.trim(),
          loss_type: kind,
          serialized_unit_ids: serialized ? picked : undefined,
          idempotency_key: crypto.randomUUID(),
        }),
      });
      setReason('');
      setPicked([]);
      await load();
      if (serialized) void pickItem(item);
      toast.success('Recorded');
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function restock(r: any) {
    const restockReason = (await modal.prompt({
      title: 'Restock item',
      message: 'Reason: why is this item resellable? (required)',
      placeholder: 'Reason',
      confirmText: 'Continue',
    }))?.trim();
    if (!restockReason) return;
    const adminPassword = (await modal.prompt({
      title: 'Admin re-authentication',
      message: 'Enter admin password to restock this item',
      placeholder: 'Password',
      confirmText: 'Restock',
      type: 'password',
    })) || '';
    if (!adminPassword) return;
    try {
      await api(
        `/stock-control/damage-loss/${r.damage_loss_id}/restock?reason=${encodeURIComponent(restockReason)}&admin_password=${encodeURIComponent(adminPassword)}`,
        { method: 'POST' },
      );
      await load();
      toast.success('Item restocked (audited)');
    } catch (e) {
      onError((e as Error).message);
    }
  }

  async function finalize(r: any) {
    const adminPassword = (await modal.prompt({
      title: 'Admin re-authentication',
      message: 'Enter admin password to finalize this damage/loss record',
      placeholder: 'Password',
      confirmText: 'Finalize',
      type: 'password',
    })) || '';
    if (!adminPassword) return;
    try {
      await api(
        `/stock-control/damage-loss/${r.damage_loss_id}/finalize?admin_password=${encodeURIComponent(adminPassword)}`,
        { method: 'POST' },
      );
      await load();
    } catch (e) {
      onError((e as Error).message);
    }
  }

  return (
    <div>
      <p className="muted">
        Record damage, loss or internal use. Cashier-marked damage (returns/exchanges) waits here for Admin to finalize. Resellable items can be restocked: the damage stays in history and the loss is given back in profit.
      </p>
      <div className="form-grid compact">
        <input
          placeholder="Item code / description"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <button type="button" onClick={() => void find()}>Find Item</button>
        <select value={item} onChange={(e) => void pickItem(e.target.value)}>
          <option value="">Select item</option>
          {items.map((x: any) => (
            <option key={x.item_id} value={x.item_id}>
              {x.item_code} · {x.description}
            </option>
          ))}
        </select>
        <select value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="DAMAGE">Damage</option>
          <option value="LOSS">Loss</option>
          <option value="INTERNAL_USE">Internal use</option>
        </select>
        {serialized ? (
          <div className="wide-field">
            {units.length === 0 ? (
              <p className="muted">No in-stock units.</p>
            ) : (
              units.map((u: any) => (
                <label className="check" key={u.serialized_unit_id}>
                  <input
                    type="checkbox"
                    checked={picked.includes(u.serialized_unit_id)}
                    onChange={(e) =>
                      setPicked((p) =>
                        e.target.checked
                          ? [...p, u.serialized_unit_id]
                          : p.filter((x) => x !== u.serialized_unit_id),
                      )
                    }
                  />{' '}
                  {u.serial_number}
                </label>
              ))
            )}
          </div>
        ) : (
          <input {...intInputProps(qty, setQty, 1)} placeholder="Quantity" />
        )}
        <input
          placeholder="Required reason"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
        <button
          type="button"
          disabled={busy || !item || !reason.trim() || (serialized && picked.length === 0)}
          onClick={() => void record()}
        >
          Record
        </button>
      </div>
      {rows.length === 0 ? (
        <p className="muted">No damage/loss records.</p>
      ) : (
        rows.map((r) => (
          <div className="stock-row" key={r.damage_loss_id}>
            <span>
              <b>{r.item_code}</b> · {r.description} · qty {String(r.quantity)} ·{' '}
              {String(r.loss_type || 'DAMAGE').replace('_', ' ')} · {r.reason} ·{' '}
              <small>
                {r.source_type || 'MANUAL'} · {r.review_status}
              </small>
            </span>
            {r.review_status === 'PENDING' && (
              <button type="button" onClick={() => void finalize(r)}>Finalize</button>
            )}
            {(r.review_status === 'APPROVED' || r.review_status === 'PENDING') && (
              <button type="button" onClick={() => void restock(r)}>Restock</button>
            )}
          </div>
        ))
      )}
    </div>
  );
}
