import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api/client';
import { Icon } from '../../components/Icon';
import { todayLocal } from '../../utils/date';
import { formatPhoneDisplay } from '../../utils/phone';
import { formatQty } from '../../services/money';
import { intInputProps } from '../../utils/numberInput';
import { useModal } from '../../ui/modals';
import {
  CreateRepairWarrantyClaimModal,
  ResolveRepairWarrantyClaimModal,
  SupplierReturnedModal,
  type RepairWarrantyClaimRow,
} from './RepairWarrantyClaimModals';

type Props = { isAdmin: boolean; onError: (message: string) => void };

type WarrantyTab = 'cards' | 'repairs' | 'claims' | 'tools';

type RepairWarrantyCard = {
  repair_warranty_id: string;
  repair_id: string;
  repair_no: string;
  repair_invoice_ref?: string | null;
  customer_name?: string | null;
  contact_no?: string | null;
  contact_no_normalized?: string | null;
  device_brand?: string | null;
  model?: string | null;
  device_imei?: string | null;
  warranty_period?: string | null;
  start_date: string;
  expiry_date?: string | null;
  status: string;
  claim_count?: number;
  latest_claim_id?: string | null;
  latest_claim_no?: string | null;
  latest_claim_status?: string | null;
};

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
  product_warranty_id?: string | null;
  quantity: string | number;
  admin_decision: string;
  replacement_outcome?: string | null;
  notes?: string | null;
  created_at?: string | null;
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
  NONE: 'status-neutral',
};

const DECISION_TONE: Record<string, string> = {
  PENDING_ADMIN: 'status-warning',
  SUPPLIER_WARRANTY_CLAIM: 'status-info',
  WARRANTY_REPLACEMENT: 'status-success',
  REPLACEMENT: 'status-success',
  DAMAGE_LOSS: 'status-danger',
  SHOP_HELD_DAMAGE: 'status-danger',
  CUSTOMER_KEEPS_ITEM: 'status-info',
};

const STATUS_OPTIONS = ['ALL', 'ACTIVE', 'EXPIRED', 'CLAIMED', 'CHECKING_ONLY', 'NOT_STARTED'];

function statusLabel(status: string, warrantyType?: string | null) {
  const wt = String(warrantyType || '').trim().toUpperCase();
  if ((wt === 'CHECKING ONLY' || wt === 'CHECKING') && status === 'ACTIVE') return 'Checking only';
  if (status === 'CHECKING_ONLY') return 'Checking only';
  if (status === 'NOT_STARTED') return 'Not started';
  return status.charAt(0) + status.slice(1).toLowerCase();
}

function decisionLabel(value: string) {
  return value
    .replace(/_/g, ' ')
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function formatDate(value?: string | null) {
  if (!value) return '—';
  const date = new Date(`${value}T00:00:00`);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString();
}

function warrantyTerm(card: WarrantyCard) {
  if (card.warranty_type === 'NONE') return 'No warranty';
  if (card.warranty_type === 'CHECKING ONLY') return 'Checking only';
  if (card.warranty_type === 'CUSTOM') return card.custom_rule || 'Custom';
  return card.duration_value ? `${card.warranty_type} · ${card.duration_value}` : card.warranty_type;
}

export function WarrantyWorkspace({ isAdmin, onError }: Props) {
  const [activeTab, setActiveTab] = useState<WarrantyTab>('cards');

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
  const [repairClaims, setRepairClaims] = useState<RepairWarrantyClaimRow[]>([]);
  const [claimsLoading, setClaimsLoading] = useState(false);
  const [claimsFilter, setClaimsFilter] = useState<'ALL' | 'PRODUCT' | 'REPAIR'>('ALL');
  const [claimsQuery, setClaimsQuery] = useState('');
  const [rwClaimTarget, setRwClaimTarget] = useState<RepairWarrantyCard | null>(null);
  const [resolveTarget, setResolveTarget] = useState<RepairWarrantyClaimRow | null>(null);
  const [supplierReturnTarget, setSupplierReturnTarget] = useState<RepairWarrantyClaimRow | null>(null);
  const [manualClaimModalOpen, setManualClaimModalOpen] = useState(false);
  const [itemQuery, setItemQuery] = useState('');
  const [items, setItems] = useState<any[]>([]);
  const [itemId, setItemId] = useState('');
  const [manualClaimQuantity, setManualClaimQuantity] = useState('1');
  const [warrantyId, setWarrantyId] = useState('');
  const [claimFormNotes, setClaimFormNotes] = useState('');
  const [manualClaimBusy, setManualClaimBusy] = useState(false);

  // --- Lookup / calculator / admin manual exception -----------------------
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

  // --- Repair warranties (display/search only) ----------------------------
  const [repairWarranties, setRepairWarranties] = useState<RepairWarrantyCard[]>([]);
  const [rwLoading, setRwLoading] = useState(false);
  const [rwQuery, setRwQuery] = useState('');
  const [rwStatusFilter, setRwStatusFilter] = useState('ALL');
  const rwAbortRef = useRef<AbortController | null>(null);

  async function loadRepairWarranties(searchTerm = rwQuery, filterStatus = rwStatusFilter) {
    rwAbortRef.current?.abort();
    const controller = new AbortController();
    rwAbortRef.current = controller;
    try {
      setRwLoading(true);
      const params = new URLSearchParams();
      if (searchTerm.trim()) params.set('q', searchTerm.trim());
      if (filterStatus && filterStatus !== 'ALL') params.set('status', filterStatus);
      const qs = params.toString();
      const data = await api<RepairWarrantyCard[]>(
        qs ? `/repairs/warranties?${qs}` : '/repairs/warranties',
        { signal: controller.signal },
      );
      if (!controller.signal.aborted) {
        setRepairWarranties(Array.isArray(data) ? data : []);
      }
    } catch (error) {
      if (!controller.signal.aborted) onError((error as Error).message);
    } finally {
      if (!controller.signal.aborted) setRwLoading(false);
    }
  }

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadRepairWarranties(rwQuery, rwStatusFilter);
    }, 300);
    return () => {
      window.clearTimeout(timer);
      rwAbortRef.current?.abort();
    };
  }, [rwQuery, rwStatusFilter]);

  const rwCounts = useMemo(() => {
    let active = 0;
    let expired = 0;
    for (const rw of repairWarranties) {
      if (rw.status === 'ACTIVE') active += 1;
      else if (rw.status === 'EXPIRED') expired += 1;
    }
    return { total: repairWarranties.length, active, expired };
  }, [repairWarranties]);

  async function loadCards(_filterStatus?: string) {
    try {
      setCardsLoading(true);
      const data = await api<WarrantyCard[]>('/warranty/list');
      setCards(
        (Array.isArray(data) ? data : []).filter(
          (card) => card.status !== 'NONE' && String(card.warranty_type || '').trim().toUpperCase() !== 'NONE',
        ),
      );
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setCardsLoading(false);
    }
  }

  async function loadClaims(qOverride = claimsQuery) {
    try {
      setClaimsLoading(true);
      const rwClaimsUrl = qOverride.trim()
        ? `/repairs/warranties/claims?q=${encodeURIComponent(qOverride.trim())}`
        : '/repairs/warranties/claims';
      const [prod, rep] = await Promise.all([
        api<Claim[]>('/warranty/claims'),
        api<RepairWarrantyClaimRow[]>(rwClaimsUrl).catch(() => []),
      ]);
      setClaims(Array.isArray(prod) ? prod : []);
      setRepairClaims(Array.isArray(rep) ? rep : []);
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setClaimsLoading(false);
    }
  }

  useEffect(() => {
    void loadCards(statusFilter);
  }, [statusFilter]);

  useEffect(() => {
    const id = window.setTimeout(() => { void loadClaims(claimsQuery); }, claimsQuery.trim() ? 300 : 0);
    return () => window.clearTimeout(id);
  }, [claimsQuery]);

  // Fix 5: live 300ms debounced item search inside manual claim modal
  useEffect(() => {
    if (!manualClaimModalOpen) return;
    const term = itemQuery.trim();
    if (!term) return;
    const id = window.setTimeout(() => { void searchItems(); }, 300);
    return () => window.clearTimeout(id);
  }, [itemQuery, manualClaimModalOpen]);

  // Close open modals/drawer on Escape.
  useEffect(() => {
    if (!detail && !claimTarget && !manualClaimModalOpen) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      if (claimTarget && !claimBusy) setClaimTarget(null);
      else if (manualClaimModalOpen && !manualClaimBusy) setManualClaimModalOpen(false);
      else if (detail) setDetail(null);
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [detail, claimTarget, claimBusy, manualClaimModalOpen, manualClaimBusy]);

  const visibleCards = useMemo(() => {
    const term = query.trim().toLowerCase();
    return cards.filter((card) => {
      if (card.status === 'NONE' || String(card.warranty_type || '').toUpperCase() === 'NONE') return false;
      if (statusFilter === 'CHECKING_ONLY') {
        const wt = String(card.warranty_type || '').toUpperCase();
        if (!(wt === 'CHECKING ONLY' || wt === 'CHECKING') || card.status !== 'ACTIVE') return false;
      } else if (statusFilter !== 'ALL' && card.status !== statusFilter) {
        return false;
      }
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
      if (card.status === 'NONE') continue;
      if (card.status === 'ACTIVE') tally.ACTIVE += 1;
      else if (card.status === 'EXPIRED') tally.EXPIRED += 1;
      else if (card.status === 'CLAIMED') tally.CLAIMED += 1;
      else tally.OTHER += 1;
    }
    return tally;
  }, [cards]);

  const detailClaims = useMemo(() => {
    if (!detail) return [];
    return claims.filter(
      (c) =>
        (detail.claim_id && c.claim_id === detail.claim_id)
        || (detail.claim_no && c.claim_no === detail.claim_no)
        || (c.product_warranty_id && c.product_warranty_id === detail.warranty_id),
    );
  }, [detail, claims]);

  const pendingClaimsCount = useMemo(
    () =>
      claims.filter((c) => c.admin_decision === 'PENDING_ADMIN').length +
      repairClaims.filter((c) => c.status === 'PENDING').length,
    [claims, repairClaims],
  );

  const visibleProductClaims = useMemo(() => {
    if (claimsFilter === 'REPAIR') return [];
    const term = claimsQuery.trim().toLowerCase();
    if (!term) return claims;
    return claims.filter((c) =>
      [c.claim_no, c.admin_decision, c.replacement_outcome, c.notes]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(term),
    );
  }, [claims, claimsFilter, claimsQuery]);

  const visibleRepairClaims = useMemo(
    () => (claimsFilter === 'PRODUCT' ? [] : repairClaims),
    [repairClaims, claimsFilter],
  );

  async function rejectRepairClaim(claim: RepairWarrantyClaimRow) {
    const reason = await modal.prompt({
      title: `Reject Claim ${claim.claim_no}`,
      message: 'Enter rejection reason',
      placeholder: 'Reason',
      confirmText: 'Continue',
    });
    if (!reason?.trim()) return;
    const pw = await modal.prompt({
      title: 'Admin re-authentication',
      message: 'Enter admin password to reject this claim',
      placeholder: 'Password',
      confirmText: 'Reject',
      type: 'password',
    });
    if (!pw) return;
    try {
      await api(
        `/repairs/warranties/claims/${encodeURIComponent(claim.claim_id)}/reject?admin_password=${encodeURIComponent(pw)}`,
        { method: 'POST', body: JSON.stringify({ version: claim.version, reason: reason.trim() }) },
      );
      await Promise.all([loadClaims(), loadRepairWarranties()]);
    } catch (error) {
      onError((error as Error).message);
    }
  }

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
      setManualClaimBusy(true);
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
      setItemId('');
      setItemQuery('');
      setItems([]);
      setManualClaimModalOpen(false);
      await Promise.all([loadCards(), loadClaims()]);
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setManualClaimBusy(false);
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

  function renderClaimActions(claim: Claim) {
    if (!isAdmin) return null;
    if (claim.admin_decision === 'PENDING_ADMIN') {
      return (
        <div className="button-row warranty-claim-actions">
          <button
            type="button"
            className="btn-secondary btn-sm"
            onClick={() => void decision(claim, 'supplier', { supplier_process: 'SUPPLIER_WARRANTY_CLAIM', notes: 'Approved supplier warranty claim' })}
          >
            Supplier Claim
          </button>
          <button
            type="button"
            className="btn-danger btn-sm"
            onClick={() => void decision(claim, 'damage', { notes: 'Approved as damage/loss' })}
          >
            Damage / Loss
          </button>
        </div>
      );
    }
    if (claim.admin_decision === 'SUPPLIER_WARRANTY_CLAIM' && !claim.replacement_outcome) {
      const qtyVal = outcomeQuantity[claim.claim_id] ?? String(claim.quantity);
      return (
        <div className="button-row warranty-claim-actions">
          <input
            className="warranty-outcome-qty"
            {...intInputProps(qtyVal, (v) => setOutcomeQuantity((current) => ({ ...current, [claim.claim_id]: v })), 1)}
            aria-label={`Supplier outcome quantity for ${claim.claim_no}`}
          />
          <button
            type="button"
            className="btn-success btn-sm"
            onClick={() => void decision(claim, 'supplier-outcome', { outcome: 'REPLACEMENT', quantity: qtyVal, notes: 'Replacement received from supplier' })}
          >
            Replacement Received
          </button>
          <button
            type="button"
            className="btn-danger btn-sm"
            onClick={() => void decision(claim, 'supplier-outcome', { outcome: 'SHOP_HELD_DAMAGE', quantity: qtyVal, notes: 'Supplier rejected; shop-held item damaged/lost' })}
          >
            Shop Damage
          </button>
          <button
            type="button"
            className="btn-secondary btn-sm"
            onClick={() => void decision(claim, 'supplier-outcome', { outcome: 'CUSTOMER_KEEPS_ITEM', quantity: qtyVal, notes: 'Customer keeps item' })}
          >
            Customer Keeps
          </button>
        </div>
      );
    }
    return null;
  }

  return (
    <section className="warranty-workspace warranty-workspace--full">
      <div className="glass panel warranty-header-panel">
        <div className="warranty-header-top">
          <div>
            <span className="eyebrow">WARRANTY</span>
            <h2>Warranty &amp; claims</h2>
            <p className="muted">
              Track product warranties, customer devices, IMEI/serial numbers, and version-protected claims.
            </p>
          </div>
          <div className="warranty-header-actions">
            <button
              type="button"
              className="btn-secondary btn-md"
              onClick={() => setManualClaimModalOpen(true)}
            >
              <Icon name="plus" size={15} /> Create claim without card
            </button>
            <button
              type="button"
              className="btn-secondary btn-sm"
              disabled={cardsLoading || claimsLoading || rwLoading}
              onClick={() => { void loadCards(); void loadClaims(); void loadRepairWarranties(); }}
            >
              <Icon name="refresh" size={15} /> {cardsLoading || claimsLoading || rwLoading ? 'Refreshing…' : 'Refresh'}
            </button>
          </div>
        </div>

        <div className="warranty-tabs" role="tablist" aria-label="Warranty views">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'cards'}
            className={`warranty-tab-btn${activeTab === 'cards' ? ' is-active' : ''}`}
            onClick={() => setActiveTab('cards')}
          >
            <Icon name="shield-check" size={15} />
            <span>Warranty Cards</span>
            <span className="warranty-tab-count">{cards.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'repairs'}
            className={`warranty-tab-btn${activeTab === 'repairs' ? ' is-active' : ''}`}
            onClick={() => setActiveTab('repairs')}
          >
            <Icon name="wrench" size={15} />
            <span>Repair Warranties</span>
            <span className="warranty-tab-count">{repairWarranties.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'claims'}
            className={`warranty-tab-btn${activeTab === 'claims' ? ' is-active' : ''}`}
            onClick={() => setActiveTab('claims')}
          >
            <Icon name="file-text" size={15} />
            <span>Claims History</span>
            <span className={`warranty-tab-count${pendingClaimsCount > 0 ? ' is-warning' : ''}`}>{claims.length + repairClaims.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'tools'}
            className={`warranty-tab-btn${activeTab === 'tools' ? ' is-active' : ''}`}
            onClick={() => setActiveTab('tools')}
          >
            <Icon name="search" size={15} />
            <span>Lookup &amp; Tools</span>
          </button>
        </div>
      </div>

      {activeTab === 'cards' && (
        <div className="glass panel warranty-section-panel">
          <div className="warranty-summary">
            <div className="warranty-kpi warranty-kpi--neutral"><span>Total</span><b>{cards.length}</b></div>
            <div className="warranty-kpi warranty-kpi--success"><span>Active</span><b>{counts.ACTIVE}</b></div>
            <div className="warranty-kpi warranty-kpi--danger"><span>Expired</span><b>{counts.EXPIRED}</b></div>
            <div className="warranty-kpi warranty-kpi--warning"><span>Claimed</span><b>{counts.CLAIMED}</b></div>
            <div className="warranty-kpi warranty-kpi--info"><span>Other</span><b>{counts.OTHER}</b></div>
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
              <button type="button" className="btn-secondary btn-md" onClick={() => { setQuery(''); setStatusFilter('ALL'); }}>Clear</button>
            )}
          </div>

          {cardsLoading && cards.length === 0 && (
            <div className="empty-state warranty-empty"><b>Loading warranty cards…</b><span>Reading current warranties and claims.</span></div>
          )}

          {!cardsLoading && cards.length === 0 && (
            <div className="empty-state warranty-empty">
              <span className="warranty-empty-icon" aria-hidden="true"><Icon name="shield-check" size={32} /></span>
              <b>No warranties yet</b>
              <span>Warranties appear here automatically after a sale or a manual exception registration.</span>
            </div>
          )}

          {cards.length > 0 && visibleCards.length === 0 && (
            <div className="empty-state warranty-empty">
              <span className="warranty-empty-icon" aria-hidden="true"><Icon name="empty-search" size={32} /></span>
              <b>No warranty matches this search</b>
              <span>Try a customer name, phone number, IMEI/serial or a different status.</span>
            </div>
          )}

          <div className="warranty-card-grid">
            {visibleCards.map((card) => {
              const status = String(card.status || '').toUpperCase();
              const phoneText = formatPhoneDisplay(card.contact_no) || 'No phone on record';
              return (
                <article className="warranty-card" key={card.warranty_id}>
                  <div className="warranty-card-top">
                    <span className="warranty-no">{card.warranty_no}</span>
                    <span className={`status-badge ${STATUS_TONE[status] ?? 'status-info'}`}>{statusLabel(status, card.warranty_type)}</span>
                  </div>
                  <div className="warranty-customer">
                    <b>{card.customer_name || 'Walk-in customer'}</b>
                    <small className={card.contact_no ? '' : 'is-empty'}>{phoneText}</small>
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
                      disabled={!card.item_id || card.status === 'NONE'}
                      title={
                        card.status === 'NONE'
                          ? 'No warranty applies to this item'
                          : card.item_id
                            ? 'Create a warranty claim for this product'
                            : 'No item is linked to this warranty'
                      }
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
      )}

      {activeTab === 'repairs' && (
        <div className="glass panel warranty-section-panel">
          <div className="warranty-summary">
            <div className="warranty-kpi warranty-kpi--neutral"><span>Total</span><b>{rwCounts.total}</b></div>
            <div className="warranty-kpi warranty-kpi--success"><span>Active</span><b>{rwCounts.active}</b></div>
            <div className="warranty-kpi warranty-kpi--danger"><span>Expired</span><b>{rwCounts.expired}</b></div>
          </div>

          <div className="search-row warranty-filter-row">
            <input
              value={rwQuery}
              onChange={(event) => setRwQuery(event.target.value)}
              placeholder="Search repair no, invoice ref, customer, phone, device, IMEI or status"
              aria-label="Search repair warranties"
            />
            <select
              value={rwStatusFilter}
              onChange={(event) => setRwStatusFilter(event.target.value)}
              aria-label="Filter repair warranty status"
            >
              <option value="ALL">All statuses</option>
              <option value="ACTIVE">Active</option>
              <option value="EXPIRED">Expired</option>
            </select>
            {(rwQuery || rwStatusFilter !== 'ALL') && (
              <button type="button" className="btn-secondary btn-md" onClick={() => { setRwQuery(''); setRwStatusFilter('ALL'); }}>Clear</button>
            )}
          </div>

          {rwLoading && repairWarranties.length === 0 && (
            <div className="empty-state warranty-empty"><b>Loading repair warranties…</b><span>Fetching warranties from delivered repairs.</span></div>
          )}

          {!rwLoading && repairWarranties.length === 0 && (
            <div className="empty-state warranty-empty">
              <span className="warranty-empty-icon" aria-hidden="true"><Icon name="wrench" size={32} /></span>
              <b>No repair warranties found</b>
              <span>Repair warranties are created when a delivered repair includes a warranty period.</span>
            </div>
          )}

          <div className="warranty-card-grid">
            {repairWarranties.map((rw) => {
              const status = String(rw.status || '').toUpperCase();
              const phoneText = formatPhoneDisplay(rw.contact_no, rw.contact_no_normalized) || 'No phone on record';
              return (
                <article className="warranty-card" key={rw.repair_warranty_id}>
                  <div className="warranty-card-top">
                    <span className="warranty-no">
                      {rw.repair_no}
                      {rw.repair_invoice_ref ? ` · ${rw.repair_invoice_ref}` : ''}
                    </span>
                    <span className={`status-badge ${STATUS_TONE[status] ?? 'status-neutral'}`}>{statusLabel(status, rw.warranty_period)}</span>
                  </div>
                  {rw.latest_claim_no && (
                    <div style={{ marginTop: 4 }}>
                      <span className={`status-badge ${rw.latest_claim_status === 'RESOLVED' ? 'status-success' : rw.latest_claim_status === 'REJECTED' ? 'status-danger' : 'status-warning'}`}>
                        Claim {rw.latest_claim_no} · {rw.latest_claim_status}
                      </span>
                    </div>
                  )}
                  <div className="warranty-customer">
                    <b>{rw.customer_name || 'Walk-in customer'}</b>
                    <small className={rw.contact_no ? '' : 'is-empty'}>{phoneText}</small>
                  </div>
                  <div className="warranty-device">
                    {[rw.device_brand, rw.model].filter(Boolean).join(' ') || 'Device not specified'}
                  </div>
                  <div className="warranty-meta">
                    <span><small>IMEI / Serial</small><b>{rw.device_imei || '—'}</b></span>
                    <span><small>Warranty</small><b>{rw.warranty_period || '—'}</b></span>
                    <span><small>Start</small><b>{formatDate(rw.start_date)}</b></span>
                    <span><small>Expiry</small><b>{formatDate(rw.expiry_date)}</b></span>
                  </div>
                  <div className="warranty-card-actions">
                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      disabled={status !== 'ACTIVE'}
                      title={status === 'ACTIVE' ? 'Create a claim for this repair warranty' : 'Only active warranties can be claimed'}
                      onClick={() => setRwClaimTarget(rw)}
                    >
                      Create Claim
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      )}

      {activeTab === 'claims' && (
        <div className="glass panel warranty-section-panel">
          <div className="section-head">
            <div>
              <span className="eyebrow">CLAIMS HISTORY</span>
              <h3>All warranty claims</h3>
              <p className="muted">
                Claims hold the reported quantity. Admin decisions are version-protected, so a stale screen cannot approve the same claim twice.
              </p>
            </div>
            <button type="button" className="btn-primary btn-md" onClick={() => setManualClaimModalOpen(true)}>
              <Icon name="plus" size={15} /> Create a claim without a warranty card
            </button>
          </div>

          <div className="search-row warranty-filter-row" style={{ marginBottom: 'var(--space-3)' }}>
            <input
              value={claimsQuery}
              onChange={(event) => setClaimsQuery(event.target.value)}
              placeholder="Search claim no, repair no, customer, phone, issue, supplier…"
              aria-label="Search warranty claims"
            />
            <select
              value={claimsFilter}
              onChange={(event) => setClaimsFilter(event.target.value as 'ALL' | 'PRODUCT' | 'REPAIR')}
              aria-label="Filter claim type"
            >
              <option value="ALL">All claims</option>
              <option value="PRODUCT">Product warranty claims</option>
              <option value="REPAIR">Repair warranty claims</option>
            </select>
            {(claimsQuery || claimsFilter !== 'ALL') && (
              <button type="button" className="btn-secondary btn-md" onClick={() => { setClaimsQuery(''); setClaimsFilter('ALL'); }}>Clear</button>
            )}
          </div>

          <div className="warranty-claims-list">
            {claimsLoading && claims.length === 0 && repairClaims.length === 0 && (
              <div className="empty-state warranty-empty"><b>Loading claims…</b><span>Fetching warranty claim history.</span></div>
            )}
            {!claimsLoading && visibleProductClaims.length === 0 && visibleRepairClaims.length === 0 && (
              <div className="empty-state warranty-empty">
                <span className="warranty-empty-icon" aria-hidden="true"><Icon name="file-text" size={32} /></span>
                <b>No warranty claims found</b>
                <span>Create a claim from any product or repair warranty card, or use the button above.</span>
              </div>
            )}
            {visibleRepairClaims.map((rc) => (
              <div className="warranty-claim-card" key={`rwc-${rc.claim_id}`}>
                <div className="warranty-claim-card-main">
                  <div className="warranty-claim-title-row">
                    <b>{rc.claim_no}</b>
                    <span className="status-badge status-info">Repair</span>
                    <span className={`status-badge ${rc.status === 'RESOLVED' ? 'status-success' : rc.status === 'REJECTED' ? 'status-danger' : rc.status === 'SENT_TO_SUPPLIER' ? 'status-info' : 'status-warning'}`}>
                      {decisionLabel(rc.status)}
                    </span>
                    {rc.resolution_type && (
                      <span className="status-badge status-neutral">{decisionLabel(rc.resolution_type)}</span>
                    )}
                  </div>
                  <div className="warranty-claim-meta">
                    <span><b>{rc.repair_no}</b> · {rc.customer_name || 'Walk-in'}</span>
                    {rc.defective_item_code && <span>Part: {rc.defective_item_code}</span>}
                    <span className="warranty-claim-notes">{rc.reported_issue}</span>
                    {rc.supplier_name && <span>Supplier: {rc.supplier_name}{rc.supplier_ref ? ` (${rc.supplier_ref})` : ''}</span>}
                    {rc.replacement_item_code && <span>Replaced: {rc.replacement_item_code} × {rc.replacement_quantity ?? 1}</span>}
                  </div>
                </div>
                {isAdmin && rc.status === 'PENDING' && (
                  <div className="button-row warranty-claim-actions">
                    <button type="button" className="btn-primary btn-sm" onClick={() => setResolveTarget(rc)}>Resolve</button>
                    <button type="button" className="btn-danger btn-sm" onClick={() => void rejectRepairClaim(rc)}>Reject</button>
                  </div>
                )}
                {isAdmin && rc.status === 'SENT_TO_SUPPLIER' && (
                  <div className="button-row warranty-claim-actions">
                    <button type="button" className="btn-success btn-sm" onClick={() => setSupplierReturnTarget(rc)}>Supplier Returned</button>
                  </div>
                )}
              </div>
            ))}
            {visibleProductClaims.map((claim) => (
              <div className="warranty-claim-card" key={claim.claim_id}>
                <div className="warranty-claim-card-main">
                  <div className="warranty-claim-title-row">
                    <b>{claim.claim_no}</b>
                    <span className={`status-badge ${DECISION_TONE[claim.admin_decision] ?? 'status-info'}`}>
                      {decisionLabel(claim.admin_decision)}
                    </span>
                    {claim.replacement_outcome && (
                      <span className={`status-badge ${DECISION_TONE[claim.replacement_outcome] ?? 'status-info'}`}>
                        {decisionLabel(claim.replacement_outcome)}
                      </span>
                    )}
                  </div>
                  <div className="warranty-claim-meta">
                    <span>Qty {formatQty(claim.quantity)}</span>
                    <span>Version {claim.version}</span>
                    {claim.notes && <span className="warranty-claim-notes">{claim.notes}</span>}
                  </div>
                </div>
                {renderClaimActions(claim)}
              </div>
            ))}
          </div>
        </div>
      )}

      {activeTab === 'tools' && (
        <div className="warranty-tools-grid">
          <div className="glass panel">
            <div className="section-head">
              <div>
                <span className="eyebrow">WARRANTY LOOKUP</span>
                <h3>Find an exact record</h3>
                <p className="muted">Search a warranty number or serial/IMEI and show the exact stored warranty dates and status.</p>
              </div>
            </div>
            <div className="search-row">
              <input value={serial} onChange={(event) => setSerial(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') void lookupSerial(); }} placeholder="Serial / IMEI" />
              <button type="button" className="btn-secondary btn-md warranty-search-btn" onClick={() => void lookupSerial()}>Search Serial</button>
            </div>
            <div className="search-row">
              <input value={warrantyNo} onChange={(event) => setWarrantyNo(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') void lookupWarranty(); }} placeholder="Warranty number" />
              <button type="button" className="btn-secondary btn-md warranty-search-btn" onClick={() => void lookupWarranty()}>Search Warranty</button>
            </div>
            {lookup && (
              <div className="day-card warranty-lookup-result">
                <span>Warranty</span><b>{lookup.warranty_no}</b>
                <span>Item</span><b>{lookup.item_code || '—'} {lookup.description ? `· ${lookup.description}` : ''}</b>
                <span>Serial</span><b>{lookup.serial_number || '—'}</b>
                <span>Type</span><b>{lookup.warranty_type}</b>
                <span>Start</span><b>{lookup.start_date}</b>
                <span>Expiry</span><b>{lookup.expiry_date || '—'}</b>
                <span>Status</span><b><span className={`status-badge ${STATUS_TONE[String(lookup.status || '').toUpperCase()] ?? 'status-info'}`}>{statusLabel(String(lookup.status || ''))}</span></b>
              </div>
            )}
          </div>

          <div className="glass panel">
            <div className="section-head">
              <div>
                <span className="eyebrow">WARRANTY RULES</span>
                <h3>Expiry calculator</h3>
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
              <button type="button" className="btn-primary btn-md" onClick={() => void calculate()}>Calculate</button>
            </div>
            {calculation && <div className="success-banner">{calculation.status} · {calculation.start_date} → {calculation.expiry_date || 'No expiry'}</div>}
          </div>

          {isAdmin && (
            <div className="glass panel warranty-tools-span-full">
              <div className="section-head">
                <div>
                  <span className="eyebrow">ADMIN EXCEPTION</span>
                  <h3>Manual warranty registration</h3>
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
                <button type="button" className="btn-primary btn-md" onClick={() => void manualRegister()}>Register Manual Warranty</button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Details Slide-Over Drawer */}
      {detail && (
        <div className="modal-overlay drawer-overlay" role="dialog" aria-modal="true" aria-label={`Warranty ${detail.warranty_no}`} onClick={() => setDetail(null)}>
          <div className="drawer-card warranty-detail-card" onClick={(event) => event.stopPropagation()}>
            <div className="modal-header">
              <div>
                <span className="eyebrow">WARRANTY {detail.warranty_no}</span>
                <h3>{detail.customer_name || 'Walk-in customer'}</h3>
              </div>
              <button type="button" className="modal-close" aria-label="Close warranty details" onClick={() => setDetail(null)}>×</button>
            </div>
            <div className="modal-body warranty-drawer-body">
              <div className="warranty-timeline">
                <div className="warranty-timeline-step">
                  <small>Start Date</small>
                  <b>{formatDate(detail.start_date)}</b>
                </div>
                <div className="warranty-timeline-step is-status">
                  <small>Current Status</small>
                  <span className={`status-badge ${STATUS_TONE[String(detail.status || '').toUpperCase()] ?? 'status-info'}`}>
                    {statusLabel(String(detail.status || ''))}
                  </span>
                </div>
                <div className="warranty-timeline-step">
                  <small>Expiry Date</small>
                  <b>{formatDate(detail.expiry_date)}</b>
                </div>
              </div>

              <div className="info-grid">
                <div><span>Customer</span><b>{detail.customer_name || 'Walk-in customer'}</b></div>
                <div><span>Phone</span><b className={detail.contact_no ? '' : 'muted'}>{formatPhoneDisplay(detail.contact_no) || 'No phone on record'}</b></div>
                <div><span>Device</span><b>{[detail.brand, detail.model].filter(Boolean).join(' ') || detail.description || '—'}</b></div>
                <div><span>IMEI / Serial</span><b>{detail.serial_number || '—'}</b></div>
                <div><span>Item</span><b>{detail.item_code || '—'} {detail.description ? `· ${detail.description}` : ''}</b></div>
                <div><span>Warranty Term</span><b>{warrantyTerm(detail)}</b></div>
                <div><span>Linked Sale / Source</span><b>{detail.source || '—'}</b></div>
                <div><span>Claim</span><b>{detail.claim_no || 'No claim'}</b></div>
              </div>

              <div className="warranty-drawer-claims">
                <h4>Claim history</h4>
                {detailClaims.length === 0 ? (
                  <p className="muted">No claims recorded for this warranty yet.</p>
                ) : (
                  <div className="warranty-drawer-claim-list">
                    {detailClaims.map((claim) => (
                      <div className="warranty-claim-card" key={claim.claim_id}>
                        <div className="warranty-claim-card-main">
                          <div className="warranty-claim-title-row">
                            <b>{claim.claim_no}</b>
                            <span className={`status-badge ${DECISION_TONE[claim.admin_decision] ?? 'status-info'}`}>
                              {decisionLabel(claim.admin_decision)}
                            </span>
                            {claim.replacement_outcome && (
                              <span className={`status-badge ${DECISION_TONE[claim.replacement_outcome] ?? 'status-info'}`}>
                                {decisionLabel(claim.replacement_outcome)}
                              </span>
                            )}
                          </div>
                          <div className="warranty-claim-meta">
                            <span>Qty {formatQty(claim.quantity)}</span>
                            <span>Version {claim.version}</span>
                            {claim.notes && <span className="warranty-claim-notes">{claim.notes}</span>}
                          </div>
                        </div>
                        {renderClaimActions(claim)}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="modal-actions">
                {detail.claim_id ? (
                  <span className="status-badge status-warning">Claim {detail.claim_no} already exists</span>
                ) : (
                  <button
                    type="button"
                    className="btn-primary btn-md"
                    disabled={!detail.item_id || detail.status === 'NONE'}
                    title={detail.status === 'NONE' ? 'No warranty applies to this item' : undefined}
                    onClick={() => { setClaimTarget(detail); setClaimQuantity('1'); setClaimNotes(''); setDetail(null); }}
                  >
                    Create Claim
                  </button>
                )}
                <button type="button" className="btn-secondary btn-md" onClick={() => setDetail(null)}>Close</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Create Claim from Warranty Card Modal */}
      {claimTarget && (
        <div className="modal-overlay" role="dialog" aria-modal="true" aria-label={`Create claim for ${claimTarget.warranty_no}`} onClick={() => !claimBusy && setClaimTarget(null)}>
          <div className="modal-card warranty-modal-card" onClick={(event) => event.stopPropagation()}>
            <div className="modal-header">
              <div>
                <span className="eyebrow">NEW WARRANTY CLAIM</span>
                <h3>{claimTarget.warranty_no}</h3>
              </div>
              <button type="button" className="modal-close" aria-label="Close claim form" onClick={() => !claimBusy && setClaimTarget(null)}>×</button>
            </div>
            <div className="modal-body">
              <div className="warranty-prefill-box">
                <div><small>Customer</small><b>{claimTarget.customer_name || 'Walk-in customer'}</b></div>
                <div><small>Phone</small><b>{claimTarget.contact_no || 'No phone on record'}</b></div>
                <div><small>Device</small><b>{[claimTarget.brand, claimTarget.model].filter(Boolean).join(' ') || claimTarget.description || 'Device'}</b></div>
                <div><small>Item</small><b>{claimTarget.item_code || '—'}</b></div>
                <div><small>IMEI / Serial</small><b>{claimTarget.serial_number || 'No serial'}</b></div>
              </div>
              <div className="field">
                <label htmlFor="claim-quantity">Quantity</label>
                <input id="claim-quantity" {...intInputProps(claimQuantity, setClaimQuantity, 1)} />
              </div>
              <div className="field">
                <label htmlFor="claim-notes">Reported issue / description</label>
                <textarea id="claim-notes" rows={3} value={claimNotes} onChange={(event) => setClaimNotes(event.target.value)} placeholder="Describe what is wrong with the item..." />
              </div>
              <div className="modal-actions">
                <button type="button" className="btn-ghost btn-md" disabled={claimBusy} onClick={() => setClaimTarget(null)}>Cancel</button>
                <button type="button" className="btn-primary btn-md" disabled={claimBusy} onClick={() => void submitCardClaim()}>{claimBusy ? 'Creating…' : 'Create Claim'}</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Create Claim Without Warranty Card Modal */}
      {manualClaimModalOpen && (
        <div
          className="modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-label="Create a claim without a warranty card"
          onClick={() => !manualClaimBusy && setManualClaimModalOpen(false)}
        >
          <div className="modal-card warranty-modal-card" onClick={(event) => event.stopPropagation()}>
            <div className="modal-header">
              <div>
                <span className="eyebrow">MANUAL CLAIM</span>
                <h3>Create a claim without a warranty card</h3>
              </div>
              <button
                type="button"
                className="modal-close"
                aria-label="Close manual claim form"
                onClick={() => !manualClaimBusy && setManualClaimModalOpen(false)}
              >
                ×
              </button>
            </div>
            <div className="modal-body">
              <div className="field">
                <label htmlFor="manual-claim-search">Find item</label>
                <div className="search-row">
                  <input
                    id="manual-claim-search"
                    value={itemQuery}
                    onChange={(event) => setItemQuery(event.target.value)}
                    onKeyDown={(event) => { if (event.key === 'Enter') void searchItems(); }}
                    placeholder="Item code / barcode / description"
                  />
                  <button type="button" className="btn-secondary btn-md" onClick={() => void searchItems()}>Find Item</button>
                </div>
              </div>
              <div className="field">
                <label htmlFor="manual-claim-item">Item</label>
                <select id="manual-claim-item" value={itemId} onChange={(event) => setItemId(event.target.value)}>
                  <option value="">Select item</option>
                  {items.map((item) => (
                    <option key={item.item_id} value={item.item_id}>{item.item_code} · {item.description}</option>
                  ))}
                </select>
              </div>
              <div className="warranty-modal-row">
                <div className="field">
                  <label htmlFor="manual-claim-qty">Quantity</label>
                  <input id="manual-claim-qty" {...intInputProps(manualClaimQuantity, setManualClaimQuantity, 1)} placeholder="Quantity" />
                </div>
                <div className="field">
                  <label htmlFor="manual-claim-wid">Product warranty ID (optional)</label>
                  <input id="manual-claim-wid" value={warrantyId} onChange={(event) => setWarrantyId(event.target.value)} placeholder="Optional ID" />
                </div>
              </div>
              <div className="field">
                <label htmlFor="manual-claim-notes">Reported issue / claim notes</label>
                <textarea id="manual-claim-notes" rows={3} value={claimFormNotes} onChange={(event) => setClaimFormNotes(event.target.value)} placeholder="Describe the reported issue..." />
              </div>
              <div className="modal-actions">
                <button type="button" className="btn-ghost btn-md" disabled={manualClaimBusy} onClick={() => setManualClaimModalOpen(false)}>Cancel</button>
                <button type="button" className="btn-primary btn-md" disabled={!itemId || manualClaimBusy} onClick={() => void createClaim()}>
                  {manualClaimBusy ? 'Creating…' : 'Create Warranty Claim'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {rwClaimTarget && (
        <CreateRepairWarrantyClaimModal
          repairWarrantyId={rwClaimTarget.repair_warranty_id}
          repairId={rwClaimTarget.repair_id}
          repairNo={rwClaimTarget.repair_no}
          onClose={() => setRwClaimTarget(null)}
          onCreated={() => { void loadClaims(); void loadRepairWarranties(); }}
          onError={onError}
        />
      )}

      {resolveTarget && (
        <ResolveRepairWarrantyClaimModal
          claim={resolveTarget}
          isAdmin={isAdmin}
          onClose={() => setResolveTarget(null)}
          onResolved={() => { void loadClaims(); void loadRepairWarranties(); }}
          onError={onError}
        />
      )}

      {supplierReturnTarget && (
        <SupplierReturnedModal
          claim={supplierReturnTarget}
          onClose={() => setSupplierReturnTarget(null)}
          onReturned={() => { void loadClaims(); void loadRepairWarranties(); }}
          onError={onError}
        />
      )}
    </section>
  );
}

function today() {
  return todayLocal();
}
