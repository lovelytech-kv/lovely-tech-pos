import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api/client';
import { Icon } from '../../components/Icon';
import { formatQty, money } from '../../services/money';
import { moneyInputProps, intInputProps } from '../../utils/numberInput';
import { escapeHtml } from '../../utils/escapeHtml';
import { formatPhoneDisplay } from '../../utils/phone';
import { todayLocal } from '../../utils/date';
import { useModal } from '../../ui/modals';
import { Modal } from '../../ui/Modal';
import { toast } from '../../ui/toast';
import { printHtml } from '../../lib/printHtml';
import { notifyCashChanged } from '../../lib/cashEvents';
import { UnitPickerModal, type AvailableUnit } from '../../components/UnitPickerModal';
import { QuickRepairModal } from './QuickRepairModal';
import { RepairForm } from './RepairForm';
import { RepairHistory } from './RepairHistory';

export type RepairRow = {
  repair_id: string;
  repair_no: string;
  repair_invoice_ref?: string | null;
  status: string;
  device_brand?: string | null;
  model?: string | null;
  device_imei?: string | null;
  customer_id?: string | null;
  customer_name?: string | null;
  contact_no?: string | null;
  contact_no_normalized?: string | null;
  reported_fault?: string | null;
  date_in?: string | null;
  hand_over_date?: string | null;
  customer_notified_at?: string | null;
  return_reason?: string | null;
  description_amount?: string | null;
  warranty_period?: string | null;
  labour_amount?: string | number | null;
  discount_amount?: string | number | null;
  total_amount?: string | number | null;
  final_amount?: string | number | null;
  outstanding?: string | number | null;
  advance_paid?: string | number | null;
  is_quick_repair?: boolean;
  quick_service_name?: string | null;
  quick_service_type?: string | null;
  version?: number;
};

type RepairTimelineEvent = {
  type: string;
  timestamp: string;
  title: string;
  detail?: string | null;
};

type RepairDetail = RepairRow & {
  version: number;
  given_accessories?: string | null;
  special_note?: string | null;
  reported_fault?: string | null;
  estimated_amount?: string | number | null;
  labour_amount?: string | number | null;
  discount_amount?: string | number | null;
  warranty_period?: string | null;
  repair_invoice_ref?: string | null;
  description_amount?: string | null;
  hand_over_date?: string | null;
  parts: RepairPart[];
  payments: RepairPayment[];
};

type RepairPart = {
  id: string;
  item_id: string;
  item_code?: string | null;
  description?: string | null;
  quantity: string | number;
  charge_amount: string | number;
  fifo_cost: string | number | null;
  status: string;
  notes?: string | null;
  serialized_unit_id?: string | null;
  serial_number?: string | null;
};

type RepairPayment = {
  id: string;
  method: string;
  amount: string | number;
  payment_datetime?: string | null;
  reference?: string | null;
  proof_no?: string | null;
  payment_type: string;
  reversal_of_id?: string | null;
};

type PaginatedRepairs = {
  items: RepairRow[];
  total: number;
  limit: number;
  offset: number;
  has_more: boolean;
};

function partTrackingMethod(item?: { tracking_method?: string | null; is_serialized?: boolean } | null): 'QUANTITY_FIFO' | 'IMEI' | 'INDIVIDUAL_UNIT' {
  const method = String(item?.tracking_method || '').trim().toUpperCase();
  if (method === 'QUANTITY_FIFO' || method === 'INDIVIDUAL_UNIT' || method === 'IMEI') return method;
  return item?.is_serialized ? 'IMEI' : 'QUANTITY_FIFO';
}

type Props = {
  isAdmin: boolean;
  onError: (message: string) => void;
  refreshKey?: number;
  selectedRepairId?: string;
  onAutoOpenHandled?: () => void;
  onRepairCreated?: (created: { repair_id?: string; repair_no?: string }) => void;
};

const PAGE_SIZE = 50;

const WARRANTY_PRESETS = [
  'NONE',
  'CHECKING ONLY',
  '30 DAYS',
  '90 DAYS',
  '6 MONTHS',
  '1 YEAR',
  'CUSTOM',
] as const;

const WARRANTY_REGEX = /^\d+\s*(DAY|DAYS|MONTH|MONTHS|YEAR|YEARS)$/i;

const STATUS_FLOW: Record<string, string[]> = {
  RECEIVED: ['CHECKING', 'WAITING FOR CUSTOMER', 'WAITING FOR PART', 'REPAIRING'],
  CHECKING: ['WAITING FOR CUSTOMER', 'WAITING FOR PART', 'REPAIRING'],
  'WAITING FOR CUSTOMER': ['CHECKING', 'WAITING FOR PART', 'REPAIRING'],
  'WAITING FOR PART': ['CHECKING', 'WAITING FOR CUSTOMER', 'REPAIRING'],
  REPAIRING: ['WAITING FOR CUSTOMER', 'WAITING FOR PART'],
  READY: [],
};

const STATUS_TONE: Record<string, string> = {
  RECEIVED: 'status-info',
  CHECKING: 'status-warning',
  'WAITING FOR CUSTOMER': 'status-warning',
  'WAITING FOR PART': 'status-warning',
  REPAIRING: 'status-info',
  READY: 'status-success',
  DELIVERED: 'status-success',
  'RETURNED TO CUSTOMER': 'status-neutral',
  CANCELLED: 'status-danger',
};

function partCompatText(item: any): string {
  const parts: string[] = [];
  const brand = item?.brand_name || item?.brand || '';
  const model = item?.model_name || item?.model || '';
  const single = [brand, model].filter(Boolean).join(' ').trim();
  if (single) parts.push(single);
  if (Array.isArray(item?.item_compatibility) && item.item_compatibility.length > 0) {
    const pairs = item.item_compatibility
      .map((c: any) => [c?.brand_name, c?.model_name].filter(Boolean).join(' ').trim())
      .filter(Boolean);
    if (pairs.length) parts.push(`Compat: ${pairs.join(', ')}`);
  }
  return parts.length ? ` · ${parts.join(' | ')}` : '';
}

function statusLabel(status: string): string {
  const value = String(status || '').trim();
  if (!value) return 'Unknown';
  return value
    .toLowerCase()
    .split(/[\s_]+/)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function canMarkReady(status: string): boolean {
  return !['READY', 'DELIVERED', 'RETURNED TO CUSTOMER', 'CANCELLED'].includes(String(status || '').toUpperCase());
}

function formatDate(value?: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString();
}

function formatDateTime(value?: string | null) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

export function jobSheetHTML(row: RepairRow | RepairDetail): string {
  const jobNo = escapeHtml(row.repair_no || '—');
  const invRef = row.repair_invoice_ref ? escapeHtml(row.repair_invoice_ref) : '';
  const customer = escapeHtml(row.customer_name || 'Walk-in customer');
  const formattedPhone = formatPhoneDisplay(row.contact_no, row.contact_no_normalized);
  const contact = escapeHtml(formattedPhone || '—');
  const device = escapeHtml(
    [row.device_brand, row.model].filter(Boolean).join(' ') || 'Device not specified',
  );
  const detail = row as RepairDetail;
  const fault = escapeHtml(detail.reported_fault || '—');
  const accessories = escapeHtml(detail.given_accessories || '—');
  const note = escapeHtml(detail.special_note || '—');
  const imeiField = detail.device_imei
    ? `<div class="field"><span>IMEI / Serial</span><b>${escapeHtml(detail.device_imei)}</b></div>`
    : '';
  const invField = invRef
    ? `<div class="field"><span>Invoice Ref</span><b>${invRef}</b></div>`
    : '';
  const warrantyField = detail.warranty_period && detail.warranty_period.toUpperCase() !== 'NONE'
    ? `<div class="field"><span>Warranty</span><b>${escapeHtml(detail.warranty_period)}</b></div>`
    : '';
  const discountNum = Number(row.discount_amount ?? 0);
  const discountTile = discountNum > 0
    ? `<div><span class="field"><span>Discount</span><b>- Rs. ${escapeHtml(money(row.discount_amount))}</b></span></div>`
    : '';
  return `<!DOCTYPE html><html><head><meta charset="utf-8"/><title>Job Sheet ${jobNo}</title>
  <link rel="icon" href="data:," />
  <style>
    *{box-sizing:border-box}
    body{font-family:Arial,Helvetica,sans-serif;color:#111;padding:28px;font-size:13px}
    h1{font-size:20px;margin:0 0 2px;letter-spacing:-.02em}
    .sub{color:#666;font-size:11px;margin-bottom:18px}
    .box{border:1px solid #222;border-radius:10px;padding:14px;margin-bottom:14px}
    .grid{display:grid;grid-template-columns:1fr 1fr;gap:10px 22px}
    .field{display:flex;flex-direction:column;gap:2px}
    .field span{font-size:9px;letter-spacing:.08em;text-transform:uppercase;color:#666}
    .field b{font-size:13px}
    .amounts{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}
    .amounts div{border:1px solid #ccc;border-radius:8px;padding:9px}
    .sign{display:flex;justify-content:space-between;gap:40px;margin-top:46px}
    .sign div{flex:1;border-top:1px solid #111;padding-top:6px;font-size:10px;text-align:center;color:#444}
    .foot{margin-top:22px;font-size:10px;color:#777;text-align:center}
    @media print{body{padding:10px}.box{break-inside:avoid}}
  </style></head><body>
  <h1>Repair Job Sheet</h1>
  <div class="sub">Job No <b>${jobNo}</b>${invRef ? ` · Invoice <b>${invRef}</b>` : ''} · Date In ${escapeHtml(formatDate(row.date_in))} · Status ${escapeHtml(statusLabel(row.status))}</div>
  <div class="box"><div class="grid">
    <div class="field"><span>Customer</span><b>${customer}</b></div>
    <div class="field"><span>Contact</span><b>${contact}</b></div>
    <div class="field"><span>Device</span><b>${device}</b></div>
    ${invField}
    ${imeiField}
    ${warrantyField}
    <div class="field"><span>Reported Fault</span><b>${fault}</b></div>
    <div class="field"><span>Accessories</span><b>${accessories}</b></div>
    <div class="field"><span>Special Note</span><b>${note}</b></div>
  </div></div>
  <div class="amounts">
    <div><span class="field"><span>Estimate</span><b>Rs. ${escapeHtml(money(detail.estimated_amount ?? row.total_amount))}</b></span></div>
    ${discountTile}
    <div><span class="field"><span>Final</span><b>Rs. ${escapeHtml(money(row.final_amount))}</b></span></div>
    <div><span class="field"><span>Outstanding</span><b>Rs. ${escapeHtml(money(row.outstanding))}</b></span></div>
  </div>
  <div class="sign"><div>Customer signature</div><div>Received by</div></div>
  <div class="foot">This job sheet is a service record. Keep it safe and present it when collecting the device.</div>
  </body></html>`;
}

export function RepairWorkspace({
  isAdmin,
  onError,
  refreshKey = 0,
  selectedRepairId,
  onAutoOpenHandled,
  onRepairCreated,
}: Props) {
  const [view, setView] = useState<'received' | 'history'>('received');
  const [historyRefreshKey, setHistoryRefreshKey] = useState(0);
  const [newRepairOpen, setNewRepairOpen] = useState(false);
  const [rows, setRows] = useState<RepairRow[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [offset, setOffset] = useState(0);
  const [selectedId, setSelectedId] = useState('');
  const [detail, setDetail] = useState<RepairDetail | null>(null);
  const [timeline, setTimeline] = useState<RepairTimelineEvent[]>([]);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [loading, setLoading] = useState(false);
  const [quickBusy, setQuickBusy] = useState('');
  const [quickRepairOpen, setQuickRepairOpen] = useState(false);
  const searchMountedRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const handledAutoOpenIdRef = useRef('');
  const modal = useModal();

  async function loadRows(keepSelection = true, options?: { append?: boolean; nextOffset?: number; q?: string; status?: string }) {
    const searchTerm = (options?.q !== undefined ? options.q : query).trim();
    const filterVal = options?.status !== undefined ? options.status : statusFilter;
    const nextOffset = options?.nextOffset ?? 0;
    const append = Boolean(options?.append);

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      setLoading(true);
      const isSimpleDefault = !searchTerm && filterVal === 'ALL' && nextOffset === 0 && !append;
      let result: RepairRow[] | PaginatedRepairs;
      if (isSimpleDefault) {
        result = await api<RepairRow[] | PaginatedRepairs>('/repairs', { signal: controller.signal });
      } else {
        const params = new URLSearchParams({
          paginated: 'true',
          limit: String(PAGE_SIZE),
          offset: String(nextOffset),
        });
        if (filterVal === 'ALL') {
          params.set('scope', 'active');
        } else if (filterVal === 'ALL_WITH_HISTORY') {
          params.set('scope', 'all');
        } else {
          params.set('status', filterVal);
        }
        if (searchTerm) params.set('q', searchTerm);
        result = await api<RepairRow[] | PaginatedRepairs>(`/repairs?${params.toString()}`, { signal: controller.signal });
      }
      if (controller.signal.aborted) return;

      let items: RepairRow[] = [];
      let nextTotal = 0;
      let nextHasMore = false;
      if (Array.isArray(result)) {
        items = filterVal === 'ALL' && !searchTerm
          ? result.filter((r) => !['DELIVERED', 'CANCELLED'].includes(String(r.status || '').toUpperCase()))
          : result;
        if (items.length === 0 && result.length > 0) items = result;
        nextTotal = items.length;
        nextHasMore = false;
      } else if (result && Array.isArray(result.items)) {
        items = result.items;
        nextTotal = Number(result.total ?? items.length);
        nextHasMore = Boolean(result.has_more);
      }

      setRows((prev) => (append ? [...prev, ...items] : items));
      setTotal(nextTotal);
      setHasMore(nextHasMore);
      setOffset(nextOffset + items.length);

      if (keepSelection && selectedId) {
        const selected = items.find((row) => row.repair_id === selectedId);
        if (selected || append) {
          await loadDetail(selectedId, false);
        }
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      onError((error as Error).message);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  async function loadDetail(repairId: string, updateSelection = true) {
    try {
      const [result, tl] = await Promise.all([
        api<RepairDetail>(`/repairs/${encodeURIComponent(repairId)}`),
        api<RepairTimelineEvent[]>(`/repairs/${encodeURIComponent(repairId)}/timeline`).catch(() => [] as RepairTimelineEvent[]),
      ]);
      setDetail(result);
      setTimeline(Array.isArray(tl) ? tl : []);
      if (updateSelection) setSelectedId(repairId);
    } catch (error) {
      onError((error as Error).message);
    }
  }

  useEffect(() => {
    void loadRows(false);
    return () => {
      abortRef.current?.abort();
      setDetail(null);
      setTimeline([]);
      setSelectedId('');
    };
  }, []);

  useEffect(() => {
    if (!searchMountedRef.current) {
      searchMountedRef.current = true;
      return;
    }
    const timer = window.setTimeout(() => {
      void loadRows(true, { q: query, status: statusFilter, nextOffset: 0, append: false });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [query, statusFilter]);

  function closeDrawer() {
    setDetail(null);
    setTimeline([]);
    setSelectedId('');
  }

  useEffect(() => {
    if (!detail) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Escape') return;
      // Leave nested dialogs (UnitPickerModal, confirm/prompt) to close first.
      if (document.querySelectorAll('[role="dialog"]').length > 1) return;
      closeDrawer();
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [detail]);

  useEffect(() => {
    if (refreshKey > 0) {
      void loadRows(true, { q: query, status: statusFilter, nextOffset: 0, append: false }).then(() => {
        if (selectedRepairId && handledAutoOpenIdRef.current !== selectedRepairId) {
          handledAutoOpenIdRef.current = selectedRepairId;
          void loadDetail(selectedRepairId, true);
          onAutoOpenHandled?.();
        }
      });
    }
  }, [refreshKey, selectedRepairId]);

  const visibleRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter((row) => {
      const statusMatch =
        statusFilter === 'ALL' || statusFilter === 'ALL_WITH_HISTORY' || row.status === statusFilter;
      if (!statusMatch) return false;
      if (!q) return true;
      return [
        row.repair_no,
        row.repair_invoice_ref,
        row.device_brand,
        row.model,
        row.device_imei,
        row.customer_name,
        row.contact_no,
        formatPhoneDisplay(row.contact_no, row.contact_no_normalized),
        row.status,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(q);
    });
  }, [rows, query, statusFilter]);

  async function action(
    path: string,
    body?: Record<string, unknown>,
    queryString = '',
  ) {
    try {
      await api(path + queryString, {
        method: 'POST',
        body: JSON.stringify(body ?? {}),
      });
      if (selectedId) await loadDetail(selectedId, false);
      await loadRows(true, { q: query, status: statusFilter, nextOffset: 0, append: false });
      return true;
    } catch (error) {
      onError((error as Error).message);
      return false;
    }
  }

  async function changeStatus(nextStatus: string) {
    if (!detail) return;
    await action(`/repairs/${detail.repair_id}/status`, {
      status: nextStatus,
      version: detail.version,
    });
  }

  async function markReady(row: RepairRow) {
    if (quickBusy) return;
    try {
      setQuickBusy(row.repair_id);
      const current = await api<RepairDetail>(`/repairs/${encodeURIComponent(row.repair_id)}`);
      await api(`/repairs/${encodeURIComponent(row.repair_id)}/status`, {
        method: 'POST',
        body: JSON.stringify({ status: 'READY', version: current.version }),
      });
      await loadRows(true, { q: query, status: statusFilter, nextOffset: 0, append: false });
      if (selectedId === row.repair_id) await loadDetail(row.repair_id, false);
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setQuickBusy('');
    }
  }

  async function printJobSheet(row: RepairRow) {
    let data: RepairRow | RepairDetail = row;
    try {
      data = await api<RepairDetail>(`/repairs/${encodeURIComponent(row.repair_id)}`);
    } catch {
      // Fallback to list row
    }
    await printHtml(jobSheetHTML(data), { onError });
  }

  async function markNotified() {
    if (!detail) return;
    const ok = await action(`/repairs/${detail.repair_id}/notify`, {}, `?version=${encodeURIComponent(detail.version)}`);
    if (ok) toast.success('Customer notification recorded');
  }

  async function markUnrepairable() {
    if (!detail) return;
    const reason = await modal.prompt({
      title: 'Return / Unrepairable',
      message: 'Enter why the device could not be repaired. Unused parts will be restored to stock and final amount set to 0.',
      placeholder: 'e.g. Motherboard IC damaged beyond repair',
      confirmText: 'Mark Returned',
    });
    if (!reason?.trim()) return;
    const ok = await action(`/repairs/${detail.repair_id}/unrepairable`, {
      version: detail.version,
      reason: reason.trim(),
    });
    if (ok) toast.success('Marked as Returned (Unrepairable)');
  }

  async function cancel() {
    if (!detail) return;
    const reason = await modal.prompt({
      title: 'Cancel Repair',
      message: 'Enter the cancellation reason',
      placeholder: 'Reason',
      confirmText: 'Cancel Repair',
    });
    if (!reason?.trim()) return;
    await action(`/repairs/${detail.repair_id}/cancel`, {
      version: detail.version,
      reason: reason.trim(),
    });
  }

  const kpiStats = useMemo(() => {
    let checkingOrWaiting = 0;
    let repairing = 0;
    let ready = 0;
    let totalDue = 0;
    for (const r of rows) {
      const s = String(r.status || '').toUpperCase();
      if (s === 'CHECKING' || s === 'WAITING FOR CUSTOMER' || s === 'WAITING FOR PART') {
        checkingOrWaiting += 1;
      } else if (s === 'REPAIRING') {
        repairing += 1;
      } else if (s === 'READY') {
        ready += 1;
      }
      const out = Number(r.outstanding ?? 0);
      if (Number.isFinite(out) && out > 0 && s !== 'CANCELLED' && s !== 'RETURNED TO CUSTOMER') {
        totalDue += out;
      }
    }
    return { active: rows.length, checkingOrWaiting, repairing, ready, totalDue };
  }, [rows]);

  return (
    <section className="repairs-workspace-root">
      <div className="glass panel repairs-shell">
        <div className="rp-header rp-service-header">
          <div className="rp-header-text">
            <span className="rp-eyebrow">SERVICE DESK</span>
            <h2>Repairs</h2>
            <p className="muted">
              Intake new repair jobs, record quick walk-in services, track workshop progress, and browse Repair History.
            </p>
          </div>
          <div className="repairs-head-actions">
            <button
              type="button"
              className="btn-secondary btn-md rp-action-btn"
              onClick={() => setQuickRepairOpen(true)}
            >
              <Icon name="wrench" size={15} /> Quick Repair
            </button>
            <button
              type="button"
              className="btn-primary btn-md rp-action-btn"
              onClick={() => setNewRepairOpen(true)}
            >
              <Icon name="plus" size={15} /> New Repair Job
            </button>
            <button
              type="button"
              className="btn-secondary btn-sm"
              disabled={loading}
              onClick={() => {
                if (view === 'received') {
                  void loadRows(true, { q: query, status: statusFilter, nextOffset: 0, append: false });
                } else {
                  setHistoryRefreshKey((k) => k + 1);
                }
              }}
            >
              <Icon name="refresh" size={14} />
              <span>{loading ? 'Refreshing…' : 'Refresh'}</span>
            </button>
          </div>
        </div>

        <div className="rp-view-tabs" role="tablist" aria-label="Repairs views">
          <button
            type="button"
            role="tab"
            aria-selected={view === 'received'}
            className={`stock-subtab${view === 'received' ? ' active' : ''}`}
            onClick={() => setView('received')}
          >
            Received Devices
            <span className="rp-tab-count">{rows.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === 'history'}
            className={`stock-subtab${view === 'history' ? ' active' : ''}`}
            onClick={() => setView('history')}
          >
            Repair History
          </button>
        </div>

        {view === 'received' && (
          <>
            <div className="rp-service-kpis">
              <div className="rp-kpi-tile"><span>Active Jobs</span><b>{kpiStats.active}</b></div>
              <div className="rp-kpi-tile"><span>Checking / Waiting</span><b>{kpiStats.checkingOrWaiting}</b></div>
              <div className="rp-kpi-tile"><span>Repairing</span><b>{kpiStats.repairing}</b></div>
              <div className="rp-kpi-tile is-clear"><span>Ready for Handover</span><b>{kpiStats.ready}</b></div>
              <div className={`rp-kpi-tile${kpiStats.totalDue > 0 ? ' is-due' : ' is-clear'}`}>
                <span>Total Outstanding</span>
                <b>Rs. {money(kpiStats.totalDue.toFixed(2))}</b>
              </div>
            </div>

            <div className="rp-subhead-row">
              <h3>Repair jobs</h3>
              <span className="rp-count-pill">{visibleRows.length} job{visibleRows.length === 1 ? '' : 's'}</span>
            </div>

            <div className="repairs-toolbar">
              <div className="rp-search-wrap">
                <Icon name="search" size={16} className="rp-search-icon" />
                <input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Search invoice ref, repair no, customer, phone, brand, model, IMEI..."
                  aria-label="Search repair jobs"
                />
              </div>

              <select
                value={statusFilter}
                onChange={(event) => setStatusFilter(event.target.value)}
                aria-label="Filter repair status"
              >
                <option value="ALL">Active jobs</option>
                <option value="RECEIVED">Received</option>
                <option value="CHECKING">Checking</option>
                <option value="WAITING FOR CUSTOMER">Waiting for Customer</option>
                <option value="WAITING FOR PART">Waiting for Part</option>
                <option value="REPAIRING">Repairing</option>
                <option value="READY">Ready for Handover</option>
                <option value="RETURNED TO CUSTOMER">Returned / Unrepairable</option>
                <option value="ALL_WITH_HISTORY">Include Archive</option>
              </select>

              {(query.trim() || statusFilter !== 'ALL') && (
                <button
                  type="button"
                  className="btn-ghost btn-sm"
                  onClick={() => {
                    setQuery('');
                    setStatusFilter('ALL');
                  }}
                >
                  Clear
                </button>
              )}
            </div>

            <div className="repairs-list-full" aria-label="Repair job list">
              {visibleRows.length === 0 && !loading && (
                <div className="rp-empty-card">
                  <span className="rp-empty-icon" aria-hidden="true">
                    <Icon name="empty-search" size={24} />
                  </span>
                  <b>No repair jobs found</b>
                  <span className="muted">Try a different search/filter, or click &ldquo;New Repair Job&rdquo; to receive a device.</span>
                </div>
              )}

              {visibleRows.map((row) => {
                const status = String(row.status || '').toUpperCase();
                const isSelected = selectedId === row.repair_id;
                const phoneDisplay = formatPhoneDisplay(row.contact_no, row.contact_no_normalized);
                const outstandingNum = Number(row.outstanding ?? 0);
                return (
                  <article
                    className={`rp-card${isSelected ? ' selected glass-selected' : ''}`}
                    key={row.repair_id}
                  >
                    <button
                      type="button"
                      className="rp-card-main"
                      onClick={() => void loadDetail(row.repair_id)}
                    >
                      <span className="rp-card-top">
                        <span className="rp-card-id-group">
                          <span className="rp-job-no">{row.repair_no}</span>
                          {row.repair_invoice_ref && (
                            <span className="rp-inv-badge">{row.repair_invoice_ref}</span>
                          )}
                          {row.is_quick_repair && (
                            <span className="status-badge status-info">Quick</span>
                          )}
                        </span>
                        <span className={`status-badge ${STATUS_TONE[status] ?? 'status-info'}`}>
                          {statusLabel(status)}
                        </span>
                      </span>
                      <span className="rp-customer">
                        <b>{row.customer_name || 'Walk-in customer'}</b>
                        <small>{phoneDisplay || 'No contact number'}</small>
                      </span>
                      <span className="rp-device-row">
                        <span className="rp-device">
                          {[row.device_brand, row.model].filter(Boolean).join(' ') || 'Device not specified'}
                        </span>
                        {row.device_imei && (
                          <span className="rp-imei">IMEI: {row.device_imei}</span>
                        )}
                      </span>
                      {status === 'READY' && !row.customer_notified_at && (
                        <span className="rp-call-reminder">Call customer to collect</span>
                      )}
                      <span className="rp-card-meta">
                        <span>
                          <small>Date In</small>
                          <b>{formatDate(row.date_in)}</b>
                        </span>
                        {Number(row.discount_amount ?? 0) > 0 && (
                          <span>
                            <small>Discount</small>
                            <b className="rp-disc-tag">- Rs. {money(row.discount_amount)}</b>
                          </span>
                        )}
                        <span className="rp-card-outstanding">
                          <small>Outstanding</small>
                          <b className={outstandingNum > 0 ? 'rp-amount-due' : 'rp-amount-clear'}>
                            Rs. {money(row.outstanding)}
                          </b>
                        </span>
                      </span>
                    </button>
                    <div className="rp-card-actions">
                      {canMarkReady(status) && (
                        <button
                          type="button"
                          className="btn-secondary btn-sm"
                          disabled={quickBusy === row.repair_id}
                          onClick={() => void markReady(row)}
                        >
                          {quickBusy === row.repair_id ? 'Marking…' : 'Mark Ready'}
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn-ghost btn-sm"
                        onClick={() => void printJobSheet(row)}
                      >
                        Print Job Sheet
                      </button>
                    </div>
                  </article>
                );
              })}

              {hasMore && (
                <button
                  type="button"
                  className="btn-secondary btn-sm rp-load-more"
                  disabled={loading}
                  onClick={() => void loadRows(true, { q: query, status: statusFilter, nextOffset: offset, append: true })}
                >
                  {loading ? 'Loading…' : `Load more (${Math.max(0, total - rows.length)} remaining)`}
                </button>
              )}
            </div>
          </>
        )}

        {view === 'history' && (
          <RepairHistory isAdmin={isAdmin} onError={onError} embedded refreshKey={historyRefreshKey} />
        )}
      </div>

      {newRepairOpen && (
        <Modal
          role="dialog"
          ariaModal
          ariaLabel="New Repair Job"
          onBackdropClick={() => setNewRepairOpen(false)}
        >
          <div className="modal-card rp-new-job-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div>
                <span className="rp-eyebrow">DEVICE INTAKE</span>
                <h3>New Repair Job</h3>
              </div>
              <button
                type="button"
                className="modal-close"
                aria-label="Close new repair job"
                onClick={() => setNewRepairOpen(false)}
              >
                <Icon name="close-x" size={18} />
              </button>
            </div>
            <div className="modal-body rp-new-job-body">
              <RepairForm
                onError={onError}
                onCreated={(created) => {
                  setNewRepairOpen(false);
                  setView('received');
                  void loadRows(false, { q: query, status: statusFilter, nextOffset: 0, append: false }).then(() => {
                    if (created?.repair_id) {
                      handledAutoOpenIdRef.current = created.repair_id;
                      void loadDetail(created.repair_id, true);
                    }
                  });
                  onRepairCreated?.(created);
                }}
              />
            </div>
          </div>
        </Modal>
      )}

      {quickRepairOpen && (
        <QuickRepairModal
          onClose={() => setQuickRepairOpen(false)}
          onSaved={() => {
            setHistoryRefreshKey((k) => k + 1);
            void loadRows(true, { q: query, status: statusFilter, nextOffset: 0, append: false });
          }}
          onError={onError}
        />
      )}

      {detail && (
        <Modal
          overlayClassName="modal-overlay drawer-overlay"
          zIndex={9990}
          role="dialog"
          ariaModal
          ariaLabel={`Repair ${detail.repair_no}`}
          onBackdropClick={closeDrawer}
        >
          <div className="drawer-card rp-drawer-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div className="rp-detail-title-group">
                <div className="rp-detail-eyebrow-row">
                  <span className="rp-eyebrow">REPAIR {detail.repair_no}</span>
                  {detail.repair_invoice_ref && (
                    <span className="rp-inv-badge">{detail.repair_invoice_ref}</span>
                  )}
                  <span className="rp-version-tag">v{detail.version}</span>
                </div>
                <div className="rp-detail-name-row">
                  <h3>{[detail.device_brand, detail.model].filter(Boolean).join(' ') || 'Repair Job'}</h3>
                  <span className={`status-badge ${STATUS_TONE[detail.status] ?? 'status-info'}`}>
                    {statusLabel(detail.status)}
                  </span>
                </div>
                <p className="rp-detail-sub">
                  {detail.customer_name || 'Walk-in customer'} · {formatPhoneDisplay(detail.contact_no, detail.contact_no_normalized) || 'No contact number'}
                </p>
              </div>
              <div className="rp-detail-head-actions">
                <button
                  type="button"
                  className="btn-ghost btn-sm"
                  onClick={async () => {
                    await loadDetail(detail.repair_id, false);
                    await loadRows(true, { q: query, status: statusFilter, nextOffset: 0, append: false });
                  }}
                >
                  <Icon name="refresh" size={14} />
                  <span>Reload</span>
                </button>
                <button type="button" className="modal-close" aria-label="Close repair details" onClick={closeDrawer}>
                  <Icon name="close-x" size={16} />
                </button>
              </div>
            </div>

            <div className="modal-body rp-drawer-body">
              <RepairDetailPanel
                detail={detail}
                timeline={timeline}
                isAdmin={isAdmin}
                onError={onError}
                onReload={async () => {
                  await loadDetail(detail.repair_id, false);
                  await loadRows(true, { q: query, status: statusFilter, nextOffset: 0, append: false });
                }}
                onAction={action}
                onStatus={changeStatus}
                onNotify={markNotified}
                onUnrepairable={markUnrepairable}
                onPrint={() => void printJobSheet(detail)}
                onCancel={cancel}
              />
            </div>

            <div className="drawer-footer">
              <button type="button" className="btn-secondary btn-md" onClick={() => void printJobSheet(detail)}>
                Print Job Sheet
              </button>
              <button type="button" className="btn-ghost btn-md" onClick={closeDrawer}>
                Close
              </button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}

function RepairDetailPanel({
  detail,
  timeline,
  isAdmin,
  onError,
  onReload,
  onAction,
  onStatus,
  onNotify,
  onUnrepairable,
  onPrint,
  onCancel,
}: {
  detail: RepairDetail;
  timeline: RepairTimelineEvent[];
  isAdmin: boolean;
  onError: (message: string) => void;
  onReload: () => Promise<void>;
  onAction: (
    path: string,
    body?: Record<string, unknown>,
    queryString?: string,
  ) => Promise<boolean>;
  onStatus: (status: string) => Promise<void>;
  onNotify: () => Promise<void>;
  onUnrepairable: () => Promise<void>;
  onPrint: () => void;
  onCancel: () => Promise<void>;
}) {
  const [paymentAmount, setPaymentAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('CASH');
  const [paymentReference, setPaymentReference] = useState('');
  const [paymentKey, setPaymentKey] = useState(() => crypto.randomUUID());

  const [labourAmount, setLabourAmount] = useState(String(detail.labour_amount ?? '0'));
  const [discountAmount, setDiscountAmount] = useState(String(detail.discount_amount ?? '0'));
  const [finalOverride, setFinalOverride] = useState('');
  const [invoiceRef, setInvoiceRef] = useState(detail.repair_invoice_ref ?? '');
  const [descriptionAmount, setDescriptionAmount] = useState(detail.description_amount ?? '');
  const [completing, setCompleting] = useState(false);

  const [handoverDate, setHandoverDate] = useState(detail.hand_over_date || todayLocal());
  const [handoverAmount, setHandoverAmount] = useState('');
  const [handoverMethod, setHandoverMethod] = useState<'CASH' | 'CARD' | 'ONLINE'>('CASH');
  const [handoverWarrantyPreset, setHandoverWarrantyPreset] = useState<string>('NONE');
  const [handoverWarrantyCustom, setHandoverWarrantyCustom] = useState('');
  const [handoverKey, setHandoverKey] = useState(() => crypto.randomUUID());
  const [handoverBusy, setHandoverBusy] = useState(false);

  // Fix 9: advance refund on unrepairable handover
  const [refundAmount, setRefundAmount] = useState('0');
  const [refundMethod, setRefundMethod] = useState<'CASH' | 'CARD' | 'ONLINE'>('CASH');
  const [refundReference, setRefundReference] = useState('');

  const [partSearch, setPartSearch] = useState('');
  const [partItems, setPartItems] = useState<any[]>([]);
  const [partDropdownOpen, setPartDropdownOpen] = useState(false);
  const [partSearching, setPartSearching] = useState(false);
  const [partItemId, setPartItemId] = useState('');
  const [selectedPartSnapshot, setSelectedPartSnapshot] = useState<any>(null);
  const [partQuantity, setPartQuantity] = useState('1');
  const [partCharge, setPartCharge] = useState('0');
  const [partNote, setPartNote] = useState('');
  const [partUnit, setPartUnit] = useState<AvailableUnit | null>(null);
  const [unitPickerOpen, setUnitPickerOpen] = useState(false);
  const [partUnitOverride, setPartUnitOverride] = useState(false);
  const [partOverrideReason, setPartOverrideReason] = useState('');
  const [partInlineError, setPartInlineError] = useState('');
  const [warranty, setWarranty] = useState<any>(null);
  const [rwClaims, setRwClaims] = useState<any[]>([]);
  const [claimModalOpen, setClaimModalOpen] = useState(false);
  const [claimIssue, setClaimIssue] = useState('');
  const [claimPartId, setClaimPartId] = useState('');
  const [claimBusy, setClaimBusy] = useState(false);
  const partSearchAbortRef = useRef<AbortController | null>(null);
  const modal = useModal();

  const selectedPartItem = selectedPartSnapshot || partItems.find((item) => item.item_id === partItemId) || null;
  const selectedPartTracking = partTrackingMethod(selectedPartItem);
  const selectedPartIsImei = !!selectedPartItem && selectedPartTracking === 'IMEI';
  const selectedPartIsIndividual = !!selectedPartItem && selectedPartTracking === 'INDIVIDUAL_UNIT';

  const partsTotal = useMemo(
    () =>
      detail.parts
        .filter((p) => String(p.status || '').toUpperCase() === 'USED')
        .reduce((sum, p) => sum + Number(p.charge_amount || 0), 0),
    [detail.parts],
  );

  const autoFinalAmount = useMemo(() => {
    const labour = Number(labourAmount || 0);
    const discount = Number(discountAmount || 0);
    const safeLabour = Number.isFinite(labour) && labour >= 0 ? labour : 0;
    const safeDiscount = Number.isFinite(discount) && discount >= 0 ? discount : 0;
    return Math.max(0, partsTotal + safeLabour - safeDiscount).toFixed(2);
  }, [partsTotal, labourAmount, discountAmount]);

  const effectiveFinalAmount = finalOverride.trim() !== '' ? finalOverride.trim() : autoFinalAmount;

  useEffect(() => {
    const initLabour = Number(detail.labour_amount ?? 0);
    const initDiscount = Number(detail.discount_amount ?? 0);
    const initParts = detail.parts
      .filter((p) => String(p.status || '').toUpperCase() === 'USED')
      .reduce((sum, p) => sum + Number(p.charge_amount || 0), 0);
    const initAuto = Math.max(0, initParts + (Number.isFinite(initLabour) ? initLabour : 0) - (Number.isFinite(initDiscount) ? initDiscount : 0));
    const initFinal = detail.final_amount != null ? Number(detail.final_amount) : 0;
    setLabourAmount(String(detail.labour_amount ?? '0'));
    setDiscountAmount(String(detail.discount_amount ?? '0'));
    setFinalOverride(
      detail.final_amount != null && initFinal > 0 && Math.abs(initFinal - initAuto) > 0.005
        ? String(detail.final_amount)
        : '',
    );
    setInvoiceRef(detail.repair_invoice_ref ?? '');
    setDescriptionAmount(detail.description_amount ?? '');
    setHandoverDate(detail.hand_over_date || todayLocal());
    const out = Number(detail.outstanding ?? 0);
    setHandoverAmount(out > 0 ? out.toFixed(2) : '0');
    const advPaid = Number(detail.advance_paid ?? 0);
    setRefundAmount(advPaid > 0 ? advPaid.toFixed(2) : '0');
    setRefundMethod('CASH');
    setRefundReference('');
    setHandoverKey(crypto.randomUUID());
    const existingW = (detail.warranty_period || '').trim().toUpperCase();
    if (!existingW || existingW === 'NONE' || existingW === 'NO WARRANTY') {
      setHandoverWarrantyPreset('NONE');
      setHandoverWarrantyCustom('');
    } else if ((WARRANTY_PRESETS as readonly string[]).includes(existingW)) {
      setHandoverWarrantyPreset(existingW);
      setHandoverWarrantyCustom('');
    } else {
      setHandoverWarrantyPreset('CUSTOM');
      setHandoverWarrantyCustom(existingW);
    }
  }, [detail.repair_id, detail.version]);

  useEffect(() => {
    const term = partSearch.trim();
    if (!term) {
      setPartItems([]);
      setPartSearching(false);
      return;
    }
    const timer = window.setTimeout(() => {
      void fetchPartItems(term);
    }, 300);
    return () => {
      window.clearTimeout(timer);
      partSearchAbortRef.current?.abort();
    };
  }, [partSearch]);

  async function fetchPartItems(term: string) {
    partSearchAbortRef.current?.abort();
    const controller = new AbortController();
    partSearchAbortRef.current = controller;
    setPartSearching(true);
    try {
      const rows = await api<any[]>(
        `/inventory/items/search?q=${encodeURIComponent(term)}&kind=REPAIR`,
        { signal: controller.signal },
      );
      if (!controller.signal.aborted) {
        setPartItems(Array.isArray(rows) ? rows : []);
        setPartDropdownOpen(true);
      }
    } catch (error) {
      if (!controller.signal.aborted) onError((error as Error).message);
    } finally {
      if (!controller.signal.aborted) setPartSearching(false);
    }
  }

  function selectPartItem(itemOrId: any) {
    const item = typeof itemOrId === 'string'
      ? partItems.find((row) => row.item_id === itemOrId) || null
      : itemOrId;
    if (!item) {
      setPartItemId('');
      setSelectedPartSnapshot(null);
      return;
    }
    setPartItemId(item.item_id);
    setSelectedPartSnapshot(item);
    setPartSearch(item.description || item.item_code || '');
    setPartDropdownOpen(false);
    setPartUnit(null);
    setPartUnitOverride(false);
    setPartOverrideReason('');
    setPartInlineError('');
    if (partTrackingMethod(item) === 'INDIVIDUAL_UNIT') setPartQuantity('1');
    if (item.sale_price != null && item.sale_price !== '') {
      setPartCharge(String(item.sale_price));
    } else {
      setPartCharge('0');
    }
  }

  function clearPartUnit() {
    setPartUnit(null);
    setPartUnitOverride(false);
    setPartOverrideReason('');
    setPartInlineError('');
  }

  async function addPart() {
    if (!partItemId) {
      onError('Select a part first.');
      return;
    }
    const method = partTrackingMethod(selectedPartItem);
    if (method === 'IMEI') {
      setPartInlineError('IMEI-tracked items cannot be used as repair parts');
      return;
    }
    if (method === 'INDIVIDUAL_UNIT' && !partUnit) {
      setUnitPickerOpen(true);
      return;
    }

    const body: Record<string, unknown> = {
      item_id: partItemId,
      quantity: partQuantity,
      charge_amount: partCharge || '0',
      notes: partNote.trim() || null,
    };
    let queryString = '';
    if (method === 'INDIVIDUAL_UNIT' && partUnit) {
      body.quantity = '1';
      body.serialized_unit_id = partUnit.unit_id;
      if (partUnit.is_fifo_next === false) {
        if (!isAdmin) {
          onError('This unit is not the FIFO-next unit. Select the FIFO-next unit instead.');
          return;
        }
        if (!partUnitOverride) {
          setPartInlineError('Enable "Continue with override" to attach a non-FIFO unit.');
          return;
        }
        if (!partOverrideReason.trim()) {
          setPartInlineError('Enter an override reason to attach a non-FIFO unit.');
          return;
        }
        const password = await modal.prompt({
          title: 'Admin re-authentication',
          message: 'Enter admin password to attach a non-FIFO unit',
          placeholder: 'Password',
          type: 'password',
          confirmText: 'Use Part',
        });
        if (!password) return;
        queryString = `?admin_password=${encodeURIComponent(password)}`;
        body.admin_override = true;
        body.override_reason = partOverrideReason.trim();
      }
    }

    const ok = await onAction(`/repairs/${detail.repair_id}/part`, body, queryString);
    if (ok) {
      setPartQuantity('1');
      setPartCharge('0');
      setPartNote('');
      setPartItemId('');
      setSelectedPartSnapshot(null);
      setPartSearch('');
      setPartItems([]);
      clearPartUnit();
      setFinalOverride('');
    }
  }

  async function addPayment() {
    if (!paymentAmount || Number(paymentAmount) <= 0) {
      onError('Enter a valid repair payment amount.');
      return;
    }

    const ok = await onAction(`/repairs/${detail.repair_id}/payment`, {
      method: paymentMethod,
      amount: paymentAmount,
      reference: paymentReference.trim() || null,
      payment_type: 'RECEIPT',
      idempotency_key: paymentKey,
    });
    if (ok) {
      notifyCashChanged();
      setPaymentAmount('');
      setPaymentReference('');
      setPaymentKey(crypto.randomUUID());
    }
  }

  async function repairComplete() {
    if (completing) return;
    const finalNum = Number(effectiveFinalAmount);
    const labourNum = Number(labourAmount || 0);
    const discountNum = Number(discountAmount || 0);
    if (!Number.isFinite(finalNum) || finalNum < 0) {
      onError('Final amount must be zero or greater.');
      return;
    }
    if (!Number.isFinite(labourNum) || labourNum < 0) {
      onError('Labour amount must be zero or greater.');
      return;
    }
    if (!Number.isFinite(discountNum) || discountNum < 0) {
      onError('Discount amount must be zero or greater.');
      return;
    }
    setCompleting(true);
    try {
      await api(`/repairs/${detail.repair_id}/finalize`, {
        method: 'POST',
        body: JSON.stringify({
          version: detail.version,
          final_amount: finalNum.toFixed(2),
          labour_amount: labourNum.toFixed(2),
          discount_amount: discountNum.toFixed(2),
          repair_invoice_ref: invoiceRef.trim() || null,
          description_amount: descriptionAmount.trim() || null,
          hand_over_date: null,
        }),
      });
      if (canMarkReady(detail.status)) {
        const refreshed = await api<RepairDetail>(`/repairs/${encodeURIComponent(detail.repair_id)}`);
        await api(`/repairs/${detail.repair_id}/status`, {
          method: 'POST',
          body: JSON.stringify({ status: 'READY', version: refreshed.version }),
        });
      }
      toast.success('Repair completed and ready for handover');
      await onReload();
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setCompleting(false);
    }
  }

  async function handoverComplete() {
    if (handoverBusy) return;

    if (detail.status === 'RETURNED TO CUSTOMER') {
      const advPaid = Number(detail.advance_paid ?? 0);
      const refNum = Number(refundAmount || 0);
      if (!Number.isFinite(refNum) || refNum < 0) {
        onError('Refund amount must be zero or a valid number.');
        return;
      }
      if (refNum > advPaid + 0.0001) {
        onError(`Refund amount cannot exceed advance paid (Rs. ${advPaid.toFixed(2)}).`);
        return;
      }
      setHandoverBusy(true);
      try {
        await api(`/repairs/${detail.repair_id}/handover-return`, {
          method: 'POST',
          body: JSON.stringify({
            version: detail.version,
            hand_over_date: handoverDate || todayLocal(),
            refund_amount: refNum > 0 ? refNum.toFixed(2) : null,
            refund_method: refNum > 0 ? refundMethod : null,
            refund_reference: refNum > 0 ? (refundReference.trim() || null) : null,
          }),
        });
        if (refNum > 0 && refundMethod === 'CASH') notifyCashChanged();
        toast.success(refNum > 0 ? `Returned handover complete — refunded Rs. ${refNum.toFixed(2)}` : 'Returned device handover completed');
        await onReload();
      } catch (error) {
        onError((error as Error).message);
      } finally {
        setHandoverBusy(false);
      }
      return;
    }

    const warrantyValue =
      handoverWarrantyPreset === 'CUSTOM'
        ? handoverWarrantyCustom.trim()
        : handoverWarrantyPreset;
    if (
      warrantyValue &&
      warrantyValue.toUpperCase() !== 'NONE' &&
      warrantyValue.toUpperCase() !== 'CHECKING ONLY' &&
      !WARRANTY_REGEX.test(warrantyValue)
    ) {
      onError('Custom warranty must look like "45 DAYS", "6 MONTHS", or "1 YEAR".');
      return;
    }

    const payAmt = Number(handoverAmount || 0);
    if (!Number.isFinite(payAmt) || payAmt < 0) {
      onError('Handover payment amount must be zero or a valid number.');
      return;
    }

    setHandoverBusy(true);
    try {
      let currentVersion = detail.version;
      if (payAmt > 0) {
        await api(`/repairs/${detail.repair_id}/payment`, {
          method: 'POST',
          body: JSON.stringify({
            method: handoverMethod,
            amount: payAmt.toFixed(2),
            reference: 'Handover payment',
            payment_type: 'RECEIPT',
            idempotency_key: handoverKey,
          }),
        });
        notifyCashChanged();
        const refreshed = await api<RepairDetail>(`/repairs/${encodeURIComponent(detail.repair_id)}`);
        currentVersion = refreshed.version;
      }

      await api(`/repairs/${detail.repair_id}/deliver?version=${encodeURIComponent(currentVersion)}`, {
        method: 'POST',
        body: JSON.stringify({
          hand_over_date: handoverDate || todayLocal(),
          warranty_period: warrantyValue || 'NONE',
        }),
      });
      toast.success('Handover complete — repair delivered');
      setHandoverKey(crypto.randomUUID());
      await onReload();
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setHandoverBusy(false);
    }
  }

  async function loadWarranty() {
    try {
      const [wData, cData] = await Promise.all([
        api<any>(`/repairs/${encodeURIComponent(detail.repair_id)}/warranty`),
        api<any[]>(`/repairs/warranties/claims?repair_id=${encodeURIComponent(detail.repair_id)}`).catch(() => []),
      ]);
      setWarranty(wData);
      setRwClaims(Array.isArray(cData) ? cData : []);
    } catch (error) {
      onError((error as Error).message);
    }
  }

  async function submitRepairWarrantyClaim() {
    if (!warranty?.repair_warranty_id || claimBusy) return;
    if (!claimIssue.trim() || claimIssue.trim().length < 2) {
      onError('Describe the reported issue.');
      return;
    }
    setClaimBusy(true);
    try {
      await api(`/repairs/warranties/${encodeURIComponent(warranty.repair_warranty_id)}/claims`, {
        method: 'POST',
        body: JSON.stringify({
          reported_issue: claimIssue.trim(),
          repair_part_id: claimPartId || null,
        }),
      });
      toast.success('Repair warranty claim created');
      setClaimModalOpen(false);
      setClaimIssue('');
      setClaimPartId('');
      await Promise.all([loadWarranty(), onReload()]);
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setClaimBusy(false);
    }
  }

  async function approveDamageReview(part: RepairPart) {
    const pw = await modal.prompt({
      title: 'Admin re-authentication',
      message: 'Enter admin password to approve damage/loss write-off',
      placeholder: 'Password',
      confirmText: 'Approve',
      type: 'password',
    });
    if (!pw) return;
    await onAction(
      `/repairs/${detail.repair_id}/part/${part.id}/damage-review`,
      { approve: true, reject_reason: null, version: detail.version },
      `?admin_password=${encodeURIComponent(pw)}`,
    );
  }

  async function reversePayment(payment: RepairPayment) {
    const reason = await modal.prompt({
      title: 'Reverse / Refund Payment',
      message: 'Enter the reason for reversing this payment',
      placeholder: 'Reason',
    });
    if (!reason?.trim()) return;
    const pw = await modal.prompt({
      title: 'Admin re-authentication',
      message: 'Enter admin password to reverse this payment',
      placeholder: 'Password',
      confirmText: 'Reverse',
      type: 'password',
    });
    if (!pw) return;
    try {
      await api(
        `/repairs/${detail.repair_id}/payments/${payment.id}/reverse?reason=${encodeURIComponent(reason.trim())}&admin_password=${encodeURIComponent(pw)}`,
        { method: 'POST' },
      );
      notifyCashChanged();
      await onReload();
    } catch (error) {
      onError((error as Error).message);
    }
  }

  const isTerminal = ['DELIVERED', 'RETURNED TO CUSTOMER', 'CANCELLED'].includes(detail.status);
  const canEditJob = !isTerminal;
  const phoneDisplay = formatPhoneDisplay(detail.contact_no, detail.contact_no_normalized);
  const outstandingNum = Number(detail.outstanding ?? 0);

  return (
    <div className="detail-card rp-detail-card rp-drawer-detail-wrap">
      {/* Banners */}
      {detail.status === 'READY' && !detail.customer_notified_at && (
        <div className="rp-notify-banner" role="status">
          <div>
            <b>Call customer to collect</b>
            <span>{phoneDisplay ? `Contact: ${phoneDisplay}` : 'No phone number on file'}</span>
          </div>
          <button type="button" className="btn-primary btn-sm" onClick={() => void onNotify()}>
            Mark Customer Notified
          </button>
        </div>
      )}

      {detail.customer_notified_at && (
        <div className="rp-notified-note">
          Customer notified on <b>{formatDateTime(detail.customer_notified_at)}</b>
        </div>
      )}

      {detail.return_reason && (
        <div className="rp-return-reason">
          <b>Return / Unrepairable reason:</b> {detail.return_reason}
        </div>
      )}

      {/* Summary KPIs — 6-tile Job Card overview */}
      <div className="rp-kpi-grid rp-kpi-grid-6">
        <div className="rp-kpi-tile">
          <span>Parts</span>
          <b>Rs. {money(partsTotal)}</b>
        </div>
        <div className="rp-kpi-tile">
          <span>Labour</span>
          <b>Rs. {money(detail.labour_amount ?? labourAmount ?? 0)}</b>
        </div>
        <div className={`rp-kpi-tile${Number(detail.discount_amount ?? 0) > 0 ? ' is-disc' : ''}`}>
          <span>Discount</span>
          <b>Rs. {money(detail.discount_amount ?? 0)}</b>
        </div>
        <div className="rp-kpi-tile is-final">
          <span>Final</span>
          <b>Rs. {money(detail.final_amount)}</b>
        </div>
        <div className={`rp-kpi-tile${Number(detail.advance_paid ?? 0) > 0 ? ' is-clear' : ''}`}>
          <span>Paid</span>
          <b>Rs. {money(detail.advance_paid ?? 0)}</b>
        </div>
        <div className={`rp-kpi-tile ${outstandingNum > 0 ? 'is-due' : 'is-clear'}`}>
          <span>Outstanding</span>
          <b>Rs. {money(detail.outstanding)}</b>
        </div>
      </div>

      {/* Customer & Device details */}
      <div className="rp-section-card">
        <div className="rp-section-head">
          <div>
            <h4 className="rp-section-title"><Icon name="users" size={14} /> Customer &amp; device</h4>
            <p className="muted">Intake record captured when the device was accepted.</p>
          </div>
          {detail.estimated_amount != null && Number(detail.estimated_amount) > 0 && (
            <span className="rp-subtotal-pill">Est. Rs. {money(detail.estimated_amount)}</span>
          )}
        </div>
        <div className="rp-info-grid">
          <div className="rp-info-cell"><span>Customer</span><b>{detail.customer_name || 'Walk-in customer'}</b></div>
          <div className="rp-info-cell"><span>Contact</span><b>{phoneDisplay || 'No contact'}</b></div>
          <div className="rp-info-cell"><span>Invoice Ref</span><b>{detail.repair_invoice_ref || '—'}</b></div>
          <div className="rp-info-cell"><span>Device</span><b>{[detail.device_brand, detail.model].filter(Boolean).join(' ') || '—'}</b></div>
          {detail.device_imei && <div className="rp-info-cell"><span>IMEI / Serial</span><b className="rp-mono">{detail.device_imei}</b></div>}
          <div className="rp-info-cell"><span>Date In</span><b>{formatDateTime(detail.date_in)}</b></div>
          <div className="rp-info-cell"><span>Hand-over</span><b>{detail.hand_over_date || '—'}</b></div>
          <div className="rp-info-cell"><span>Warranty</span><b>{detail.warranty_period || 'NONE'}</b></div>
          <div className="rp-info-cell"><span>Accessories</span><b>{detail.given_accessories || '—'}</b></div>
          <div className="rp-info-cell rp-info-span-2"><span>Reported Fault</span><b>{detail.reported_fault || '—'}</b></div>
          {detail.special_note && <div className="rp-info-cell rp-info-span-full"><span>Special Note</span><b>{detail.special_note}</b></div>}
        </div>
      </div>

      {/* Workflow actions */}
      {!isTerminal && (
        <div className="rp-section-card">
          <div className="rp-section-head">
            <div>
              <h4 className="rp-section-title"><Icon name="clipboard" size={14} /> Workflow</h4>
              <p className="muted">Move this job through the workshop bench. Every change is logged on the timeline.</p>
            </div>
          </div>
          <div className="rp-action-row">
            {(STATUS_FLOW[detail.status] ?? []).map((status) => (
              <button key={status} type="button" className="btn-secondary btn-sm" onClick={() => void onStatus(status)}>
                {statusLabel(status)}
              </button>
            ))}
            <button type="button" className="btn-secondary btn-sm" onClick={() => void onUnrepairable()}>
              Return / Unrepairable
            </button>
            <button type="button" className="btn-danger btn-sm" onClick={() => void onCancel()}>
              Cancel Repair
            </button>
          </div>
        </div>
      )}

      {/* Handover Complete */}
      {(detail.status === 'READY' || detail.status === 'RETURNED TO CUSTOMER') && (
        <div className="rp-section-card rp-handover-card">
          <div className="rp-section-head">
            <div>
              <h4 className="rp-section-title">
                {detail.status === 'RETURNED TO CUSTOMER'
                  ? 'Handover Complete — Returned Device'
                  : 'Handover Complete'}
              </h4>
              <p className="muted">
                {detail.status === 'RETURNED TO CUSTOMER'
                  ? 'Confirm hand-over date. No payment, no warranty, and no stock movement is recorded.'
                  : 'Collect remaining balance (if any), select warranty period, and deliver the device.'}
              </p>
            </div>
          </div>
          {detail.status === 'RETURNED TO CUSTOMER' ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
              <div className="rp-field-grid">
                <label className="rp-field">
                  <span>Hand-over Date</span>
                  <input type="date" value={handoverDate} onChange={(e) => setHandoverDate(e.target.value)} />
                </label>
                <div className="rp-field">
                  <span>Advance Paid</span>
                  <b style={{ fontSize: 'var(--text-lg)' }}>Rs. {money(detail.advance_paid ?? 0)}</b>
                </div>
              </div>
              {Number(detail.advance_paid ?? 0) > 0 && (
                <div className="rp-field-grid">
                  <label className="rp-field">
                    <span>Refund Amount (Rs.)</span>
                    <input
                      {...moneyInputProps(refundAmount, setRefundAmount)}
                      placeholder="0.00"
                      aria-label="Advance refund amount"
                    />
                  </label>
                  <label className="rp-field">
                    <span>Refund Method</span>
                    <select
                      value={refundMethod}
                      onChange={(e) => setRefundMethod(e.target.value as 'CASH' | 'CARD' | 'ONLINE')}
                      aria-label="Advance refund method"
                    >
                      <option value="CASH">Cash (deducts from drawer)</option>
                      <option value="CARD">Card (non-cash reversal)</option>
                      <option value="ONLINE">Online (non-cash reversal)</option>
                    </select>
                  </label>
                  <label className="rp-field">
                    <span>Refund Reference (optional)</span>
                    <input
                      value={refundReference}
                      onChange={(e) => setRefundReference(e.target.value)}
                      placeholder="Receipt / transfer ref"
                      aria-label="Advance refund reference"
                    />
                  </label>
                </div>
              )}
              <div className="rp-action-row">
                <button type="button" className="btn-primary btn-md" disabled={handoverBusy} onClick={() => void handoverComplete()}>
                  {handoverBusy ? 'Completing…' : 'Handover Complete'}
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="rp-handover-summary">
                <span><small>Final</small><b>Rs. {money(detail.final_amount)}</b></span>
                {Number(detail.discount_amount ?? 0) > 0 && (
                  <span><small>Discount</small><b className="rp-disc-tag">- Rs. {money(detail.discount_amount)}</b></span>
                )}
                <span><small>Paid</small><b>Rs. {money(detail.advance_paid ?? 0)}</b></span>
                <span><small>Outstanding</small><b className={outstandingNum > 0 ? 'rp-amount-due' : 'rp-amount-clear'}>Rs. {money(detail.outstanding)}</b></span>
              </div>
              <div className="rp-field-grid">
                <label className="rp-field">
                  <span>Hand-over Date</span>
                  <input type="date" value={handoverDate} onChange={(e) => setHandoverDate(e.target.value)} />
                </label>
                <label className="rp-field">
                  <span>Amount (Rs.)</span>
                  <input {...moneyInputProps(handoverAmount, setHandoverAmount)} placeholder="0.00" />
                </label>
                <label className="rp-field">
                  <span>Payment Method</span>
                  <select value={handoverMethod} onChange={(e) => setHandoverMethod(e.target.value as 'CASH' | 'CARD' | 'ONLINE')}>
                    <option value="CASH">Cash</option>
                    <option value="CARD">Card</option>
                    <option value="ONLINE">Online</option>
                  </select>
                </label>
                <label className="rp-field">
                  <span>Warranty Period</span>
                  <select value={handoverWarrantyPreset} onChange={(e) => setHandoverWarrantyPreset(e.target.value)}>
                    {WARRANTY_PRESETS.map((preset) => (
                      <option key={preset} value={preset}>{preset}</option>
                    ))}
                  </select>
                </label>
                {handoverWarrantyPreset === 'CUSTOM' && (
                  <label className="rp-field">
                    <span>Custom Warranty</span>
                    <input value={handoverWarrantyCustom} onChange={(e) => setHandoverWarrantyCustom(e.target.value)} placeholder="e.g. 45 DAYS" />
                  </label>
                )}
              </div>
              <div className="rp-action-row">
                <button type="button" className="btn-primary btn-md" disabled={handoverBusy} onClick={() => void handoverComplete()}>
                  {handoverBusy ? 'Completing…' : 'Handover Complete'}
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {/* Parts used */}
      <div className="rp-section-card">
        <div className="rp-section-head">
          <div>
            <h4 className="rp-section-title"><Icon name="wrench" size={14} /> Parts used</h4>
            <p className="muted">
              Customer price defaults to item sale price (editable). Adding a part consumes FIFO stock.
            </p>
          </div>
          <span className="rp-subtotal-pill">Parts: Rs. {money(partsTotal)}</span>
        </div>

        {canEditJob && (
          <div className="rp-part-form">
            <div className="rp-part-search-wrap" style={{ position: 'relative' }}>
              <label className="rp-field">
                <span>Search part / spare item</span>
                <input
                  value={partSearch}
                  onChange={(event) => {
                    const val = event.target.value;
                    setPartSearch(val);
                    if (selectedPartSnapshot && val !== (selectedPartSnapshot.description || selectedPartSnapshot.item_code)) {
                      setPartItemId('');
                      setSelectedPartSnapshot(null);
                    }
                    setPartDropdownOpen(true);
                  }}
                  onFocus={() => { if (partItems.length > 0) setPartDropdownOpen(true); }}
                  onBlur={() => window.setTimeout(() => setPartDropdownOpen(false), 180)}
                  placeholder="Type part name, code, brand, or model to search…"
                  aria-label="Search repair part"
                  autoComplete="off"
                />
              </label>
              {partDropdownOpen && partSearch.trim() && (
                <div className="rp-phone-suggest-dropdown rp-part-live-list" role="listbox" aria-label="Part search results">
                  {partSearching && <div className="rp-phone-suggest-empty muted">Searching…</div>}
                  {!partSearching && partItems.length === 0 && (
                    <div className="rp-phone-suggest-empty muted">No matching repair parts found.</div>
                  )}
                  {!partSearching && partItems.map((item) => {
                    const isPicked = partItemId === item.item_id;
                    return (
                      <button
                        key={item.item_id}
                        type="button"
                        role="option"
                        aria-selected={isPicked}
                        className={`rp-phone-suggest-option${isPicked ? ' glass-selected' : ''}`}
                        onMouseDown={(e) => { e.preventDefault(); selectPartItem(item); }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', width: '100%', gap: 'var(--space-2)' }}>
                          <span><b>{item.description}</b> <small className="rp-mono muted">{item.item_code}</small></span>
                          <span><b>{item.sale_price != null ? `Rs. ${money(item.sale_price)}` : 'No price'}</b></span>
                        </div>
                        <small className="muted">
                          {item.category_name || 'Repair part'}{partCompatText(item)} · Stock: <b>{formatQty(item.stock ?? 0)}</b>
                        </small>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
            {selectedPartItem && (
              <div className="glass-selected rp-selected-part-banner">
                <span>
                  <b>{selectedPartItem.description}</b> ({selectedPartItem.item_code}) · {selectedPartItem.category_name || 'Part'} · Stock: <b>{formatQty(selectedPartItem.stock ?? 0)}</b> · Sale price: <b>{selectedPartItem.sale_price != null ? `Rs. ${money(selectedPartItem.sale_price)}` : 'No price'}</b>
                </span>
                <button type="button" className="btn-ghost btn-xs" onClick={() => { setPartItemId(''); setSelectedPartSnapshot(null); setPartSearch(''); clearPartUnit(); }}>Clear</button>
              </div>
            )}
            <div className="rp-part-controls-row">
              <label className="rp-field">
                <span>Qty</span>
                <input {...intInputProps(partQuantity, setPartQuantity, 1)} placeholder="Qty" aria-label="Part quantity" />
              </label>
              <label className="rp-field rp-field-prominent">
                <span>Customer price (Rs.)</span>
                <input {...moneyInputProps(partCharge, setPartCharge)} placeholder="0.00" aria-label="Customer charge" />
              </label>
              <label className="rp-field">
                <span>Part note</span>
                <input value={partNote} onChange={(event) => setPartNote(event.target.value)} placeholder="Part note" />
              </label>
              <button type="button" className="btn-primary btn-md rp-use-part-btn" disabled={!partItemId || selectedPartIsImei} onClick={() => void addPart()}>
                Use Part
              </button>
            </div>
          </div>
        )}

        {selectedPartIsImei && (
          <p className="field-error" role="alert">IMEI-tracked items cannot be used as repair parts</p>
        )}

        {selectedPartIsIndividual && (
          <div className="repair-part-unit">
            {partUnit ? (
              <>
                <span className="unit-code-chip">{partUnit.serial_number}</span>
                <button type="button" className="btn-ghost btn-sm" onClick={() => setUnitPickerOpen(true)}>Replace</button>
                <button type="button" className="btn-ghost btn-sm" onClick={clearPartUnit}>Remove</button>
              </>
            ) : (
              <button type="button" className="btn-secondary btn-sm" onClick={() => setUnitPickerOpen(true)}>Select Unit</button>
            )}
            {partUnit && partUnit.is_fifo_next === false && (
              <div className="unit-fifo-warning" role="alert">
                <div><b>This unit is not the FIFO-next unit.</b></div>
                {isAdmin ? (
                  <div className="unit-override-controls">
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={partUnitOverride}
                        onChange={(event) => setPartUnitOverride(event.target.checked)}
                      />
                      Continue with override
                    </label>
                    {partUnitOverride && (
                      <input
                        aria-label="Override reason"
                        placeholder="Override reason"
                        value={partOverrideReason}
                        onChange={(event) => setPartOverrideReason(event.target.value)}
                      />
                    )}
                  </div>
                ) : (
                  <button type="button" className="btn-secondary btn-sm" onClick={() => setUnitPickerOpen(true)}>
                    Select FIFO-next unit instead
                  </button>
                )}
              </div>
            )}
            {partInlineError && <p className="field-error" role="alert">{partInlineError}</p>}
          </div>
        )}

        <div className="rp-item-list">
          {detail.parts.length === 0 && <p className="muted rp-list-empty">No parts used yet.</p>}
          {detail.parts.map((part) => (
            <div className="rp-line-row" key={part.id}>
              <div className="rp-line-main">
                <div className="rp-line-title">
                  <b>{part.item_code || part.item_id}</b>
                  {part.description ? ` · ${part.description}` : ''}
                  <span className="status-badge status-neutral">{part.status}</span>
                  {(part.serial_number || part.serialized_unit_id) && (
                    <span className="unit-code-chip">{part.serial_number || part.serialized_unit_id}</span>
                  )}
                </div>
                <small className="muted">
                  Qty {formatQty(part.quantity)}{part.notes ? ` · ${part.notes}` : ''}
                </small>
              </div>
              <div className="rp-line-amount">
                <b>Rs. {money(part.charge_amount)}</b>
                {part.fifo_cost != null && <small className="muted">FIFO Rs. {money(part.fifo_cost)}</small>}
              </div>
              <div className="rp-line-actions">
                {part.status === 'USED' && canEditJob && (
                  <>
                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      onClick={() =>
                        void onAction(
                          `/repairs/${detail.repair_id}/part/${part.id}/remove`,
                          { condition: 'GOOD', reason: 'Part removed and returned in good condition' },
                        )
                      }
                    >
                      Return Good
                    </button>
                    <button
                      type="button"
                      className="btn-danger btn-sm"
                      onClick={() =>
                        void onAction(
                          `/repairs/${detail.repair_id}/part/${part.id}/remove`,
                          { condition: 'DAMAGED', reason: 'Part damaged during repair' },
                        )
                      }
                    >
                      Mark Damaged
                    </button>
                  </>
                )}

                {isAdmin && part.status === 'DAMAGED_REVIEW' && (
                  <>
                    <button type="button" className="btn-secondary btn-sm" onClick={() => void approveDamageReview(part)}>
                      Approve Damage/Loss
                    </button>
                    <button
                      type="button"
                      className="btn-ghost btn-sm"
                      onClick={() =>
                        void onAction(
                          `/repairs/${detail.repair_id}/part/${part.id}/damage-review`,
                          { approve: false, reject_reason: 'Damage review rejected; part remains used', version: detail.version },
                        )
                      }
                    >
                      Reject Damage Review
                    </button>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Labour & Repair Complete */}
      {canEditJob && (
        <div className="rp-section-card rp-complete-card">
          <div className="rp-section-head">
            <div>
              <h4 className="rp-section-title"><Icon name="cash-register" size={14} /> Labour &amp; Complete</h4>
              <p className="muted">
                Auto final = Parts (Rs. {money(partsTotal)}) + Labour (Rs. {money(labourAmount || '0')}) − Discount (Rs. {money(discountAmount || '0')}) = <b>Rs. {money(effectiveFinalAmount)}</b>
              </p>
            </div>
          </div>
          <div className="rp-field-grid">
            <label className="rp-field">
              <span>Labour Amount (Rs.)</span>
              <input {...moneyInputProps(labourAmount, (v) => { setLabourAmount(v); setFinalOverride(''); })} placeholder="0.00" aria-label="Labour amount" />
            </label>
            <label className="rp-field">
              <span>Discount (Rs.)</span>
              <input {...moneyInputProps(discountAmount, (v) => { setDiscountAmount(v); setFinalOverride(''); })} placeholder="0.00" aria-label="Repair discount" />
            </label>
            <label className="rp-field">
              <span>Final Amount (override)</span>
              <input {...moneyInputProps(finalOverride, setFinalOverride)} placeholder={`Auto: Rs. ${money(autoFinalAmount)}`} aria-label="Final repair amount" />
            </label>
            <label className="rp-field">
              <span>Manual Invoice Ref</span>
              <input value={invoiceRef} onChange={(event) => setInvoiceRef(event.target.value)} placeholder="Optional bill no." aria-label="Repair invoice reference" />
            </label>
            <label className="rp-field rp-field-span-2">
              <span>Note / Description</span>
              <input value={descriptionAmount} onChange={(event) => setDescriptionAmount(event.target.value)} placeholder="Optional amount note" />
            </label>
          </div>
          <div className="rp-action-row">
            <button type="button" className="btn-primary btn-md" disabled={completing} onClick={() => void repairComplete()}>
              {completing ? 'Completing…' : 'Repair Complete'}
            </button>
            <span className="muted rp-helper-inline">
              Discount reduces final bill &amp; repair profit (not recorded as a payment). Moves status to READY.
            </span>
          </div>
        </div>
      )}

      {/* Payments */}
      <div className="rp-section-card">
        <div className="rp-section-head">
          <div>
            <h4 className="rp-section-title"><Icon name="wallet" size={14} /> Payments</h4>
            <p className="muted">Record advances or partial receipts. Reversals require Admin re-authentication.</p>
          </div>
          <span className="rp-subtotal-pill">Paid: Rs. {money(detail.advance_paid ?? 0)}</span>
        </div>
        <div className="rp-item-list">
          {detail.payments.length === 0 && <p className="muted rp-list-empty">No repair payments yet.</p>}
          {detail.payments.map((payment) => (
            <div className="rp-line-row" key={payment.id}>
              <div className="rp-line-main">
                <div className="rp-line-title">
                  <b>{payment.method}</b>
                  <span className={`status-badge ${payment.payment_type === 'REVERSAL' ? 'status-danger' : 'status-success'}`}>
                    {payment.payment_type}
                  </span>
                  {payment.proof_no && <span className="rp-mono muted">{payment.proof_no}</span>}
                </div>
                {payment.reference && <small className="muted">{payment.reference}</small>}
              </div>
              <div className="rp-line-amount">
                <b>Rs. {money(payment.amount)}</b>
              </div>
              <div className="rp-line-actions">
                {payment.proof_no && (
                  <button
                    type="button"
                    className="btn-secondary btn-sm"
                    onClick={async () => {
                      try {
                        await api(`/documents/REPAIR_PAYMENT/${payment.id}/reprint`, { method: 'POST' });
                        toast.success('Reprint recorded');
                      } catch (error) {
                        onError((error as Error).message);
                      }
                    }}
                  >
                    Reprint Proof
                  </button>
                )}
                {isAdmin && payment.payment_type === 'RECEIPT' && !detail.payments.some((x) => x.reversal_of_id === payment.id) && (
                  <button type="button" className="btn-danger btn-sm" onClick={() => void reversePayment(payment)}>
                    Reverse / Refund
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>

        {detail.status !== 'CANCELLED' && (
          <div className="rp-payment-add-row">
            <label className="rp-field">
              <span>Method</span>
              <select value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value)} aria-label="Payment method">
                <option value="CASH">Cash</option>
                <option value="CARD">Card</option>
                <option value="ONLINE">Online</option>
              </select>
            </label>
            <label className="rp-field">
              <span>Amount (Rs.)</span>
              <input {...moneyInputProps(paymentAmount, setPaymentAmount)} placeholder="Payment amount" />
            </label>
            <label className="rp-field">
              <span>Reference</span>
              <input value={paymentReference} onChange={(event) => setPaymentReference(event.target.value)} placeholder="Reference" />
            </label>
            <button type="button" className="btn-secondary btn-md rp-use-part-btn" onClick={() => void addPayment()}>Add Payment</button>
          </div>
        )}
      </div>

      {/* Warranty */}
      <div className="rp-section-card">
        <div className="rp-section-head">
          <div>
            <h4 className="rp-section-title"><Icon name="shield-check" size={14} /> Warranty</h4>
            <p className="muted">Warranty starts from the handover date selected at delivery.</p>
          </div>
          <button type="button" className="btn-secondary btn-sm" onClick={() => void loadWarranty()}>Check Warranty</button>
        </div>
        {warranty && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
            <div className="success-banner" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 'var(--space-2)' }}>
              <span>
                <b>{String(warranty.warranty_period || '').toUpperCase() === 'CHECKING ONLY' && warranty.status === 'ACTIVE' ? 'Checking only (ACTIVE)' : warranty.status}</b>
                {' · '}{warranty.start_date} to {warranty.expiry_date || 'No expiry'} · {warranty.warranty_period}
              </span>
              {warranty.status === 'ACTIVE' && (
                <button type="button" className="btn-primary btn-sm" onClick={() => setClaimModalOpen(true)}>
                  Create Warranty Claim
                </button>
              )}
            </div>
            {rwClaims.length > 0 && (
              <div className="rp-item-list">
                {rwClaims.map((cl) => (
                  <div className="rp-line-row" key={cl.claim_id}>
                    <div className="rp-line-main">
                      <b>{cl.claim_no}</b> · <span className={`status-badge ${cl.status === 'RESOLVED' ? 'status-success' : cl.status === 'REJECTED' ? 'status-danger' : 'status-warning'}`}>{cl.status}</span>
                      <small className="muted" style={{ display: 'block' }}>{cl.reported_issue}</small>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {claimModalOpen && warranty && (
          <Modal role="dialog" ariaModal ariaLabel="Create repair warranty claim" onBackdropClick={() => !claimBusy && setClaimModalOpen(false)}>
            <div className="modal-card warranty-modal-card" onClick={(e) => e.stopPropagation()}>
              <div className="modal-header">
                <h3>New Repair Warranty Claim ({detail.repair_no})</h3>
                <button type="button" className="modal-close" aria-label="Close" onClick={() => !claimBusy && setClaimModalOpen(false)}>×</button>
              </div>
              <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
                <label className="rp-field">
                  <span>Defective Repair Part (optional)</span>
                  <select value={claimPartId} onChange={(e) => setClaimPartId(e.target.value)}>
                    <option value="">None / General repair issue</option>
                    {detail.parts.map((p) => (
                      <option key={p.id} value={p.id}>{p.item_code || 'Part'} · {p.description || p.item_id}</option>
                    ))}
                  </select>
                </label>
                <label className="rp-field">
                  <span>Reported Issue *</span>
                  <textarea rows={3} value={claimIssue} onChange={(e) => setClaimIssue(e.target.value)} placeholder="Describe the issue reported by the customer…" />
                </label>
              </div>
              <div className="modal-actions">
                <button type="button" className="btn-ghost btn-md" disabled={claimBusy} onClick={() => setClaimModalOpen(false)}>Cancel</button>
                <button type="button" className="btn-primary btn-md" disabled={claimBusy || !claimIssue.trim()} onClick={() => void submitRepairWarrantyClaim()}>
                  {claimBusy ? 'Creating…' : 'Create Claim'}
                </button>
              </div>
            </div>
          </Modal>
        )}
      </div>

      {/* Timeline */}
      <div className="rp-section-card">
        <div className="rp-section-head">
          <div>
            <h4 className="rp-section-title"><Icon name="clock" size={14} /> Timeline</h4>
            <p className="muted">Chronological audit trail of intake, status changes, payments, warranty claims and handover.</p>
          </div>
        </div>
        {timeline.length === 0 ? (
          <p className="muted rp-list-empty">No timeline events recorded yet.</p>
        ) : (
          <ol className="rp-timeline">
            {timeline.map((evt, idx) => (
              <li key={`${evt.type}-${evt.timestamp}-${idx}`} className="rp-timeline-item">
                <span className="rp-timeline-dot" aria-hidden="true" />
                <div className="rp-timeline-body">
                  <div className="rp-timeline-top">
                    <b>{evt.title}</b>
                    <small className="muted">{formatDateTime(evt.timestamp)}</small>
                  </div>
                  {evt.detail && <span className="muted">{evt.detail}</span>}
                </div>
              </li>
            ))}
          </ol>
        )}
      </div>

      {unitPickerOpen && selectedPartItem && (
        <UnitPickerModal
          itemId={selectedPartItem.item_id}
          itemLabel={`${selectedPartItem.item_code} · ${selectedPartItem.description}`}
          isAdmin={isAdmin}
          onSelect={(unit) => {
            setPartUnit(unit);
            setPartUnitOverride(false);
            setPartOverrideReason('');
            setPartInlineError('');
            setUnitPickerOpen(false);
          }}
          onClose={() => setUnitPickerOpen(false)}
          onError={onError}
        />
      )}
    </div>
  );
}
