import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import { Modal } from '../../ui/Modal';
import { formatQty, money } from '../../services/money';
import { moneyInputProps, intInputProps } from '../../utils/numberInput';
import { useModal } from '../../ui/modals';
import { toast } from '../../ui/toast';
import { UnitPickerModal, type AvailableUnit } from '../../components/UnitPickerModal';

export type RepairWarrantyClaimRow = {
  claim_id: string;
  claim_no: string;
  version: number;
  repair_warranty_id: string;
  repair_id: string;
  repair_no: string;
  customer_name?: string | null;
  contact_no?: string | null;
  device_brand?: string | null;
  model?: string | null;
  warranty_period?: string | null;
  repair_part_id?: string | null;
  defective_item_id?: string | null;
  defective_item_code?: string | null;
  defective_item_description?: string | null;
  reported_issue: string;
  status: string;
  resolution_type?: string | null;
  resolution_notes?: string | null;
  rejection_reason?: string | null;
  replacement_item_id?: string | null;
  replacement_item_code?: string | null;
  replacement_item_description?: string | null;
  replacement_quantity?: string | number | null;
  replacement_charge?: string | number | null;
  damage_loss_record_id?: string | null;
  supplier_name?: string | null;
  supplier_ref?: string | null;
  sent_to_supplier_at?: string | null;
  supplier_returned_at?: string | null;
  supplier_return_quantity?: string | number | null;
  created_at?: string | null;
  resolved_at?: string | null;
};

export function CreateRepairWarrantyClaimModal({
  repairWarrantyId,
  repairId,
  repairNo,
  onClose,
  onCreated,
  onError,
}: {
  repairWarrantyId: string;
  repairId: string;
  repairNo: string;
  onClose: () => void;
  onCreated: () => void;
  onError: (msg: string) => void;
}) {
  const [parts, setParts] = useState<any[]>([]);
  const [partId, setPartId] = useState('');
  const [issue, setIssue] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<any>(`/repairs/${encodeURIComponent(repairId)}`)
      .then((d) => setParts(Array.isArray(d?.parts) ? d.parts : []))
      .catch(() => setParts([]));
  }, [repairId]);

  async function submit() {
    if (!issue.trim() || issue.trim().length < 2) {
      onError('Describe the reported issue.');
      return;
    }
    setBusy(true);
    try {
      await api(`/repairs/warranties/${encodeURIComponent(repairWarrantyId)}/claims`, {
        method: 'POST',
        body: JSON.stringify({
          reported_issue: issue.trim(),
          repair_part_id: partId || null,
        }),
      });
      toast.success('Repair warranty claim created');
      onCreated();
      onClose();
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal role="dialog" ariaModal ariaLabel="Create repair warranty claim" onBackdropClick={() => !busy && onClose()}>
      <div className="modal-card warranty-modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <span className="eyebrow">REPAIR WARRANTY CLAIM</span>
            <h3>{repairNo}</h3>
          </div>
          <button type="button" className="modal-close" aria-label="Close" onClick={() => !busy && onClose()}>×</button>
        </div>
        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          <div className="field">
            <label htmlFor="rwc-part">Defective Part (optional)</label>
            <select id="rwc-part" value={partId} onChange={(e) => setPartId(e.target.value)}>
              <option value="">None / General repair issue</option>
              {parts.map((p) => (
                <option key={p.id} value={p.id}>{p.item_code || 'Part'} · {p.description || p.item_id}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="rwc-issue">Reported Issue *</label>
            <textarea
              id="rwc-issue"
              rows={3}
              value={issue}
              onChange={(e) => setIssue(e.target.value)}
              placeholder="Describe the issue reported by the customer…"
            />
          </div>
        </div>
        <div className="modal-actions">
          <button type="button" className="btn-ghost btn-md" disabled={busy} onClick={onClose}>Cancel</button>
          <button type="button" className="btn-primary btn-md" disabled={busy || !issue.trim()} onClick={() => void submit()}>
            {busy ? 'Creating…' : 'Create Claim'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

export function ResolveRepairWarrantyClaimModal({
  claim,
  isAdmin,
  onClose,
  onResolved,
  onError,
}: {
  claim: RepairWarrantyClaimRow;
  isAdmin: boolean;
  onClose: () => void;
  onResolved: () => void;
  onError: (msg: string) => void;
}) {
  const modal = useModal();
  const [resolution, setResolution] = useState<'REPLACE_FROM_STOCK' | 'DAMAGED_SHOP_LOSS' | 'RETURN_TO_SUPPLIER'>('REPLACE_FROM_STOCK');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);

  // REPLACE_FROM_STOCK state (uses live search hiding FIFO cost)
  const [search, setSearch] = useState('');
  const [results, setResults] = useState<any[]>([]);
  const [searching, setSearching] = useState(false);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [pickedItem, setPickedItem] = useState<any>(null);
  const [qty, setQty] = useState('1');
  const [charge, setCharge] = useState('0');
  const [payMethod, setPayMethod] = useState<'CASH' | 'CARD' | 'ONLINE'>('CASH');
  const [unit, setUnit] = useState<AvailableUnit | null>(null);
  const [unitPickerOpen, setUnitPickerOpen] = useState(false);

  // RETURN_TO_SUPPLIER state
  const [supplierName, setSupplierName] = useState('');
  const [supplierRef, setSupplierRef] = useState('');

  useEffect(() => {
    const term = search.trim();
    if (!term || resolution !== 'REPLACE_FROM_STOCK') {
      setResults([]);
      return;
    }
    const id = window.setTimeout(async () => {
      setSearching(true);
      try {
        const rows = await api<any[]>(`/inventory/items/search?q=${encodeURIComponent(term)}`);
        setResults(Array.isArray(rows) ? rows : []);
        setDropdownOpen(true);
      } catch {
        setResults([]);
      } finally {
        setSearching(false);
      }
    }, 300);
    return () => window.clearTimeout(id);
  }, [search, resolution]);

  const pickedSerialized = pickedItem && (pickedItem.tracking_method === 'IMEI' || pickedItem.tracking_method === 'INDIVIDUAL_UNIT');

  async function submit() {
    if (resolution === 'REPLACE_FROM_STOCK') {
      if (!pickedItem) {
        onError('Pick a replacement item from stock.');
        return;
      }
      if (pickedSerialized && !unit) {
        setUnitPickerOpen(true);
        return;
      }
    }
    if (resolution === 'DAMAGED_SHOP_LOSS' && !claim.defective_item_id) {
      onError('This claim has no linked defective item to write off as shop loss.');
      return;
    }

    const pw = await modal.prompt({
      title: 'Admin re-authentication',
      message: 'Enter admin password to resolve this repair warranty claim',
      placeholder: 'Password',
      confirmText: 'Confirm',
      type: 'password',
    });
    if (!pw) return;

    setBusy(true);
    try {
      const payload: Record<string, unknown> = {
        version: claim.version,
        resolution_type: resolution,
        notes: notes.trim() || null,
      };
      if (resolution === 'REPLACE_FROM_STOCK') {
        payload.replacement_item_id = pickedItem.item_id;
        payload.replacement_quantity = pickedSerialized ? '1' : qty;
        payload.replacement_serialized_unit_id = unit?.unit_id || null;
        payload.replacement_charge = charge || '0';
        payload.payment_method = Number(charge || 0) > 0 ? payMethod : null;
      } else if (resolution === 'DAMAGED_SHOP_LOSS') {
        payload.defective_item_id = claim.defective_item_id;
        payload.quantity = qty || '1';
      } else if (resolution === 'RETURN_TO_SUPPLIER') {
        payload.supplier_name = supplierName.trim() || null;
        payload.supplier_ref = supplierRef.trim() || null;
      }
      await api(
        `/repairs/warranties/claims/${encodeURIComponent(claim.claim_id)}/resolve?admin_password=${encodeURIComponent(pw)}`,
        { method: 'POST', body: JSON.stringify(payload) },
      );
      toast.success(resolution === 'RETURN_TO_SUPPLIER' ? 'Marked sent to supplier' : 'Claim resolved');
      onResolved();
      onClose();
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Modal role="dialog" ariaModal ariaLabel={`Resolve ${claim.claim_no}`} onBackdropClick={() => !busy && onClose()}>
        <div className="modal-card warranty-modal-card" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 620 }}>
          <div className="modal-header">
            <div>
              <span className="eyebrow">RESOLVE CLAIM · {claim.claim_no}</span>
              <h3>{claim.repair_no} · {claim.customer_name || 'Walk-in'}</h3>
              <p className="muted" style={{ margin: '2px 0 0', fontSize: 'var(--text-sm)' }}>{claim.reported_issue}</p>
            </div>
            <button type="button" className="modal-close" aria-label="Close" onClick={() => !busy && onClose()}>×</button>
          </div>
          <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }} role="radiogroup" aria-label="Resolution option">
              <label className={`check${resolution === 'REPLACE_FROM_STOCK' ? ' glass-selected' : ''}`} style={{ padding: 'var(--space-2) var(--space-3)', borderRadius: 'var(--radius-sm)' }}>
                <input type="radio" name="rwc-res" checked={resolution === 'REPLACE_FROM_STOCK'} onChange={() => setResolution('REPLACE_FROM_STOCK')} />
                <span><b>Replace from stock</b> — consumes existing inventory (FIFO / serialized)</span>
              </label>
              <label className={`check${resolution === 'DAMAGED_SHOP_LOSS' ? ' glass-selected' : ''}`} style={{ padding: 'var(--space-2) var(--space-3)', borderRadius: 'var(--radius-sm)' }}>
                <input type="radio" name="rwc-res" checked={resolution === 'DAMAGED_SHOP_LOSS'} onChange={() => setResolution('DAMAGED_SHOP_LOSS')} />
                <span><b>Damaged — shop loss</b> — records Damage/Loss without restocking</span>
              </label>
              <label className={`check${resolution === 'RETURN_TO_SUPPLIER' ? ' glass-selected' : ''}`} style={{ padding: 'var(--space-2) var(--space-3)', borderRadius: 'var(--radius-sm)' }}>
                <input type="radio" name="rwc-res" checked={resolution === 'RETURN_TO_SUPPLIER'} onChange={() => setResolution('RETURN_TO_SUPPLIER')} />
                <span><b>Return to supplier</b> — sends defective item out; stock replenished when supplier returns</span>
              </label>
            </div>

            {resolution === 'REPLACE_FROM_STOCK' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                <div style={{ position: 'relative' }}>
                  <label className="rp-field">
                    <span>Search replacement item / part</span>
                    <input
                      value={search}
                      onChange={(e) => { setSearch(e.target.value); setDropdownOpen(true); }}
                      onFocus={() => { if (results.length > 0) setDropdownOpen(true); }}
                      onBlur={() => window.setTimeout(() => setDropdownOpen(false), 180)}
                      placeholder="Type name, code, brand, or model…"
                    />
                  </label>
                  {dropdownOpen && search.trim() && (
                    <div className="rp-phone-suggest-dropdown" role="listbox">
                      {searching && <div className="rp-phone-suggest-empty muted">Searching…</div>}
                      {!searching && results.length === 0 && <div className="rp-phone-suggest-empty muted">No matching items.</div>}
                      {!searching && results.map((it) => (
                        <button
                          key={it.item_id}
                          type="button"
                          className="rp-phone-suggest-option"
                          onMouseDown={(e) => {
                            e.preventDefault();
                            setPickedItem(it);
                            setSearch(it.description || it.item_code);
                            setUnit(null);
                            setDropdownOpen(false);
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', width: '100%' }}>
                            <span><b>{it.description}</b> <small className="muted">{it.item_code}</small></span>
                            <b>{it.sale_price != null ? `Rs. ${money(it.sale_price)}` : 'No price'}</b>
                          </div>
                          <small className="muted">{it.category_name || 'Item'} · Stock: {formatQty(it.stock ?? 0)}</small>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                {pickedItem && (
                  <div className="glass-selected" style={{ padding: 'var(--space-2) var(--space-3)', borderRadius: 'var(--radius-sm)' }}>
                    <b>{pickedItem.description}</b> ({pickedItem.item_code}) · Stock: {formatQty(pickedItem.stock ?? 0)}
                    {pickedSerialized && (
                      <div style={{ marginTop: 6 }}>
                        {unit ? (
                          <span className="unit-code-chip">{unit.serial_number}</span>
                        ) : (
                          <button type="button" className="btn-secondary btn-sm" onClick={() => setUnitPickerOpen(true)}>Select Unit / IMEI</button>
                        )}
                      </div>
                    )}
                  </div>
                )}
                <div className="form-grid compact">
                  <label>
                    Qty
                    <input {...intInputProps(qty, setQty, 1)} disabled={Boolean(pickedSerialized)} />
                  </label>
                  <label>
                    Customer Charge (Rs., default 0)
                    <input {...moneyInputProps(charge, setCharge)} placeholder="0.00" />
                  </label>
                  {Number(charge || 0) > 0 && (
                    <label>
                      Payment Method
                      <select value={payMethod} onChange={(e) => setPayMethod(e.target.value as 'CASH' | 'CARD' | 'ONLINE')}>
                        <option value="CASH">CASH</option>
                        <option value="CARD">CARD</option>
                        <option value="ONLINE">ONLINE</option>
                      </select>
                    </label>
                  )}
                </div>
              </div>
            )}

            {resolution === 'DAMAGED_SHOP_LOSS' && (
              <div className="muted" style={{ fontSize: 'var(--text-sm)' }}>
                Defective item: <b>{claim.defective_item_description || claim.defective_item_code || 'None linked'}</b>. Will be recorded in Damage/Loss records and posted to Loss ledger (no restock).
              </div>
            )}

            {resolution === 'RETURN_TO_SUPPLIER' && (
              <div className="form-grid compact">
                <label>
                  Supplier Name (optional)
                  <input value={supplierName} onChange={(e) => setSupplierName(e.target.value)} placeholder="Supplier name" />
                </label>
                <label>
                  Supplier Ref / Slip No (optional)
                  <input value={supplierRef} onChange={(e) => setSupplierRef(e.target.value)} placeholder="Ref no." />
                </label>
              </div>
            )}

            <label className="rp-field">
              <span>Notes (optional)</span>
              <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Resolution notes…" />
            </label>
          </div>
          <div className="modal-actions">
            <button type="button" className="btn-ghost btn-md" disabled={busy} onClick={onClose}>Cancel</button>
            <button type="button" className="btn-primary btn-md" disabled={busy} onClick={() => void submit()}>
              {busy ? 'Saving…' : 'Confirm Resolution'}
            </button>
          </div>
        </div>
      </Modal>

      {unitPickerOpen && pickedItem && (
        <UnitPickerModal
          itemId={pickedItem.item_id}
          itemLabel={`${pickedItem.item_code} · ${pickedItem.description}`}
          isAdmin={isAdmin}
          onSelect={(u) => {
            setUnit(u);
            setUnitPickerOpen(false);
          }}
          onClose={() => setUnitPickerOpen(false)}
          onError={onError}
        />
      )}
    </>
  );
}

export function SupplierReturnedModal({
  claim,
  onClose,
  onReturned,
  onError,
}: {
  claim: RepairWarrantyClaimRow;
  onClose: () => void;
  onReturned: () => void;
  onError: (msg: string) => void;
}) {
  const modal = useModal();
  const [qty, setQty] = useState('1');
  const [serialNumber, setSerialNumber] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit() {
    const pw = await modal.prompt({
      title: 'Admin re-authentication',
      message: 'Enter admin password to record supplier return into stock',
      placeholder: 'Password',
      confirmText: 'Confirm',
      type: 'password',
    });
    if (!pw) return;
    setBusy(true);
    try {
      await api(
        `/repairs/warranties/claims/${encodeURIComponent(claim.claim_id)}/supplier-returned?admin_password=${encodeURIComponent(pw)}`,
        {
          method: 'POST',
          body: JSON.stringify({
            version: claim.version,
            item_id: claim.defective_item_id || undefined,
            quantity: qty || '1',
            serial_number: serialNumber.trim() || null,
            notes: notes.trim() || null,
          }),
        },
      );
      toast.success('Supplier replacement received — stock replenished and claim resolved');
      onReturned();
      onClose();
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal role="dialog" ariaModal ariaLabel={`Supplier returned ${claim.claim_no}`} onBackdropClick={() => !busy && onClose()}>
      <div className="modal-card warranty-modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <span className="eyebrow">SUPPLIER RETURNED · {claim.claim_no}</span>
            <h3>Replenish Stock &amp; Resolve</h3>
          </div>
          <button type="button" className="modal-close" aria-label="Close" onClick={() => !busy && onClose()}>×</button>
        </div>
        <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
          <div className="muted" style={{ fontSize: 'var(--text-sm)' }}>
            Item: <b>{claim.defective_item_description || claim.defective_item_code || 'Linked item'}</b>
            {claim.supplier_name ? ` · Supplier: ${claim.supplier_name}` : ''}
          </div>
          <div className="form-grid compact">
            <label>
              Returned Quantity
              <input {...intInputProps(qty, setQty, 1)} />
            </label>
            <label>
              New Serial / IMEI (if serialized)
              <input value={serialNumber} onChange={(e) => setSerialNumber(e.target.value)} placeholder="Optional" />
            </label>
          </div>
          <label className="rp-field">
            <span>Notes (optional)</span>
            <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Supplier return notes…" />
          </label>
        </div>
        <div className="modal-actions">
          <button type="button" className="btn-ghost btn-md" disabled={busy} onClick={onClose}>Cancel</button>
          <button type="button" className="btn-primary btn-md" disabled={busy} onClick={() => void submit()}>
            {busy ? 'Saving…' : 'Mark Supplier Returned'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
