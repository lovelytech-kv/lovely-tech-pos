import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api/client';
import { formatQty, money, moneyAdd, moneyTimesQty } from '../../services/money';
import { todayLocal } from '../../utils/date';
import { moneyInputProps, intInputProps } from '../../utils/numberInput';
import { toast } from '../../ui/toast';
import { useOptionalModal } from '../../ui/modals';
import { Modal } from '../../ui/Modal';
import { Icon } from '../../components/Icon';
import { HeldBillsPanel, type HeldBillOut, type HeldBillSummary } from '../../components/HeldBillsPanel';
import { useMyPermissions } from '../../hooks/useMyPermissions';

type TrackingMethod = 'QUANTITY_FIFO' | 'INDIVIDUAL_UNIT' | 'IMEI';
type CompatibilityEntry = {
  brand_id: string | null;
  brand_name?: string | null;
  model_id: string | null;
  model_name?: string | null;
  is_primary?: boolean;
};
type Item = {
  item_id: string;
  item_code: string;
  description: string;
  category_name?: string | null;
  sale_price?: string | number | null;
  brand?: string | null;
  model?: string | null;
  brand_name?: string | null;
  model_name?: string | null;
  compatible_models?: string | null;
  compatibility_mode?: string | null;
  item_compatibility?: CompatibilityEntry[];
  stock: string | number;
  is_serialized?: boolean;
  tracking_method?: TrackingMethod | string | null;
  category_id?: string;
  unit_prefix?: string | null;
  code_prefix?: string | null;
};

function formatItemCompatSummary(item: Item): string {
  const parts: string[] = [];
  const primaryBrand = item.brand_name || item.brand || '';
  const primaryModel = item.model_name || item.model || '';
  const single = [primaryBrand, primaryModel].filter(Boolean).join(' ').trim();
  if (single) parts.push(single);
  if (Array.isArray(item.item_compatibility) && item.item_compatibility.length > 0) {
    const compatLabels = item.item_compatibility
      .map((c) => [c.brand_name, c.model_name].filter(Boolean).join(' ').trim())
      .filter(Boolean);
    if (compatLabels.length > 0) parts.push(`Compat: ${compatLabels.join(', ')}`);
  } else if (item.compatible_models) {
    parts.push(`Compat: ${item.compatible_models}`);
  }
  return parts.join(' · ');
}
type Supplier = { supplier_id: string; name: string; contact_no?: string | null; address?: string | null };

type DraftLine = {
  key: string;
  item: Item | null;
  search: string;
  results: Item[];
  searching: boolean;
  quantity: string;
  unitCost: string;
  serials: string;
};

type PurchaseSummary = {
  purchase_id: string;
  purchase_date: string;
  reference_no: string | null;
  supplier_id: string | null;
  supplier_name: string | null;
  status: string;
  line_count: number;
  total_quantity: string | number;
  total_cost: string | number | null;
  pending_cost_lines: number;
  created_by: string | null;
  item_search?: string;
  items_summary?: string;
  first_item_code?: string | null;
  serial_numbers?: string[];
};

type DetailLine = {
  purchase_line_id: string;
  item_id: string;
  item_code: string;
  item_description: string;
  quantity: string | number;
  unit_cost: string | number | null;
  line_date: string;
  line_total: string | number | null;
  version: number;
  tracking_method?: TrackingMethod | string | null;
  serial_numbers?: string[];
};

type PurchaseDetail = {
  purchase_id: string;
  purchase_date: string;
  reference_no: string | null;
  supplier_id: string | null;
  supplier_name: string | null;
  notes: string | null;
  status: string;
  version: number;
  line_count: number;
  total_quantity: string | number;
  total_cost: string | number | null;
  pending_cost_lines: number;
  created_by: string | null;
  lines: DetailLine[];
};

type CorrectionField = 'cost' | 'date' | 'purchase_date' | 'quantity' | 'reference' | 'supplier';

type CorrectionState = {
  field: CorrectionField;
  purchaseId: string;
  purchaseVersion: number;
  lineId: string | null;
  lineVersion: number;
  title: string;
  initial: string;
};

type LineErrors = { item?: string; quantity?: string; cost?: string };

const today = () => todayLocal();
const MAX_QTY = 1000000;
const MAX_COST = 999999999.99;

// One IMEI/serial per line (commas/spaces also accepted); duplicates are caught client-side.
export const parseSerials = (text?: string): string[] => (text || '').split(/[\s,;]+/).map(x => x.trim().toUpperCase()).filter(Boolean);

function emptyLine(): DraftLine {
  return { key: crypto.randomUUID(), item: null, search: '', results: [], searching: false, quantity: '1', unitCost: '', serials: '' };
}

export function trackingMethodOf(item?: { tracking_method?: string | null; is_serialized?: boolean } | null): TrackingMethod {
  const method = String(item?.tracking_method || '').trim().toUpperCase();
  if (method === 'QUANTITY_FIFO' || method === 'INDIVIDUAL_UNIT' || method === 'IMEI') return method;
  return item?.is_serialized ? 'IMEI' : 'QUANTITY_FIFO';
}

export function unitCodePreview(prefix: string | null | undefined, quantity: number): string {
  const count = Math.max(1, Math.trunc(Number.isFinite(quantity) ? quantity : 1));
  const cleanPrefix = String(prefix || '').trim().toUpperCase();
  let example = '';
  if (cleanPrefix) {
    const first = `${cleanPrefix}${String(1).padStart(5, '0')}`;
    const last = `${cleanPrefix}${String(count).padStart(5, '0')}`;
    example = count > 1 ? ` (e.g., ${first} ... ${last})` : ` (e.g., ${first})`;
  }
  return count === 1
    ? `1 unit code will be auto-generated${example}`
    : `${count} unit codes will be auto-generated${example}`;
}

function lineQuantity(line: DraftLine): number {
  return trackingMethodOf(line.item) === 'IMEI' ? parseSerials(line.serials).length : Number(line.quantity || 0);
}

// Money math stays string/bigint based so float artefacts can never reach the UI.
function costValue(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const normalized = trimmed.endsWith('.') ? trimmed.slice(0, -1) : trimmed;
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) return null;
  return normalized;
}

function lineTotal(line: DraftLine): string {
  const cost = costValue(line.unitCost);
  if (cost === null) return '0.00';
  return moneyTimesQty(cost, String(lineQuantity(line)));
}

function validateLine(line: DraftLine, isAdmin: boolean): LineErrors {
  const errors: LineErrors = {};
  if (!line.item) errors.item = 'Choose an item';
  const qty = lineQuantity(line);
  if (trackingMethodOf(line.item) === 'IMEI') {
    if (qty < 1) errors.quantity = 'Enter at least one IMEI/serial';
  } else if (!Number.isInteger(qty) || qty < 1) {
    errors.quantity = 'Qty must be 1 or more';
  }
  if (qty > MAX_QTY) errors.quantity = 'Qty is too large';
  if (isAdmin && line.unitCost.trim() !== '') {
    const cost = Number(line.unitCost);
    if (!Number.isFinite(cost) || cost < 0) errors.cost = 'Cost must be 0 or more';
    else if (cost > MAX_COST) errors.cost = 'Cost is too large';
  }
  return errors;
}

export function Purchases({ isAdmin, onError, initialStatusFilter = 'ALL' }: { isAdmin: boolean; onError?: (message: string) => void; initialStatusFilter?: 'ALL' | 'PENDING' }) {
  const modal = useOptionalModal();
  const permissions = useMyPermissions();
  const canHoldPurchase = isAdmin || (permissions ?? []).includes('PURCHASE_ENTRY');
  const canViewSupplier = isAdmin || (permissions ?? []).includes('PURCHASE_SUPPLIER_VIEW');
  const [heldCount, setHeldCount] = useState(0);
  const [heldOpen, setHeldOpen] = useState(false);
  const [view, setView] = useState<'entry' | 'history'>(initialStatusFilter === 'PENDING' ? 'history' : 'entry');

  // Entry state
  const [date, setDate] = useState(today());
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [busy, setBusy] = useState(false);
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [validationError, setValidationError] = useState<string[]>([]);
  const [purchaseKey, setPurchaseKey] = useState(() => crypto.randomUUID());
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [supplierModalOpen, setSupplierModalOpen] = useState(false);
  const [supplierForm, setSupplierForm] = useState({ name: '', contact_no: '', address: '' });
  const [supplierFormError, setSupplierFormError] = useState('');
  const [supplierSaving, setSupplierSaving] = useState(false);
  const [successNotice, setSuccessNotice] = useState('');
  const [categoryPrefixes, setCategoryPrefixes] = useState<Record<string, { code_prefix: string | null; unit_prefix: string | null }>>({});

  // History state
  const [history, setHistory] = useState<PurchaseSummary[]>([]);
  const [historyLoaded, setHistoryLoaded] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [filterSearch, setFilterSearch] = useState('');
  const [filterFrom, setFilterFrom] = useState('');
  const [filterTo, setFilterTo] = useState('');
  const [filterSupplier, setFilterSupplier] = useState('');
  const [filterStatus, setFilterStatus] = useState<'ALL' | 'PENDING' | 'COMPLETED'>(initialStatusFilter);
  const [serverQuery, setServerQuery] = useState('');
  const historyReqRef = useRef(0);

  // Detail state
  const [detail, setDetail] = useState<PurchaseDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [costDrafts, setCostDrafts] = useState<Record<string, string>>({});
  const [costBusy, setCostBusy] = useState('');

  const [correction, setCorrection] = useState<CorrectionState | null>(null);
  const [correctionValue, setCorrectionValue] = useState('');
  const [correctionReason, setCorrectionReason] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [savingCorrection, setSavingCorrection] = useState(false);
  const [correctionError, setCorrectionError] = useState('');
  const [correctionSuccess, setCorrectionSuccess] = useState('');

  const dirty = lines.length > 0 || reference.trim() !== '' || notes.trim() !== '' || supplierId !== '' || date !== today();
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  const lineSearchTimersRef = useRef<Record<string, number>>({});
  const lineSearchSeqRef = useRef<Record<string, number>>({});
  const lineSearchAbortRef = useRef<Record<string, AbortController>>({});
  const [lineHighlight, setLineHighlight] = useState<Record<string, number>>({});

  useEffect(() => {
    if (!canViewSupplier) {
      setSuppliers([]);
      setSupplierId('');
      setFilterSupplier('');
      return;
    }
    (async () => {
      try { setSuppliers(await api<Supplier[]>('/admin/suppliers')); }
      catch (err) { onError?.((err as Error).message); }
    })();
  }, [canViewSupplier]);

  useEffect(() => {
    return () => {
      Object.values(lineSearchTimersRef.current).forEach((t) => window.clearTimeout(t));
      Object.values(lineSearchAbortRef.current).forEach((c) => c.abort());
    };
  }, []);

  useEffect(() => {
    if (!canHoldPurchase) { setHeldCount(0); return; }
    let alive = true;
    api<HeldBillSummary[]>('/held-bills?hold_type=PURCHASE&limit=500')
      .then((rows) => { if (alive) setHeldCount(Array.isArray(rows) ? rows.length : 0); })
      .catch(() => { /* count is informative; errors surface when the panel opens */ });
    return () => { alive = false; };
  }, [canHoldPurchase]);

  useEffect(() => {
    (async () => {
      try {
        const masters = await api<{ categories?: Array<{ id: string; code_prefix?: string | null; unit_prefix?: string | null }> }>('/items/masters');
        const next: Record<string, { code_prefix: string | null; unit_prefix: string | null }> = {};
        for (const category of masters?.categories ?? []) {
          next[category.id] = {
            code_prefix: category.code_prefix || null,
            unit_prefix: category.unit_prefix || null,
          };
        }
        setCategoryPrefixes(next);
      } catch {
        // Prefix preview is optional; the backend still generates unit codes.
      }
    })();
  }, []);

  // Deep links from the dashboard open Purchase history directly (e.g. cost-pending queue).
  useEffect(() => {
    if (view !== 'history') return;
    void loadHistory(serverQuery);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, serverQuery]);

  // Debounce the search box before hitting the server (300 ms).
  useEffect(() => {
    const id = window.setTimeout(() => setServerQuery(filterSearch.trim()), 300);
    return () => window.clearTimeout(id);
  }, [filterSearch]);

  // G3 — warn before the whole app window is closed with an unsaved purchase.
  useEffect(() => {
    function onBeforeUnload(event: BeforeUnloadEvent) {
      if (!dirtyRef.current || busy) return;
      event.preventDefault();
      event.returnValue = '';
    }
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [busy]);

  const lineErrors = useMemo(() => {
    const map: Record<string, LineErrors> = {};
    lines.forEach(line => { map[line.key] = validateLine(line, isAdmin); });
    return map;
  }, [lines, isAdmin]);

  const totals = useMemo(() => {
    const quantity = lines.reduce((sum, line) => sum + lineQuantity(line), 0);
    const subtotal = moneyAdd(...lines.map(line => lineTotal(line)));
    return { quantity, subtotal };
  }, [lines]);

  function missingPurchaseFields(): string[] {
    const missing: string[] = [];
    if (!date) missing.push('purchase date');
    if (!lines.length) missing.push('at least one line');
    lines.forEach((line, index) => {
      const errors = validateLine(line, isAdmin);
      if (errors.item) missing.push(`line ${index + 1} item`);
      if (errors.quantity) missing.push(`line ${index + 1} quantity`);
      if (errors.cost) missing.push(`line ${index + 1} unit cost`);
    });
    return missing;
  }

  const canSavePurchase = !busy && missingPurchaseFields().length === 0;

  // Clear the incomplete-purchase banner as soon as the user fixes something.
  useEffect(() => {
    setValidationError(prev => (prev.length ? [] : prev));
  }, [lines, supplierId, date]);

  function patchLine(key: string, patch: Partial<DraftLine>) {
    setLines(prev => prev.map(line => (line.key === key ? { ...line, ...patch } : line)));
  }

  function unitPrefixFor(item: Item | null): string | null {
    if (!item) return null;
    const category = item.category_id ? categoryPrefixes[item.category_id] : undefined;
    return item.unit_prefix
      || category?.unit_prefix
      || item.code_prefix
      || category?.code_prefix
      || null;
  }

  // Chunk 16j — serialized items (IMEI / INDIVIDUAL_UNIT) NEVER merge across lines so
  // multiple units of the same phone/item can be entered on one invoice (each with its
  // own IMEI/serial and/or unit cost). QUANTITY_FIFO items keep merge-by-item behavior.
  async function pickLineItem(key: string, picked: Item) {
    const current = lines.find(line => line.key === key);
    if (!current) return;
    let resolved = picked;
    if (trackingMethodOf(picked) === 'INDIVIDUAL_UNIT' && !picked.category_id) {
      try {
        const detail = await api<Item>(`/items/${encodeURIComponent(picked.item_id)}`);
        if (detail && !Array.isArray(detail) && typeof detail === 'object') {
          resolved = { ...picked, ...detail, tracking_method: picked.tracking_method ?? detail.tracking_method };
        }
      } catch {
        // Prefix preview falls back to a generic hint when details are unavailable.
      }
    }
    const method = trackingMethodOf(resolved);
    if (method !== 'QUANTITY_FIFO') {
      patchLine(key, { item: resolved, results: [], search: '' });
      return;
    }
    const existing = lines.find(line => line.key !== key && line.item?.item_id === resolved.item_id);
    if (!existing) {
      patchLine(key, { item: resolved, results: [], search: '' });
      return;
    }
    const added = Math.max(0, Math.trunc(Number(current.quantity || 0))) || 1;
    setLines(prev => prev
      .filter(line => line.key !== key)
      .map(line => {
        if (line.key !== existing.key) return line;
        const base = Math.max(0, Math.trunc(Number(line.quantity || 0))) || 0;
        return { ...line, quantity: String(base + added) };
      }));
    const mergedTotal = (Math.max(0, Math.trunc(Number(existing.quantity || 0))) || 0) + added;
    toast.success(`${resolved.item_code} is already on this purchase — merged into one line (${mergedTotal}).`);
  }

  function addLine() {
    setLines(prev => [...prev, emptyLine()]);
  }

  async function removeLine(key: string) {
    const line = lines.find(item => item.key === key);
    if (!line) return;
    const hasData =
      line.item !== null ||
      line.search.trim() !== '' ||
      line.unitCost.trim() !== '' ||
      line.serials.trim() !== '' ||
      line.quantity !== '1';
    if (hasData) {
      const confirmed = await modal.confirm({
        title: 'Remove this line?',
        message: line.item
          ? `Remove ${line.item.item_code} · ${line.item.description} from this purchase?`
          : 'Remove this empty line from the purchase?',
        confirmText: 'Remove line',
        cancelText: 'Keep line',
      });
      if (!confirmed) return;
    }
    setLines(prev => prev.filter(item => item.key !== key));
  }

  function openNewSupplier() {
    setSupplierForm({ name: '', contact_no: '', address: '' });
    setSupplierFormError('');
    setSupplierSaving(false);
    setSupplierModalOpen(true);
  }

  async function saveSupplier() {
    if (supplierSaving) return;
    const name = supplierForm.name.trim();
    if (!name) { setSupplierFormError('Supplier name is required.'); return; }
    if (name.length > 180) { setSupplierFormError('Supplier name is too long (max 180 characters).'); return; }
    if (supplierForm.contact_no.trim().length > 50) { setSupplierFormError('Phone is too long (max 50 characters).'); return; }
    if (supplierForm.address.trim().length > 500) { setSupplierFormError('Address is too long (max 500 characters).'); return; }
    setSupplierSaving(true);
    setSupplierFormError('');
    try {
      const created = await api<Supplier>('/admin/suppliers', {
        method: 'POST',
        body: JSON.stringify({
          name,
          contact_no: supplierForm.contact_no.trim() || null,
          address: supplierForm.address.trim() || null,
        }),
      });
      setSuppliers(prev => [...prev, created].sort((a, b) => a.name.localeCompare(b.name)));
      setSupplierId(created.supplier_id);
      setSupplierModalOpen(false);
      toast.success(`Supplier ${created.name} added.`);
    } catch (err) {
      setSupplierFormError((err as Error).message);
    } finally {
      setSupplierSaving(false);
    }
  }

  async function searchLineItems(lineKey: string, rawTerm: string) {
    const term = rawTerm.trim();
    const seq = (lineSearchSeqRef.current[lineKey] ?? 0) + 1;
    lineSearchSeqRef.current[lineKey] = seq;
    lineSearchAbortRef.current[lineKey]?.abort();
    if (!term) {
      patchLine(lineKey, { results: [], searching: false });
      setLineHighlight((prev) => ({ ...prev, [lineKey]: -1 }));
      return;
    }
    const controller = new AbortController();
    lineSearchAbortRef.current[lineKey] = controller;
    patchLine(lineKey, { searching: true });
    try {
      const found = await api<Item[]>(`/inventory/items/search?q=${encodeURIComponent(term)}`, {
        signal: controller.signal,
      });
      if (lineSearchSeqRef.current[lineKey] !== seq) return;
      patchLine(lineKey, { results: found, searching: false });
      setLineHighlight((prev) => ({ ...prev, [lineKey]: found.length > 0 ? 0 : -1 }));
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return;
      if (lineSearchSeqRef.current[lineKey] !== seq) return;
      patchLine(lineKey, { results: [], searching: false });
      setLineHighlight((prev) => ({ ...prev, [lineKey]: -1 }));
      onError?.((err as Error).message);
    }
  }

  function handleLineSearchChange(lineKey: string, value: string) {
    patchLine(lineKey, { search: value });
    if (lineSearchTimersRef.current[lineKey] !== undefined) {
      window.clearTimeout(lineSearchTimersRef.current[lineKey]);
    }
    if (!value.trim()) {
      lineSearchAbortRef.current[lineKey]?.abort();
      patchLine(lineKey, { results: [], searching: false });
      setLineHighlight((prev) => ({ ...prev, [lineKey]: -1 }));
      return;
    }
    lineSearchTimersRef.current[lineKey] = window.setTimeout(() => {
      void searchLineItems(lineKey, value);
    }, 300);
  }

  async function requestView(next: 'entry' | 'history') {
    if (next === view) return;
    if (view === 'entry' && dirty) {
      const discard = await modal.confirm({
        title: 'Discard this purchase?',
        message: 'You have lines that are not saved yet. Leave the entry screen and lose them?',
        confirmText: 'Discard',
        cancelText: 'Keep editing',
      });
      if (!discard) return;
      resetEntry();
    }
    setView(next);
  }

  function resetEntry() {
    setLines([]);
    setReference('');
    setNotes('');
    setSupplierId('');
    setDate(today());
    setSubmitAttempted(false);
    setSaveError('');
    setValidationError([]);
    setSuccessNotice('');
    setPurchaseKey(crypto.randomUUID());
  }

  async function cancelEntry() {
    if (!dirty) { resetEntry(); return; }
    const discard = await modal.confirm({
      title: 'Discard this purchase?',
      message: 'All unsaved lines will be lost.',
      confirmText: 'Discard',
      cancelText: 'Keep editing',
    });
    if (discard) resetEntry();
  }

  function buildPurchaseHoldPayload() {
    return {
      reference_no: reference.trim() || null,
      supplier_id: canViewSupplier ? (supplierId || null) : null,
      purchase_date: date || null,
      notes: notes.trim() || null,
      lines: lines.map(line => {
        const method = trackingMethodOf(line.item);
        const serials = method === 'IMEI' ? parseSerials(line.serials) : [];
        return {
          item_id: line.item?.item_id ?? null,
          quantity: method === 'IMEI' ? String(serials.length) : (line.quantity || '0'),
          unit_cost: isAdmin && line.unitCost.trim() !== '' ? line.unitCost : null,
          line_date: date || null,
          notes: null,
          serial_numbers: serials,
        };
      }),
    };
  }

  async function holdPurchase() {
    if (busy || !lines.length) return;
    const label = await modal.prompt({
      title: 'Hold Purchase',
      message: 'Label (optional) — e.g. supplier or reference',
      placeholder: 'e.g. supplier name / invoice no',
      confirmText: 'Hold',
      cancelText: 'Cancel',
    });
    if (label === null) return;
    const cleanLabel = label.trim() || null;
    setBusy(true);
    try {
      await api('/held-bills', {
        method: 'POST',
        body: JSON.stringify({
          hold_type: 'PURCHASE',
          label: cleanLabel,
          payload: buildPurchaseHoldPayload(),
          item_count: lines.length,
        }),
      });
      resetEntry();
      setHeldCount(c => c + 1);
      toast.success(`Purchase held — ${cleanLabel || 'Held purchase'}`);
    } catch (err) {
      const message = (err as Error).message;
      toast.error(message);
      onError?.(message);
    } finally {
      setBusy(false);
    }
  }

  async function applyPurchaseHold(hold: HeldBillOut) {
    const payload: any = hold.payload || {};
    setDate(payload.purchase_date || today());
    setReference(payload.reference_no || '');
    setNotes(payload.notes || '');
    setSupplierId(payload.supplier_id || '');
    const rawLines: any[] = Array.isArray(payload.lines) ? payload.lines : [];
    const nextLines: DraftLine[] = [];
    for (const raw of rawLines) {
      const itemId = raw?.item_id ? String(raw.item_id) : '';
      const serialList: string[] = Array.isArray(raw?.serial_numbers)
        ? raw.serial_numbers.map((value: unknown) => String(value))
        : [];
      if (!itemId) {
        nextLines.push({
          ...emptyLine(),
          quantity: raw?.quantity != null ? String(raw.quantity) : '1',
          unitCost: raw?.unit_cost != null ? String(raw.unit_cost) : '',
          serials: serialList.join('\n'),
        });
        continue;
      }
      let item: Item | null = null;
      try {
        const detail = await api<any>(`/items/${encodeURIComponent(itemId)}`);
        if (detail && typeof detail === 'object' && detail.item_id) {
          item = { ...detail, stock: detail.stock ?? 0 };
        }
      } catch { /* fall back to a minimal item reconstructed from the payload */ }
      if (!item) {
        const rawMethod = String(raw.tracking_method || '').toUpperCase();
        const inferredMethod: TrackingMethod = rawMethod === 'INDIVIDUAL_UNIT' || rawMethod === 'IMEI' || rawMethod === 'QUANTITY_FIFO'
          ? rawMethod as TrackingMethod
          : (serialList.length ? 'IMEI' : 'QUANTITY_FIFO');
        item = {
          item_id: itemId,
          item_code: raw.item_code || itemId,
          description: raw.description || 'Held item',
          stock: raw.stock ?? 0,
          tracking_method: inferredMethod,
          is_serialized: inferredMethod !== 'QUANTITY_FIFO',
          category_id: raw.category_id,
        };
      } else if (serialList.length && trackingMethodOf(item) !== 'IMEI') {
        item = { ...item, tracking_method: 'IMEI', is_serialized: true };
      }
      const method = trackingMethodOf(item);
      nextLines.push({
        key: crypto.randomUUID(),
        item,
        search: '',
        results: [],
        searching: false,
        quantity: method === 'IMEI'
          ? String(serialList.length || Number(raw.quantity || 1))
          : (raw.quantity != null && String(raw.quantity) !== '' ? String(raw.quantity) : '1'),
        unitCost: raw.unit_cost != null && String(raw.unit_cost) !== '' ? String(raw.unit_cost) : '',
        serials: method === 'IMEI' ? serialList.join('\n') : '',
      });
    }
    setLines(nextLines);
    setSubmitAttempted(false);
    setSaveError('');
    setValidationError([]);
    setSuccessNotice('');
    setPurchaseKey(crypto.randomUUID());
    toast.success(`Resumed — ${hold.label || 'Held purchase'}`);
  }

  async function save() {
    if (busy) return;
    setSubmitAttempted(true);
    setSaveError('');
    const missing = missingPurchaseFields();
    if (missing.length) {
      setValidationError(missing);
      toast.error('Purchase is incomplete — check the highlighted fields.');
      return;
    }
    const allSerials = lines.flatMap(line => (trackingMethodOf(line.item) === 'IMEI' ? parseSerials(line.serials) : []));
    if (new Set(allSerials).size !== allSerials.length) {
      toast.error('The same IMEI/serial is entered more than once.');
      return;
    }
    const generatedUnitCount = lines
      .filter(line => trackingMethodOf(line.item) === 'INDIVIDUAL_UNIT')
      .reduce((sum, line) => sum + Math.max(0, Math.trunc(Number(line.quantity || 0))), 0);
    setBusy(true);
    try {
      await api('/purchases', {
        method: 'POST',
        body: JSON.stringify({
          purchase_date: date,
          reference_no: reference.trim() || null,
          notes: notes.trim() || null,
          supplier_id: canViewSupplier ? (supplierId || null) : null,
          lines: lines.map(line => {
            const method = trackingMethodOf(line.item);
            const serials = method === 'IMEI' ? parseSerials(line.serials) : [];
            const payload: Record<string, unknown> = {
              item_id: line.item?.item_id,
              quantity: method === 'IMEI' ? String(serials.length) : line.quantity,
              line_date: date,
            };
            if (serials.length) payload.serial_numbers = serials;
            if (isAdmin && line.unitCost.trim() !== '') payload.unit_cost = line.unitCost;
            return payload;
          }),
          idempotency_key: purchaseKey,
        }),
      });
      toast.success(`Purchase saved with ${lines.length} line(s).`);
      resetEntry();
      if (generatedUnitCount > 0) {
        setSuccessNotice(`${generatedUnitCount} unit code${generatedUnitCount === 1 ? '' : 's'} generated. View in Stock → Serialized.`);
      }
      if (historyLoaded) void loadHistory();
    } catch (err) {
      setSaveError((err as Error).message);
      onError?.((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function loadHistory(term?: string) {
    const requestId = ++historyReqRef.current;
    setHistoryLoading(true);
    try {
      const query = (term ?? serverQuery).trim();
      const rows = await api<PurchaseSummary[]>('/purchases' + (query ? `?q=${encodeURIComponent(query)}` : ''));
      if (requestId !== historyReqRef.current) return;
      setHistory(rows);
      setHistoryLoaded(true);
    } catch (err) {
      if (requestId === historyReqRef.current) onError?.((err as Error).message);
    } finally {
      if (requestId === historyReqRef.current) setHistoryLoading(false);
    }
  }

  async function openDetail(purchaseId: string) {
    setDetailLoading(true);
    setCostDrafts({});
    try {
      setDetail(await api<PurchaseDetail>(`/purchases/${purchaseId}`));
    } catch (err) {
      onError?.((err as Error).message);
    } finally {
      setDetailLoading(false);
    }
  }

  async function reloadDetail(purchaseId: string) {
    try { setDetail(await api<PurchaseDetail>(`/purchases/${purchaseId}`)); }
    catch (err) { onError?.((err as Error).message); }
    if (historyLoaded) void loadHistory();
  }

  async function enterCost(line: DetailLine) {
    if (!detail || costBusy) return;
    const value = (costDrafts[line.purchase_line_id] || '').trim();
    if (value === '' || Number(value) < 0 || !Number.isFinite(Number(value))) {
      onError?.('Enter a valid buy cost first.');
      return;
    }
    setCostBusy(line.purchase_line_id);
    try {
      await api('/purchases/complete-cost', {
        method: 'POST',
        body: JSON.stringify({
          version: line.version,
          purchase_version: detail.version,
          purchase_id: detail.purchase_id,
          purchase_line_id: line.purchase_line_id,
          unit_cost: value,
        }),
      });
      setCostDrafts(prev => { const next = { ...prev }; delete next[line.purchase_line_id]; return next; });
      toast.success('Buy cost saved.');
      await reloadDetail(detail.purchase_id);
    } catch (err) {
      onError?.((err as Error).message);
    } finally {
      setCostBusy('');
    }
  }

  function openCorrection(field: CorrectionField, options: { purchaseId: string; purchaseVersion: number; lineId?: string; lineVersion?: number; initial: string; title: string }) {
    setCorrection({
      field, purchaseId: options.purchaseId, purchaseVersion: options.purchaseVersion,
      lineId: options.lineId ?? null, lineVersion: options.lineVersion ?? 0,
      title: options.title, initial: options.initial,
    });
    setCorrectionValue(options.initial);
    setCorrectionReason('');
    setAdminPassword('');
    setCorrectionError('');
    setCorrectionSuccess('');
  }

  async function applyCorrection() {
    if (!correction || savingCorrection || correctionSuccess) return;
    setCorrectionError('');
    if (!correctionReason.trim()) {
      const message = 'Correction reason is required.';
      setCorrectionError(message);
      onError?.(message);
      return;
    }
    if (!adminPassword) {
      const message = 'Admin re-authentication password is required.';
      setCorrectionError(message);
      onError?.(message);
      return;
    }
    setSavingCorrection(true);
    try {
      let path = '';
      let body: Record<string, unknown> = {};
      if (correction.field === 'cost') {
        path = '/purchases/correct-cost';
        body = { purchase_line_id: correction.lineId, version: correction.lineVersion, unit_cost: correctionValue, reason: correctionReason.trim() };
      } else if (correction.field === 'date') {
        path = '/purchases/correct-date';
        body = { purchase_line_id: correction.lineId, version: correction.lineVersion, line_date: correctionValue, reason: correctionReason.trim() };
      } else if (correction.field === 'purchase_date') {
        path = `/purchases/${correction.purchaseId}`;
        body = { purchase_date: correctionValue, date: correctionValue, version: correction.purchaseVersion, reason: correctionReason.trim() };
      } else if (correction.field === 'quantity') {
        path = '/purchases/correct-quantity';
        body = { purchase_line_id: correction.lineId, version: correction.lineVersion, quantity: correctionValue, reason: correctionReason.trim() };
      } else if (correction.field === 'reference') {
        path = '/purchases/correct-reference';
        body = { purchase_id: correction.purchaseId, version: correction.purchaseVersion, reference_no: correctionValue.trim() || null, reason: correctionReason.trim() };
      }
      if (correction.field === 'supplier') {
        const params = new URLSearchParams({ version: String(correction.purchaseVersion), admin_password: adminPassword });
        if (correctionValue) params.set('supplier_id', correctionValue);
        await api(`/purchases/${correction.purchaseId}/supplier?${params.toString()}`, { method: 'PUT' });
      } else if (correction.field === 'purchase_date') {
        await api(`${path}?admin_password=${encodeURIComponent(adminPassword)}`, { method: 'PUT', body: JSON.stringify(body) });
      } else {
        await api(`${path}?admin_password=${encodeURIComponent(adminPassword)}`, { method: 'POST', body: JSON.stringify(body) });
      }
      toast.success('Correction saved (audited).');
      setAdminPassword('');
      // Refresh both the open detail and the history list immediately so the
      // saved correction is visibly persisted without reopening the purchase.
      if (detail) await reloadDetail(correction.purchaseId);
      else if (historyLoaded) await loadHistory();
      setCorrectionSuccess('Correction saved and persisted.');
    } catch (err) {
      const message = (err as Error).message;
      setCorrectionError(message);
      onError?.(message);
    } finally {
      setSavingCorrection(false);
    }
  }

  const supplierOptions = useMemo(() => {
    if (!canViewSupplier) return [];
    if (suppliers.length > 0) {
      return suppliers.map(supplier => ({ id: supplier.supplier_id, name: supplier.name }));
    }
    const map = new Map<string, string>();
    history.forEach(row => { if (row.supplier_id && row.supplier_name) map.set(row.supplier_id, row.supplier_name); });
    return Array.from(map.entries()).map(([id, name]) => ({ id, name }));
  }, [history, suppliers, canViewSupplier]);

  const filteredHistory = useMemo(() => history.filter(row => {
    if (filterFrom && row.purchase_date < filterFrom) return false;
    if (filterTo && row.purchase_date > filterTo) return false;
    if (filterSupplier && canViewSupplier && row.supplier_id !== filterSupplier) return false;
    if (filterStatus === 'PENDING' && row.pending_cost_lines === 0) return false;
    if (filterStatus === 'COMPLETED' && row.pending_cost_lines > 0) return false;
    const term = filterSearch.trim().toLowerCase();
    if (!term) return true;
    return [row.reference_no ?? '', row.supplier_name ?? '', row.created_by ?? '', row.purchase_date, row.item_search ?? '', ...(row.serial_numbers ?? [])]
      .join(' ').toLowerCase().includes(term);
  }), [history, filterFrom, filterTo, filterSupplier, filterStatus, filterSearch]);

  function statusBadge(row: { pending_cost_lines: number }) {
    if (row.pending_cost_lines > 0) {
      return <span className="status-badge status-warning">{isAdmin ? 'Cost Pending' : 'Awaiting admin review'}</span>;
    }
    return <span className="status-badge status-success">Completed</span>;
  }

  return (
    <section className="purchases-v2">
      <div className="glass panel">
        <div className="section-head">
          <div>
            <span className="eyebrow">INVENTORY IN</span>
            <h2>Purchases</h2>
            <p className="muted">
              {isAdmin
                ? 'Record supplier invoices with line quantities and buy cost. Costs are Admin-only.'
                : 'Record supplier deliveries. Buy cost is entered by an Admin after review.'}
            </p>
          </div>
          <div className="button-row">
            {canHoldPurchase && (
              <button type="button" className="btn-secondary btn-md" onClick={() => setHeldOpen(true)}>Held Purchases ({heldCount})</button>
            )}
            <button type="button" className="btn-primary btn-md" aria-pressed={view === 'entry'} onClick={() => void requestView('entry')}>New Purchase</button>
            <button type="button" className={view === 'history' ? 'btn-secondary btn-md is-active' : 'btn-secondary btn-md'} aria-pressed={view === 'history'} onClick={() => void requestView('history')}>History</button>
          </div>
        </div>
      </div>

      {view === 'entry' && (
        <>
          <div className="glass panel">
            <div className={`purchase-meta-grid${canViewSupplier ? '' : ' purchase-meta-grid--compact'}`}>
              <label>Purchase date *
                <input type="date" value={date} required onChange={(event) => setDate(event.target.value)} />
              </label>
              <label>Invoice / reference
                <input value={reference} maxLength={100} onChange={(event) => setReference(event.target.value)} placeholder="Supplier invoice / GRN" />
              </label>
              {canViewSupplier && (
                <label>Supplier (optional)
                  <select
                    value={supplierId}
                    onChange={(event) => {
                      const value = event.target.value;
                      if (value === '__new__' && isAdmin) { openNewSupplier(); return; }
                      setSupplierId(value);
                    }}
                  >
                    <option value="">No supplier</option>
                    {isAdmin && <option value="__new__">+ New supplier…</option>}
                    {suppliers.map(supplier => <option key={supplier.supplier_id} value={supplier.supplier_id}>{supplier.name}</option>)}
                  </select>
                </label>
              )}
            </div>
            <label className="wide-field purchase-notes-field">Notes
              <textarea rows={2} value={notes} onChange={(event) => setNotes(event.target.value)} placeholder="Optional purchase note" />
            </label>
          </div>

          {validationError.length > 0 && (
            <div className="modal-error-banner" role="alert">
              <div className="modal-error-banner-title"><Icon name="warning-triangle" size={16} /> Purchase is incomplete</div>
              <div>Missing or invalid: {validationError.join('; ')}.</div>
            </div>
          )}

          {saveError && (
            <div className="modal-error-banner" role="alert">
              <div className="modal-error-banner-title"><Icon name="warning-triangle" size={16} /> Could not save purchase</div>
              <div>{saveError}</div>
              <button type="button" className="ghost" onClick={() => void save()} disabled={busy}>Retry save</button>
            </div>
          )}

          {successNotice && (
            <div className="success-banner" role="status">{successNotice}</div>
          )}

          <div className="purchases-entry-grid">
            <div className="glass panel">
              <div className="section-head">
                <div><h3>Lines *</h3><p className="muted">Search an item, set quantity and leave the rest to the summary.</p></div>
                <span className="feature-badge">{lines.length} line{lines.length === 1 ? '' : 's'}</span>
              </div>

              {!lines.length && (
                <div className="empty-state purchase-empty">
                  <b>No lines yet</b>
                  <span className="muted">Add an item line to start recording this purchase.</span>
                  <button type="button" className="btn-primary btn-md" onClick={addLine}>+ Add Line</button>
                </div>
              )}

              {lines.length > 0 && (
                <div className="data-table-wrap">
                  <table className="data-table data-table--compact data-table--wide">
                    <thead>
                      <tr>
                        <th>Item *</th>
                        <th>Qty *</th>
                        {isAdmin && <th className="num">Unit cost</th>}
                        {isAdmin && <th className="num">Line total</th>}
                        <th className="actions" aria-label="Actions" />
                      </tr>
                    </thead>
                    <tbody>
                      {lines.map(line => {
                        const errors = lineErrors[line.key];
                        const showError = submitAttempted || line.item !== null || line.search.trim() !== '';
                        return (
                          <tr key={line.key}>
                            <td>
                              {line.item ? (
                                <div className="purchase-line-item">
                                  <span><b>{line.item.item_code}</b> · {line.item.description}</span>
                                  <button type="button" className="btn-ghost btn-sm" onClick={() => patchLine(line.key, { item: null, results: [], search: '' })}>Change</button>
                                </div>
                              ) : (
                                <div className="purchase-line-search">
                                  <div className="search-row">
                                    <input
                                      role="combobox"
                                      aria-expanded={line.results.length > 0}
                                      aria-autocomplete="list"
                                      value={line.search}
                                      onChange={(event) => handleLineSearchChange(line.key, event.target.value)}
                                      onKeyDown={(event) => {
                                        const opts = line.results.slice(0, 8);
                                        if (event.key === 'ArrowDown' && opts.length > 0) {
                                          event.preventDefault();
                                          setLineHighlight((prev) => ({
                                            ...prev,
                                            [line.key]: ((prev[line.key] ?? -1) + 1) % opts.length,
                                          }));
                                        } else if (event.key === 'ArrowUp' && opts.length > 0) {
                                          event.preventDefault();
                                          setLineHighlight((prev) => ({
                                            ...prev,
                                            [line.key]: ((prev[line.key] ?? 0) - 1 + opts.length) % opts.length,
                                          }));
                                        } else if (event.key === 'Escape') {
                                          patchLine(line.key, { results: [] });
                                          setLineHighlight((prev) => ({ ...prev, [line.key]: -1 }));
                                        } else if (event.key === 'Enter') {
                                          event.preventDefault();
                                          const activeIdx = lineHighlight[line.key] ?? -1;
                                          if (activeIdx >= 0 && opts[activeIdx]) {
                                            void pickLineItem(line.key, opts[activeIdx]);
                                          } else {
                                            if (lineSearchTimersRef.current[line.key] !== undefined) {
                                              window.clearTimeout(lineSearchTimersRef.current[line.key]);
                                            }
                                            void searchLineItems(line.key, line.search);
                                          }
                                        }
                                      }}
                                      placeholder="Search code, name, brand, model..."
                                      aria-label="Search item for this line"
                                      className={showError && errors.item ? 'input-error' : ''}
                                    />
                                    <button
                                      type="button"
                                      className="btn-secondary btn-sm"
                                      onClick={() => {
                                        if (lineSearchTimersRef.current[line.key] !== undefined) {
                                          window.clearTimeout(lineSearchTimersRef.current[line.key]);
                                        }
                                        void searchLineItems(line.key, line.search);
                                      }}
                                      disabled={line.searching}
                                    >
                                      {line.searching ? '…' : 'Search'}
                                    </button>
                                  </div>
                                  {line.results.length > 0 && (
                                    <div className="purchase-line-results" role="listbox" aria-label="Matching items">
                                      {line.results.slice(0, 8).map((item, idx) => {
                                        const compat = formatItemCompatSummary(item);
                                        const active = (lineHighlight[line.key] ?? -1) === idx;
                                        const stockNum = Number(item.stock ?? 0);
                                        const stockTone = stockNum <= 0 ? 'status-danger' : stockNum <= 3 ? 'status-warning' : 'status-success';
                                        return (
                                          <button
                                            key={item.item_id}
                                            type="button"
                                            className={`purchase-line-result-item${active ? ' active glass-selected' : ''}`}
                                            onMouseEnter={() => setLineHighlight((prev) => ({ ...prev, [line.key]: idx }))}
                                            onMouseDown={(event) => event.preventDefault()}
                                            onClick={() => void pickLineItem(line.key, item)}
                                          >
                                            <span className="purchase-result-main">
                                              <span className="purchase-result-title">
                                                <b>{item.description}</b>
                                                <span className="purchase-result-code">{item.item_code}</span>
                                              </span>
                                              <span className="purchase-result-sub">
                                                {item.category_name && <span>{item.category_name}</span>}
                                                {item.category_name && compat && <span aria-hidden="true">·</span>}
                                                {compat && <span className="purchase-line-compat">{compat}</span>}
                                              </span>
                                            </span>
                                            <span className="purchase-result-meta">
                                              <span className={`status-badge ${stockTone}`}>
                                                stock {formatQty(item.stock)}
                                              </span>
                                              <span className="purchase-result-price">
                                                {item.sale_price != null && item.sale_price !== ''
                                                  ? `Rs. ${money(item.sale_price)}`
                                                  : 'No price'}
                                              </span>
                                            </span>
                                          </button>
                                        );
                                      })}
                                    </div>
                                  )}
                                </div>
                              )}
                              {showError && errors.item && <span className="item-field-error">{errors.item}</span>}
                            </td>
                            <td>
                              {trackingMethodOf(line.item) === 'IMEI' ? (
                                <div className="purchase-serial-cell">
                                  <span className="feature-badge">{lineQuantity(line)} IMEI</span>
                                  <textarea
                                    value={line.serials}
                                    onChange={(event) => patchLine(line.key, { serials: event.target.value })}
                                    placeholder="One IMEI/serial per line"
                                    aria-label="IMEI list for this line"
                                    className={showError && errors.quantity ? 'input-error' : ''}
                                  />
                                  <small className="item-hint">Enter one IMEI per unit (quantity must match)</small>
                                </div>
                              ) : (
                                <>
                                  <input
                                    {...intInputProps(line.quantity, (value) => patchLine(line.key, { quantity: value }), 1)}
                                    className={showError && errors.quantity ? 'input-error' : ''}
                                    style={{ width: 84 }}
                                    aria-label="Line quantity"
                                  />
                                  {line.item && trackingMethodOf(line.item) === 'INDIVIDUAL_UNIT' && (
                                    <small className="item-hint purchase-unit-hint">
                                      {unitCodePreview(unitPrefixFor(line.item), Number(line.quantity || 0))}
                                    </small>
                                  )}
                                </>
                              )}
                              {showError && errors.quantity && <span className="item-field-error">{errors.quantity}</span>}
                            </td>
                            {isAdmin && (
                              <td>
                                <input {...moneyInputProps(line.unitCost, (value) => patchLine(line.key, { unitCost: value }))} className={showError && errors.cost ? 'input-error' : ''} style={{ width: 110 }} placeholder="Pending" aria-label="Unit cost" />
                                {showError && errors.cost && <span className="item-field-error">{errors.cost}</span>}
                              </td>
                            )}
                            {isAdmin && <td className="num">{costValue(line.unitCost) === null ? '—' : `Rs. ${lineTotal(line)}`}</td>}
                            <td className="actions">
                              <button
                                type="button"
                                className="danger-button purchase-line-remove"
                                onClick={() => void removeLine(line.key)}
                                aria-label={`Remove line ${line.item?.item_code ?? ''}`.trim()}
                                title="Remove line"
                                disabled={busy}
                              >
                                <Icon name="trash" size={14} />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {lines.length > 0 && (
                <div className="form-actions purchase-line-actions">
                  <button type="button" className="btn-secondary btn-md" onClick={addLine}>+ Add Line</button>
                  <span className="muted">Item, quantity and cost are validated per line.</span>
                </div>
              )}
            </div>

            <aside className="glass panel purchase-summary">
              <h3>Summary</h3>
              <div className="purchase-summary-row"><span>Lines</span><b>{lines.length}</b></div>
              <div className="purchase-summary-row"><span>Total quantity</span><b>{formatQty(totals.quantity)}</b></div>
              {isAdmin ? (
                <>
                  <div className="purchase-summary-row"><span>Subtotal</span><b>Rs. {totals.subtotal}</b></div>
                  <div className="purchase-summary-total"><span>Grand total</span><b>Rs. {totals.subtotal}</b></div>
                  <p className="muted">Lines saved without a cost stay in the Admin pending-cost queue.</p>
                </>
              ) : (
                <p className="muted">Buy cost is entered by an Admin. Your purchase will be marked “Awaiting admin review”.</p>
              )}
            </aside>
          </div>

          <div className="glass purchase-sticky-footer" role="region" aria-label="Purchase actions">
            <div className="purchase-sticky-meta">
              <span><b>{lines.length}</b> line{lines.length === 1 ? '' : 's'}</span>
              <span aria-hidden="true">·</span>
              <span><b>{formatQty(totals.quantity)}</b> qty</span>
              {isAdmin && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="purchase-sticky-total">Rs. {totals.subtotal}</span>
                </>
              )}
              {!canSavePurchase && !busy && (
                <small className="muted purchase-sticky-hint">Required: date and at least one valid line.</small>
              )}
            </div>
            <div className="purchase-sticky-actions">
              <button type="button" className="btn-ghost btn-md" onClick={() => void cancelEntry()} disabled={busy}>Cancel</button>
              {canHoldPurchase && lines.length > 0 && (
                <button
                  type="button"
                  className="btn-secondary btn-md"
                  onClick={() => void holdPurchase()}
                  disabled={busy}
                >Hold Purchase</button>
              )}
              <button
                type="button"
                className="btn-primary btn-md"
                disabled={!canSavePurchase}
                title={!canSavePurchase && !busy ? 'Complete the required fields to save' : undefined}
                onClick={() => void save()}
              >
                {busy ? <><span className="spinner" /> Saving…</> : 'Save Purchase'}
              </button>
            </div>
          </div>
        </>
      )}

      {view === 'history' && (
        <div className="glass panel">
          <div className="section-head">
            <div><h3>Purchase history</h3><p className="muted">Each saved purchase is one document. Click a row to open its lines.</p></div>
            <button type="button" className="btn-secondary btn-sm" onClick={() => void loadHistory()} disabled={historyLoading}>{historyLoading ? 'Loading…' : 'Refresh'}</button>
          </div>
          <div className="purchase-history-filters">
            <input value={filterSearch} onChange={(event) => setFilterSearch(event.target.value)} placeholder={canViewSupplier ? 'Search invoice, supplier, item...' : 'Search invoice, item...'} aria-label="Search purchases" />
            <label>From<input type="date" value={filterFrom} onChange={(event) => setFilterFrom(event.target.value)} /></label>
            <label>To<input type="date" value={filterTo} onChange={(event) => setFilterTo(event.target.value)} /></label>
            {canViewSupplier && (
              <label>Supplier
                <select value={filterSupplier} onChange={(event) => setFilterSupplier(event.target.value)}>
                  <option value="">All suppliers</option>
                  {supplierOptions.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
                </select>
              </label>
            )}
            <label>Status
              <select value={filterStatus} onChange={(event) => setFilterStatus(event.target.value as 'ALL' | 'PENDING' | 'COMPLETED')}>
                <option value="ALL">All</option>
                <option value="PENDING">Pending cost</option>
                <option value="COMPLETED">Completed</option>
              </select>
            </label>
          </div>

          {!historyLoaded && !historyLoading && <p className="muted">Loading purchase history…</p>}
          {historyLoaded && filteredHistory.length === 0 && <p className="muted">No purchases match these filters.</p>}
          {filteredHistory.length > 0 && (
            <div className="data-table-wrap">
              <table className="data-table data-table--compact data-table--interactive data-table--wide">
                <thead>
                  <tr>
                    <th>Date</th>
                    {canViewSupplier && <th>Supplier</th>}
                    <th>Items</th>
                    <th className="num">Lines</th>
                    {isAdmin && <th className="num">Total</th>}
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredHistory.map(row => {
                    const rawSummary = (row.items_summary || '').trim();
                    const summaryFallback = (row.item_search || '').trim();
                    const moreMatch = rawSummary.match(/^(.*?)\s+(\+\d+\s+more)$/);
                    const primaryText = moreMatch ? moreMatch[1] : (rawSummary || summaryFallback || `${row.line_count} item${row.line_count === 1 ? '' : 's'}`);
                    const moreLabel = moreMatch ? moreMatch[2] : (row.line_count > 1 && !rawSummary ? `+${row.line_count - 1} more` : '');
                    return (
                    <tr
                      key={row.purchase_id}
                      tabIndex={0}
                      onClick={() => void openDetail(row.purchase_id)}
                      onKeyDown={(event) => { if (event.key === 'Enter') void openDetail(row.purchase_id); }}
                    >
                      <td>{row.purchase_date}</td>
                      {canViewSupplier && <td>{row.supplier_name || '—'}</td>}
                      <td>
                        <div className="purchase-items-cell">
                          <b className="purchase-items-primary">{primaryText}</b>
                          {row.first_item_code && <span className="purchase-result-code">{row.first_item_code}</span>}
                          {moreLabel && <span className="purchase-items-more">{moreLabel}</span>}
                        </div>
                        {row.serial_numbers && row.serial_numbers.length > 0 && (
                          <div className="purchase-serial-list" title={row.serial_numbers.join(', ')}>
                            {row.serial_numbers.slice(0, 3).map(serial => (
                              <span key={serial} className="purchase-serial-badge">{serial}</span>
                            ))}
                            {row.serial_numbers.length > 3 && (
                              <span className="purchase-serial-badge purchase-serial-badge--more">+{row.serial_numbers.length - 3} more</span>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="num">{row.line_count} · {formatQty(row.total_quantity)} qty</td>
                      {isAdmin && <td className="num">{row.total_cost == null ? '—' : `Rs. ${money(row.total_cost)}`}</td>}
                      <td>{statusBadge(row)}</td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {detail && (
        <Modal
          role="dialog"
          ariaModal
          ariaLabel={`Purchase ${detail.purchase_date}`}
          onBackdropClick={() => setDetail(null)}
        >
          <div
            className="modal-card purchase-detail-modal"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-header">
              <h3 id="purchase-detail-title">Purchase · {detail.purchase_date}</h3>
              <button type="button" className="modal-close" onClick={() => setDetail(null)} aria-label="Close"><Icon name="close-x" size={18} /></button>
            </div>
            <div className="modal-body">
              <div className="purchase-detail-meta">
                {canViewSupplier && <span><small>Supplier</small><b>{detail.supplier_name || 'Not provided'}</b></span>}
                <span><small>Invoice ref</small><b>{detail.reference_no || '—'}</b></span>
                <span><small>Recorded by</small><b>{detail.created_by || '—'}</b></span>
                <span><small>Status</small>{statusBadge(detail)}</span>
                {isAdmin && <span><small>Total</small><b>{detail.total_cost == null ? '—' : `Rs. ${money(detail.total_cost)}`}</b></span>}
              </div>
              {detail.notes && <p className="muted">{detail.notes}</p>}

              <div className="data-table-wrap">
                <table className="data-table data-table--compact data-table--wide">
                  <thead>
                    <tr>
                      <th>Item</th>
                      <th className="num">Qty</th>
                      {isAdmin && <th className="num">Unit cost</th>}
                      {isAdmin && <th className="num">Line total</th>}
                      {isAdmin && <th className="actions">Actions</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {detail.lines.map(line => (
                      <tr key={line.purchase_line_id}>
                        <td>
                          <div><b>{line.item_code}</b> · {line.item_description}</div>
                          {line.serial_numbers && line.serial_numbers.length > 0 && (
                            <div className="purchase-serial-list" aria-label={`Serial numbers for ${line.item_code}`}>
                              <span className="purchase-serial-label">IMEI / Serial:</span>
                              {line.serial_numbers.map(serial => (
                                <span key={serial} className="purchase-serial-badge">{serial}</span>
                              ))}
                            </div>
                          )}
                        </td>
                        <td className="num">{formatQty(line.quantity)}</td>
                        {isAdmin && (
                          <td className="num">
                            {line.unit_cost == null ? (
                              <div className="purchase-cost-entry">
                                <input
                                  {...moneyInputProps(costDrafts[line.purchase_line_id] || '', (value) => setCostDrafts(prev => ({ ...prev, [line.purchase_line_id]: value })))}
                                  placeholder="Buy cost"
                                  aria-label={`Buy cost for ${line.item_code}`}
                                />
                                <button type="button" className="btn-primary btn-sm" disabled={costBusy === line.purchase_line_id} onClick={() => void enterCost(line)}>
                                  {costBusy === line.purchase_line_id ? 'Saving…' : 'Enter Cost'}
                                </button>
                              </div>
                            ) : `Rs. ${money(line.unit_cost)}`}
                          </td>
                        )}
                        {isAdmin && <td className="num">{line.line_total == null ? '—' : `Rs. ${money(line.line_total)}`}</td>}
                        {isAdmin && (
                          <td className="actions">
                            <div className="button-row purchase-row-actions">
                              <button type="button" className="btn-secondary btn-sm" disabled={line.unit_cost == null} onClick={() => openCorrection('cost', { purchaseId: detail.purchase_id, purchaseVersion: detail.version, lineId: line.purchase_line_id, lineVersion: line.version, initial: String(line.unit_cost ?? ''), title: `Correct cost · ${line.item_code}` })}>Cost</button>
                              <button type="button" className="btn-secondary btn-sm" onClick={() => openCorrection('quantity', { purchaseId: detail.purchase_id, purchaseVersion: detail.version, lineId: line.purchase_line_id, lineVersion: line.version, initial: String(line.quantity), title: `Correct quantity · ${line.item_code}` })}>Qty</button>
                              <button type="button" className="btn-secondary btn-sm" onClick={() => openCorrection('date', { purchaseId: detail.purchase_id, purchaseVersion: detail.version, lineId: line.purchase_line_id, lineVersion: line.version, initial: line.line_date, title: `Correct date · ${line.item_code}` })}>Date</button>
                            </div>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {isAdmin && (
                <div className="button-row purchase-detail-admin">
                  <button type="button" className="btn-secondary btn-sm" onClick={() => openCorrection('purchase_date', { purchaseId: detail.purchase_id, purchaseVersion: detail.version, initial: detail.purchase_date, title: 'Correct purchase date' })}>Correct purchase date</button>
                  <button type="button" className="btn-secondary btn-sm" onClick={() => openCorrection('reference', { purchaseId: detail.purchase_id, purchaseVersion: detail.version, initial: detail.reference_no ?? '', title: 'Correct invoice reference' })}>Correct reference</button>
                  <button type="button" className="btn-secondary btn-sm" onClick={() => openCorrection('supplier', { purchaseId: detail.purchase_id, purchaseVersion: detail.version, initial: detail.supplier_id ?? '', title: 'Assign supplier' })}>Assign supplier</button>
                </div>
              )}
            </div>
            <div className="modal-actions">
              <button type="button" className="btn-ghost btn-md" onClick={() => setDetail(null)}>Close</button>
            </div>
          </div>
        </Modal>
      )}

      {detailLoading && (
        <div className="loading-overlay" aria-live="polite">
          <div style={{ display: 'grid', placeItems: 'center', gap: 8 }}>
            <span className="spinner spinner-lg" />
            <span style={{ fontSize: 'var(--text-sm)', color: 'var(--muted)' }}>Loading purchase…</span>
          </div>
        </div>
      )}

      {correction && (
        <Modal
          role="dialog"
          ariaModal
          ariaLabel={correction.title}
          onBackdropClick={() => { if (!savingCorrection) setCorrection(null); }}
        >
          <div
            className="modal-card"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-header">
              <h3 id="purchase-correction-title">{correction.title}</h3>
              <button type="button" className="modal-close" onClick={() => setCorrection(null)} aria-label="Close" disabled={savingCorrection}><Icon name="close-x" size={18} /></button>
            </div>
            <div className="modal-body">
              {correction.field === 'supplier' ? (
                <label className="wide-field">Supplier
                  <select value={correctionValue} onChange={(event) => setCorrectionValue(event.target.value)}>
                    <option value="">Clear supplier</option>
                    {suppliers.map(supplier => <option key={supplier.supplier_id} value={supplier.supplier_id}>{supplier.name}</option>)}
                  </select>
                </label>
              ) : correction.field === 'date' || correction.field === 'purchase_date' ? (
                <label className="wide-field">Date<input type="date" value={correctionValue} onChange={(event) => setCorrectionValue(event.target.value)} /></label>
              ) : correction.field === 'quantity' ? (
                <label className="wide-field">Quantity<input {...intInputProps(correctionValue, setCorrectionValue, 1)} /></label>
              ) : correction.field === 'cost' ? (
                <label className="wide-field">Unit cost<input {...moneyInputProps(correctionValue, setCorrectionValue)} /></label>
              ) : (
                <label className="wide-field">Reference<input value={correctionValue} maxLength={100} onChange={(event) => setCorrectionValue(event.target.value)} /></label>
              )}
              <label className="wide-field">Reason<textarea value={correctionReason} onChange={(event) => { setCorrectionReason(event.target.value); setCorrectionError(''); setCorrectionSuccess(''); }} placeholder="Why is this correction required?" /></label>
              <label className="wide-field">Admin password (required to re-authenticate this audited correction)<input type="password" value={adminPassword} onChange={(event) => { setAdminPassword(event.target.value); setCorrectionError(''); setCorrectionSuccess(''); }} placeholder="Enter your Admin account password" autoComplete="current-password" /></label>
              {correctionError && (
                <p className="form-error" role="alert">{correctionError}</p>
              )}
              {correctionSuccess && (
                <p className="form-success" role="status">{correctionSuccess}</p>
              )}
            </div>
            <div className="modal-actions">
              <button type="button" className="btn-ghost btn-md" onClick={() => setCorrection(null)} disabled={savingCorrection}>{correctionSuccess ? 'Close' : 'Cancel'}</button>
              {!correctionSuccess && (
                <button type="button" className="btn-primary btn-md" disabled={savingCorrection} onClick={() => void applyCorrection()}>{savingCorrection ? 'Applying…' : 'Apply audited correction'}</button>
              )}
            </div>
          </div>
        </Modal>
      )}

      {heldOpen && canHoldPurchase && (
        <HeldBillsPanel
          holdType="PURCHASE"
          isAdmin={isAdmin}
          currentHasItems={lines.length > 0 || reference.trim() !== '' || notes.trim() !== '' || supplierId !== '' || date !== today()}
          replaceMessage="Current purchase entry will be replaced. Continue?"
          onClose={() => setHeldOpen(false)}
          onResumed={applyPurchaseHold}
          onError={onError}
          onChanged={(delta) => {
            if (typeof delta === 'number') setHeldCount(c => Math.max(0, c + delta));
          }}
        />
      )}

      {supplierModalOpen && (
        <Modal
          role="dialog"
          ariaModal
          ariaLabel="New supplier"
          onBackdropClick={() => { if (!supplierSaving) setSupplierModalOpen(false); }}
        >
          <div
            className="modal-card"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-header">
              <h3 id="quick-supplier-title">New supplier</h3>
              <button type="button" className="modal-close" onClick={() => setSupplierModalOpen(false)} aria-label="Close" disabled={supplierSaving}><Icon name="close-x" size={18} /></button>
            </div>
            <div className="modal-body">
              {supplierFormError && (
                <div className="modal-error-banner" role="alert">
                  <div className="modal-error-banner-title"><Icon name="warning-triangle" size={16} /> Could not add supplier</div>
                  <div>{supplierFormError}</div>
                </div>
              )}
              <label className="wide-field">Name *
                <input
                  value={supplierForm.name}
                  onChange={(event) => { setSupplierForm(prev => ({ ...prev, name: event.target.value })); setSupplierFormError(''); }}
                  maxLength={180}
                  placeholder="Supplier name"
                  aria-label="Supplier name"
                  autoFocus
                />
              </label>
              <label className="wide-field">Phone
                <input
                  value={supplierForm.contact_no}
                  onChange={(event) => setSupplierForm(prev => ({ ...prev, contact_no: event.target.value }))}
                  maxLength={50}
                  placeholder="Contact number (optional)"
                  aria-label="Supplier phone"
                />
              </label>
              <label className="wide-field">Address
                <textarea
                  value={supplierForm.address}
                  onChange={(event) => setSupplierForm(prev => ({ ...prev, address: event.target.value }))}
                  maxLength={500}
                  rows={3}
                  placeholder="Address (optional)"
                  aria-label="Supplier address"
                />
              </label>
              <p className="muted" style={{ margin: 0, fontSize: 'var(--text-xs)' }}>The new supplier is selected for this purchase. Supplier payment is not part of purchase entry.</p>
            </div>
            <div className="modal-actions">
              <button type="button" className="btn-ghost btn-md" onClick={() => setSupplierModalOpen(false)} disabled={supplierSaving}>Cancel</button>
              <button type="button" className="btn-primary btn-md" disabled={supplierSaving || !supplierForm.name.trim()} onClick={() => void saveSupplier()}>
                {supplierSaving ? 'Adding…' : 'Add supplier'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}
