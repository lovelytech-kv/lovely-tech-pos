import { useEffect, useMemo, useState } from 'react';
import { api } from '../../api/client';
import { todayLocal } from '../../utils/date';
import { formatQty } from '../../services/money';
import { intInputProps } from '../../utils/numberInput';
import { useModal } from '../../ui/modals';

type Props = { isAdmin: boolean; onError: (message: string) => void };

type WarrantyCard = {
  warranty_id: string;
  warranty_no: string;
  item_id?: string | null;
  item_code?: string | null;
  description?: string | null;
  brand?: string | null;
  model?: string | null;
  serial_number?: string | null;
  customer_name?: string | null;
  contact_no?: string | null;
  warranty_type: string;
  duration_value?: number | null;
  custom_rule?: string | null;
  start_date: string;
  expiry_date?: string | null;
  status: string;
  source?: string | null;
  claim_id?: string | null;
  claim_no?: string | null;
};

type Claim = {
  claim_id: string;
  claim_no: string;
  version: number;
  item_id: string;
  quantity: string | number;
  admin_decision: string;
  replacement_outcome?: string | null;
  notes?: string | null;
};

type WarrantyLookup = {
  warranty_id: string;
  warranty_no: string;
  start_date: string;
  expiry_date?: string | null;
  warranty_type: string;
  duration_value?: number | null;
  custom_rule?: string | null;
  status: string;
  serial_number?: string;
  item_code?: string;
  description?: string;
};

const STATUS_TONE: Record<string, string> = {
  ACTIVE: 'status-success',
  EXPIRED: 'status-danger',
  CLAIMED: 'status-warning',
  CHECKING_ONLY: 'status-info',
  NOT_STARTED: 'status-info',
};

const STATUS_OPTIONS = ['ALL', 'ACTIVE', 'EXPIRED', 'CLAIMED', 'CHECKING_ONLY', 'NOT_STARTED'];

function statusLabel(status: string) {
  if (status === 'CHECKING_ONLY') return 'Checking only';
  if (status === 'NOT_STARTED') return 'Not started';
  return status.charAt(0) + status.slice(1).toLowerCase();
}

function formatDate(value?: string | null) {
  if (!value) return '—';
  const date = new Date(`${value}T00:00:00`);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString();
}

function warrantyTerm(card: WarrantyCard) {
  if (card.warranty_type === 'CHECKING ONLY' || card.warranty_type === 'NONE') return card.warranty_type;
  if (card.warranty_type === 'CUSTOM') return card.custom_rule || 'Custom';
  return card.duration_value ? `${card.warranty_type} · ${card.duration_value}` : card.warranty_type;
}

export function WarrantyWorkspace({ isAdmin, onError }: Props) {
  // --- Warranty cards -----------------------------------------------------
  const [cards, setCards] = useState<WarrantyCard[]>([]);
  const [cardsLoading, setCardsLoading] = useState(false);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [detail, setDetail] = useState<WarrantyCard | null>(null);
  const [claimTarget, setClaimTarget] = useState<WarrantyCard | null>(null);
  const [claimQuantity, setClaimQuantity] = useState('1');
  const [claimNotes, setClaimNotes] = useState('');
  const [claimBusy, setClaimBusy] = useState(false);

  // --- Claims (retained from the previous workspace) ----------------------
  const [claims, setClaims] = useState<Claim[]>([]);
  const [itemQuery, setItemQuery] = useState('');
  const [items, setItems] = useState<any[]>([]);
  const [itemId, setItemId] = useState('');
  const [manualClaimQuantity, setManualClaimQuantity] = useState('1');
  const [warrantyId, setWarrantyId] = useState('');
  const [claimFormNotes, setClaimFormNotes] = useState('');
  const [serial, setSerial] = useState('');
  const [warrantyNo, setWarrantyNo] = useState('');
  const [lookup, setLookup] = useState<WarrantyLookup | null>(null);
  const [startDate, setStartDate] = useState(today());
  const [warrantyType, setWarrantyType] = useState('DAYS');
  const [duration, setDuration] = useState('30');
  const [customRule, setCustomRule] = useState('');
  const [calculation, setCalculation] = useState<any>(null);
  const [manualReference, setManualReference] = useState('');
  const [manualStart, setManualStart] = useState(today());
  const [manualExpiry, setManualExpiry] = useState('');
  const [manualDescription, setManualDescription] = useState('');
  const [manualCustomer, setManualCustomer] = useState('');
  const [manualNotes, setManualNotes] = useState('');
  const [outcomeQuantity, setOutcomeQuantity] = useState<Record<string, string>>({});
  const modal = useModal();

  async function loadCards() {
    try {
      setCardsLoading(true);
      setCards(await api<WarrantyCard[]>('/warranty/list'));
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setCardsLoading(false);
    }
  }

  async function loadClaims() {
    try {
      setClaims(await api<Claim[]>('/warranty/claims'));
    } catch (error) {
      onError((error as Error).message);
    }
  }

  useEffect(() => {
    void loadCards();
    void loadClaims();
  }, []);

  const visibleCards = useMemo(() => {
    const term = query.trim().toLowerCase();
    return cards.filter((card) => {
      if (statusFilter !== 'ALL' && card.status !== statusFilter) return false;
      if (!term) return true;
      return [
        card.warranty_no,
        card.customer_name,
        card.contact_no,
        card.serial_number,
        card.item_code,
        card.description,
        card.brand,
        card.model,
        card.status,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(term);
    });
  }, [cards, query, statusFilter]);

  const counts = useMemo(() => {
    const tally = { ACTIVE: 0, EXPIRED: 0, CLAIMED: 0, OTHER: 0 };
    for (const card of cards) {
      if (card.status === 'ACTIVE') tally.ACTIVE += 1;
      else if (card.status === 'EXPIRED') tally.EXPIRED += 1;
      else if (card.status === 'CLAIMED') tally.CLAIMED += 1;
      else tally.OTHER += 1;
    }
    return tally;
  }, [cards]);

  async function submitCardClaim() {
    if (!claimTarget?.item_id) {
      onError('This warranty has no linked item, so a claim cannot be created from it.');
      return;
    }
    if (!Number(claimQuantity) || Number(claimQuantity) <= 0) {
      onError('Claim quantity must be greater than zero.');
      return;
    }
    try {
      setClaimBusy(true);
      await api('/warranty/claims', {
        method: 'POST',
        body: JSON.stringify({
          item_id: claimTarget.item_id,
          quantity: claimQuantity,
          product_warranty_id: claimTarget.warranty_id,
          notes: claimNotes.trim() || null,
        }),
      });
      setClaimTarget(null);
      setClaimQuantity('1');
      setClaimNotes('');
      await Promise.all([loadCards(), loadClaims()]);
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setClaimBusy(false);
    }
  }

  async function searchItems() {
    try {
      setItems(await api<any[]>(`/inventory/items/search?q=${encodeURIComponent(itemQuery.trim())}`));
    } catch (error) {
      onError((error as Error).message);
    }
  }

  async function calculate() {
    try {
      const params = new URLSearchParams({ start_date: startDate, warranty_type: warrantyType });
      if (warrantyType === 'DAYS' || warrantyType === 'MONTHS') params.set('duration_value', duration);
      if (warrantyType === 'CUSTOM') params.set('custom_rule', customRule);
      setCalculation(await api(`/warranty/calculator?${params.toString()}`));
    } catch (error) {
      onError((error as Error).message);
    }
  }

  async function lookupSerial() {
    if (!serial.trim()) {
      onError('Enter a serial number or IMEI.');
      return;
    }
    try {
      setLookup(await api<WarrantyLookup>(`/warranty/serial-lookup?serial_number=${encodeURIComponent(serial.trim())}`));
    } catch (error) {
      onError((error as Error).message);
    }
  }

  async function lookupWarranty() {
    if (!warrantyNo.trim()) {
      onError('Enter a warranty number.');
      return;
    }
    try {
      setLookup(await api<WarrantyLookup>(`/warranty/lookup?warranty_no=${encodeURIComponent(warrantyNo.trim())}`));
    } catch (error) {
      onError((error as Error).message);
    }
  }

  async function createClaim() {
    if (!itemId) {
      onError('Select the item for the warranty claim.');
      return;
    }
    if (!Number(manualClaimQuantity) || Number(manualClaimQuantity) <= 0) {
      onError('Claim quantity must be greater than zero.');
      return;
    }
    try {
      await api('/warranty/claims', {
        method: 'POST',
        body: JSON.stringify({
          item_id: itemId,
          quantity: manualClaimQuantity,
          product_warranty_id: warrantyId.trim() || null,
          notes: claimFormNotes.trim() || null,
        }),
      });
      setClaimFormNotes('');
      setWarrantyId('');
      setManualClaimQuantity('1');
      await Promise.all([loadCards(), loadClaims()]);
    } catch (error) {
      onError((error as Error).message);
    }
  }

  async function decision(claim: Claim, path: string, body: Record<string, unknown>) {
    const writeOff = path === 'damage' || (path === 'supplier-outcome' && String(body.outcome || '').includes('DAMAGE'));
    let pw = '';
    if (writeOff) {
      const result = await modal.prompt({
        title: 'Admin re-authentication',
        message: 'Enter admin password to approve damage/loss write-off',
        placeholder: 'Password',
        confirmText: 'Approve',
        type: 'password',
      });
      if (result == null) return;
      pw = result;
      if (!pw.trim()) {
        onError('Admin password is required for damage/loss write-off.');
        return;
      }
    }
    try {
      const target = writeOff ? path + '?admin_password=' + encodeURIComponent(pw) : path;
      await api(`/warranty/claims/${encodeURIComponent(claim.claim_id)}/${target}`, {
        method: 'POST',
        body: JSON.stringify({ version: claim.version, ...body }),
      });
      await Promise.all([loadCards(), loadClaims()]);
    } catch (error) {
      onError((error as Error).message);
    }
  }

  async function manualRegister() {
    if (!manualReference.trim() || !manualDescription.trim()) {
      onError('Manual warranty reference and item description are required.');
      return;
    }
    try {
      await api('/warranty/manual-registration', {
        method: 'POST',
        body: JSON.stringify({
          reference_no: manualReference.trim(),
          customer_name: manualCustomer.trim() || null,
          item_description: manualDescription.trim(),
          notes: manualNotes.trim() || null,
          start_date: manualStart,
          expiry_date: manualExpiry || null,
          warranty_type: manualExpiry ? 'CUSTOM' : 'CHECKING ONLY',
        }),
      });
      setManualReference('');
      setManualCustomer('');
      setManualDescription('');
      setManualNotes('');
      setManualExpiry('');
      setManualStart(today());
      await loadCards();
    } catch (error) {
      onError((error as Error).message);
    }
  }

  return (
    <section className="workspace warranty-workspace">
      <div className="glass panel">
        <div className="section-head">
          <div>
            <span className="eyebrow">WARRANTY</span>
            <h2>Warranty cards</h2>
            <p className="muted">
              Every product warranty with its customer, device, IMEI/serial and live expiry status.
            </p>
          </div>
          <button type="button" className="btn-secondary btn-sm" disabled={cardsLoading} onClick={() => void loadCards()}>
            {cardsLoading ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>

        <div className="warranty-summary">
          <div><span>Total</span><b>{cards.length}</b></div>
          <div><span>Active</span><b>{counts.ACTIVE}</b></div>
          <div><span>Expired</span><b>{counts.EXPIRED}</b></div>
          <div><span>Claimed</span><b>{counts.CLAIMED}</b></div>
          <div><span>Other</span><b>{counts.OTHER}</b></div>
        </div>

        <div className="search-row warranty-filter-row">
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search customer, phone, IMEI/serial, item or status"
            aria-label="Search warranties"
          />
          <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)} aria-label="Filter warranty status">
            {STATUS_OPTIONS.map((status) => (
              <option key={status} value={status}>{status === 'ALL' ? 'All statuses' : statusLabel(status)}</option>
            ))}
          </select>
          {(query || statusFilter !== 'ALL') && (
            <button className="btn-secondary btn-md" onClick={() => { setQuery(''); setStatusFilter('ALL'); }}>Clear</button>
          )}
        </div>

        {cardsLoading && cards.length === 0 && (
          <div className="empty-state warranty-empty"><b>Loading warranty cards…</b><span>Reading current warranties and claims.</span></div>
        )}

        {!cardsLoading && cards.length === 0 && (
          <div className="empty-state warranty-empty">
            <b>No warranties yet</b>
            <span>Warranties appear here automatically after a sale or a manual exception registration.</span>
          </div>
        )}

        {cards.length > 0 && visibleCards.length === 0 && (
          <div className="empty-state warranty-empty">
            <b>No warranty matches this search</b>
            <span>Try a customer name, phone number, IMEI/serial or a different status.</span>
          </div>
        )}

        <div className="warranty-card-grid">
          {visibleCards.map((card) => {
            const status = String(card.status || '').toUpperCase();
            return (
              <article className="warranty-card" key={card.warranty_id}>
                <div className="warranty-card-top">
                  <span className="warranty-no">{card.warranty_no}</span>
                  <span className={`status-badge ${STATUS_TONE[status] ?? 'status-info'}`}>{statusLabel(status)}</span>
                </div>
                <div className="warranty-customer">
                  <b>{card.customer_name || 'Walk-in customer'}</b>
                  <small>{card.contact_no || 'No phone on record'}</small>
                </div>
                <div className="warranty-device">
                  {[card.brand, card.model].filter(Boolean).join(' ') || card.description || 'Device not specified'}
                </div>
                <div className="warranty-meta">
                  <span><small>IMEI / Serial</small><b>{card.serial_number || '—'}</b></span>
                  <span><small>Item</small><b>{card.item_code || '—'}</b></span>
                  <span><small>Warranty</small><b>{warrantyTerm(card)}</b></span>
                  <span><small>Expiry</small><b>{formatDate(card.expiry_date)}</b></span>
                </div>
                <div className="warranty-card-actions">
                  <button
                    type="button"
                    className="btn-secondary btn-sm"
                    disabled={!card.item_id}
                    title={card.item_id ? 'Create a warranty claim for this product' : 'No item is linked to this warranty'}
                    onClick={() => { setClaimTarget(card); setClaimQuantity('1'); setClaimNotes(''); }}
                  >
                    Create Claim
                  </button>
                  <button type="button" className="btn-ghost btn-sm" onClick={() => setDetail(card)}>View Details</button>
                </div>
              </article>
            );
          })}
        </div>
      </div>

      <div className="glass panel">
        <div className="section-head">
          <div>
            <span className="eyebrow">WARRANTY CLAIMS</span>
            <h2>Create and manage claims</h2>
            <p className="muted">Claims hold the reported quantity. Admin decisions are version-protected, so a stale screen cannot approve the same claim twice.</p>
          </div>
          <button type="button" className="btn-secondary btn-sm" onClick={() => void loadClaims()}>Refresh</button>
        </div>

        <details className="warranty-manual-claim">
          <summary>Create a claim without a warranty card</summary>
          <div className="form-grid compact">
            <input value={itemQuery} onChange={(event) => setItemQuery(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') void searchItems(); }} placeholder="Item code / barcode / description" />
            <button onClick={() => void searchItems()}>Find Item</button>
            <select value={itemId} onChange={(event) => setItemId(event.target.value)}>
              <option value="">Select item</option>
              {items.map((item) => <option key={item.item_id} value={item.item_id}>{item.item_code} · {item.description}</option>)}
            </select>
            <input {...intInputProps(manualClaimQuantity, setManualClaimQuantity, 1)} placeholder="Quantity" />
            <input value={warrantyId} onChange={(event) => setWarrantyId(event.target.value)} placeholder="Product warranty ID (optional)" />
            <input value={claimFormNotes} onChange={(event) => setClaimFormNotes(event.target.value)} placeholder="Reported issue / claim notes" />
            <button className="btn-primary btn-md" disabled={!itemId} onClick={() => void createClaim()}>Create Warranty Claim</button>
          </div>
        </details>

        <div className="list-stack">
          {claims.length === 0 && <div className="empty-state"><span>No warranty claims found.</span></div>}
          {claims.map((claim) => (
            <div className="claim-row" key={claim.claim_id}>
              <div>
                <b>{claim.claim_no}</b>
                <small>Qty {formatQty(claim.quantity)} · Version {claim.version}{claim.notes ? ` · ${claim.notes}` : ''}</small>
              </div>
              <span className="status-pill">{claim.admin_decision}</span>
              {claim.replacement_outcome && <span className="status-pill">{claim.replacement_outcome}</span>}
              {isAdmin && claim.admin_decision === 'PENDING_ADMIN' && (
                <div className="button-row">
                  <button className="btn-sm" onClick={() => void decision(claim, 'supplier', { supplier_process: 'SUPPLIER_WARRANTY_CLAIM', notes: 'Approved supplier warranty claim' })}>Supplier Claim</button>
                  <button className="btn-danger btn-sm" onClick={() => void decision(claim, 'damage', { notes: 'Approved as damage/loss' })}>Damage / Loss</button>
                </div>
              )}
              {isAdmin && claim.admin_decision === 'SUPPLIER_WARRANTY_CLAIM' && !claim.replacement_outcome && (
                <div className="button-row">
                  <input
                    {...intInputProps(outcomeQuantity[claim.claim_id] ?? String(claim.quantity), (v) => setOutcomeQuantity((current) => ({ ...current, [claim.claim_id]: v })), 1)}
                    aria-label={`Supplier outcome quantity for ${claim.claim_no}`}
                  />
                  <button className="btn-sm" onClick={() => void decision(claim, 'supplier-outcome', { outcome: 'REPLACEMENT', quantity: outcomeQuantity[claim.claim_id] ?? String(claim.quantity), notes: 'Replacement received from supplier' })}>Replacement Received</button>
                  <button className="btn-danger btn-sm" onClick={() => void decision(claim, 'supplier-outcome', { outcome: 'SHOP_HELD_DAMAGE', quantity: outcomeQuantity[claim.claim_id] ?? String(claim.quantity), notes: 'Supplier rejected; shop-held item damaged/lost' })}>Shop Damage</button>
                  <button className="btn-sm" onClick={() => void decision(claim, 'supplier-outcome', { outcome: 'CUSTOMER_KEEPS_ITEM', quantity: outcomeQuantity[claim.claim_id] ?? String(claim.quantity), notes: 'Customer keeps item' })}>Customer Keeps</button>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      <div className="split">
        <div className="glass panel">
          <div className="section-head">
            <div>
              <span className="eyebrow">WARRANTY LOOKUP</span>
              <h2>Find an exact record</h2>
              <p className="muted">Search a warranty number or serial/IMEI and show the exact stored warranty dates and status.</p>
            </div>
          </div>
          <div className="search-row">
            <input value={serial} onChange={(event) => setSerial(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') void lookupSerial(); }} placeholder="Serial / IMEI" />
            <button className="btn-secondary btn-md warranty-search-btn" onClick={() => void lookupSerial()}>Search Serial</button>
          </div>
          <div className="search-row">
            <input value={warrantyNo} onChange={(event) => setWarrantyNo(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') void lookupWarranty(); }} placeholder="Warranty number" />
            <button className="btn-secondary btn-md warranty-search-btn" onClick={() => void lookupWarranty()}>Search Warranty</button>
          </div>
          {lookup && (
            <div className="day-card">
              <span>Warranty</span><b>{lookup.warranty_no}</b>
              <span>Item</span><b>{lookup.item_code || '—'} {lookup.description ? `· ${lookup.description}` : ''}</b>
              <span>Serial</span><b>{lookup.serial_number || '—'}</b>
              <span>Type</span><b>{lookup.warranty_type}</b>
              <span>Start</span><b>{lookup.start_date}</b>
              <span>Expiry</span><b>{lookup.expiry_date || '—'}</b>
              <span>Status</span><b>{lookup.status}</b>
            </div>
          )}
        </div>

        <div className="glass panel">
          <div className="section-head">
            <div>
              <span className="eyebrow">WARRANTY RULES</span>
              <h2>Expiry calculator</h2>
              <p className="muted">Use the same calendar warranty calculation as the backend before recording an exception.</p>
            </div>
          </div>
          <div className="form-grid compact">
            <input type="date" value={startDate} onChange={(event) => setStartDate(event.target.value)} />
            <select value={warrantyType} onChange={(event) => setWarrantyType(event.target.value)}>
              <option value="NONE">NONE</option>
              <option value="DAYS">DAYS</option>
              <option value="MONTHS">MONTHS</option>
              <option value="CHECKING ONLY">CHECKING ONLY</option>
              <option value="CUSTOM">CUSTOM</option>
            </select>
            {(warrantyType === 'DAYS' || warrantyType === 'MONTHS') && <input {...intInputProps(duration, setDuration, 1)} placeholder="Duration" />}
            {warrantyType === 'CUSTOM' && <input value={customRule} onChange={(event) => setCustomRule(event.target.value)} placeholder="Custom rule, e.g. 45 DAYS" />}
            <button onClick={() => void calculate()}>Calculate</button>
          </div>
          {calculation && <div className="success-banner">{calculation.status} · {calculation.start_date} → {calculation.expiry_date || 'No expiry'}</div>}
        </div>
      </div>

      {isAdmin && (
        <div className="glass panel">
          <div className="section-head">
            <div>
              <span className="eyebrow">ADMIN EXCEPTION</span>
              <h2>Manual warranty registration</h2>
              <p className="muted">For controlled manual-document exceptions only. Normal product warranties should originate from the sale transaction.</p>
            </div>
          </div>
          <div className="form-grid compact">
            <input value={manualReference} onChange={(event) => setManualReference(event.target.value)} placeholder="Manual reference number" />
            <input value={manualCustomer} onChange={(event) => setManualCustomer(event.target.value)} placeholder="Customer name (optional)" />
            <input value={manualDescription} onChange={(event) => setManualDescription(event.target.value)} placeholder="Item description" />
            <input type="date" value={manualStart} onChange={(event) => setManualStart(event.target.value)} />
            <input type="date" value={manualExpiry} onChange={(event) => setManualExpiry(event.target.value)} />
            <input value={manualNotes} onChange={(event) => setManualNotes(event.target.value)} placeholder="Exception notes" />
            <button onClick={() => void manualRegister()}>Register Manual Warranty</button>
          </div>
        </div>
      )}

      {detail && (
        <div className="modal-overlay" role="dialog" aria-modal="true" aria-label={`Warranty ${detail.warranty_no}`} onClick={() => setDetail(null)}>
          <div className="modal-card warranty-detail-card" onClick={(event) => event.stopPropagation()}>
            <div className="modal-header">
              <div>
                <span className="eyebrow">WARRANTY {detail.warranty_no}</span>
                <h3>{detail.customer_name || 'Walk-in customer'}</h3>
              </div>
              <button type="button" className="modal-close" aria-label="Close warranty details" onClick={() => setDetail(null)}>×</button>
            </div>
            <div className="modal-body">
              <div className="status-strip warranty-detail-status">
                <div><span>Status</span><b>{statusLabel(detail.status)}</b></div>
                <div><span>Start</span><b>{formatDate(detail.start_date)}</b></div>
                <div><span>Expiry</span><b>{formatDate(detail.expiry_date)}</b></div>
              </div>
              <div className="info-grid">
                <div><span>Customer</span><b>{detail.customer_name || 'Walk-in customer'}</b></div>
                <div><span>Phone</span><b>{detail.contact_no || '—'}</b></div>
                <div><span>Device</span><b>{[detail.brand, detail.model].filter(Boolean).join(' ') || detail.description || '—'}</b></div>
                <div><span>IMEI / Serial</span><b>{detail.serial_number || '—'}</b></div>
                <div><span>Item</span><b>{detail.item_code || '—'} {detail.description ? `· ${detail.description}` : ''}</b></div>
                <div><span>Warranty</span><b>{warrantyTerm(detail)}</b></div>
                <div><span>Source</span><b>{detail.source || '—'}</b></div>
                <div><span>Claim</span><b>{detail.claim_no || 'No claim'}</b></div>
              </div>
              <div className="modal-actions">
                {detail.claim_id ? (
                  <span className="status-pill">Claim {detail.claim_no} already exists</span>
                ) : (
                  <button
                    className="btn-primary btn-md"
                    disabled={!detail.item_id}
                    onClick={() => { setClaimTarget(detail); setClaimQuantity('1'); setClaimNotes(''); setDetail(null); }}
                  >
                    Create Claim
                  </button>
                )}
                <button className="btn-secondary btn-md" onClick={() => setDetail(null)}>Close</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {claimTarget && (
        <div className="modal-overlay" role="dialog" aria-modal="true" aria-label={`Create claim for ${claimTarget.warranty_no}`} onClick={() => !claimBusy && setClaimTarget(null)}>
          <div className="modal-card" onClick={(event) => event.stopPropagation()}>
            <div className="modal-header">
              <div>
                <span className="eyebrow">NEW CLAIM</span>
                <h3>{claimTarget.warranty_no}</h3>
              </div>
              <button type="button" className="modal-close" aria-label="Close claim form" onClick={() => !claimBusy && setClaimTarget(null)}>×</button>
            </div>
            <div className="modal-body">
              <p className="muted">
                {claimTarget.customer_name || 'Walk-in customer'} · {[claimTarget.brand, claimTarget.model].filter(Boolean).join(' ') || claimTarget.description || 'Device'} · {claimTarget.serial_number || 'No serial'}
              </p>
              <div className="field">
                <label htmlFor="claim-quantity">Quantity</label>
                <input id="claim-quantity" {...intInputProps(claimQuantity, setClaimQuantity, 1)} />
              </div>
              <div className="field">
                <label htmlFor="claim-notes">Reported issue / notes</label>
                <input id="claim-notes" value={claimNotes} onChange={(event) => setClaimNotes(event.target.value)} placeholder="What is wrong with the item?" />
              </div>
              <div className="modal-actions">
                <button className="btn-ghost btn-md" disabled={claimBusy} onClick={() => setClaimTarget(null)}>Cancel</button>
                <button className="btn-primary btn-md" disabled={claimBusy} onClick={() => void submitCardClaim()}>{claimBusy ? 'Creating…' : 'Create Claim'}</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function today() {
  return todayLocal();
}
