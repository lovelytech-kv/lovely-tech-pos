import { useEffect, useMemo, useState } from 'react';
import { api } from '../../api/client';
import { formatQty, money } from '../../services/money';
import { moneyInputProps, intInputProps } from '../../utils/numberInput';
import { escapeHtml } from '../../utils/escapeHtml';
import { useModal } from '../../ui/modals';
import { toast } from '../../ui/toast';
import { printHtml } from '../../lib/printHtml';
import { notifyCashChanged } from '../../lib/cashEvents';
import { UnitPickerModal, type AvailableUnit } from '../../components/UnitPickerModal';
import { ConsumablePickerModal } from '../../components/ConsumablePickerModal';

export type RepairRow = {
  repair_id: string;
  repair_no: string;
  status: string;
  device_brand?: string | null;
  model?: string | null;
  device_imei?: string | null;
  customer_name?: string | null;
  contact_no?: string | null;
  reported_fault?: string | null;
  date_in?: string | null;
  hand_over_date?: string | null;
  customer_notified_at?: string | null;
  return_reason?: string | null;
  total_amount?: string | number | null;
  final_amount?: string | number | null;
  outstanding?: string | number | null;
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
  warranty_period?: string | null;
  repair_invoice_ref?: string | null;
  description_amount?: string | null;
  hand_over_date?: string | null;
  parts: RepairPart[];
  consumables?: RepairConsumable[];
  payments: RepairPayment[];
};

export type RepairConsumable = {
  id: string;
  item_id: string;
  item_code?: string | null;
  description?: string | null;
  quantity: string | number;
  fifo_cost: string | number | null;
  notes?: string | null;
  created_by?: string | null;
  created_at?: string | null;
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

function partTrackingMethod(item?: { tracking_method?: string | null; is_serialized?: boolean } | null): 'QUANTITY_FIFO' | 'IMEI' | 'INDIVIDUAL_UNIT' {
  const method = String(item?.tracking_method || '').trim().toUpperCase();
  if (method === 'QUANTITY_FIFO' || method === 'INDIVIDUAL_UNIT' || method === 'IMEI') return method;
  return item?.is_serialized ? 'IMEI' : 'QUANTITY_FIFO';
}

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

type Props = {
  isAdmin: boolean;
  onError: (message: string) => void;
  refreshKey?: number;
  selectedRepairId?: string;
};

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

export function jobSheetHTML(row: RepairRow | RepairDetail): string {
  const jobNo = escapeHtml(row.repair_no || '—');
  const customer = escapeHtml(row.customer_name || 'Walk-in customer');
  const contact = escapeHtml(row.contact_no || '—');
  const device = escapeHtml(
    [row.device_brand, row.model].filter(Boolean).join(' ') || 'Device not specified',
  );
  const detail = row as RepairDetail;
  const fault = escapeHtml(detail.reported_fault || '—');
  const accessories = escapeHtml(detail.given_accessories || '—');
  const note = escapeHtml(detail.special_note || '—');
  // Chunk 5 — print the dedicated repair IMEI only when one was saved. Old
  // repairs keep their legacy "IMEI/Serial:" text inside Special Note.
  const imeiField = detail.device_imei
    ? `<div class="field"><span>IMEI / Serial</span><b>${escapeHtml(detail.device_imei)}</b></div>`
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
  <div class="sub">Job No <b>${jobNo}</b> · Date In ${escapeHtml(formatDate(row.date_in))} · Status ${escapeHtml(statusLabel(row.status))}</div>
  <div class="box"><div class="grid">
    <div class="field"><span>Customer</span><b>${customer}</b></div>
    <div class="field"><span>Contact</span><b>${contact}</b></div>
    <div class="field"><span>Device</span><b>${device}</b></div>
    ${imeiField}
    <div class="field"><span>Reported Fault</span><b>${fault}</b></div>
    <div class="field"><span>Accessories</span><b>${accessories}</b></div>
    <div class="field"><span>Special Note</span><b>${note}</b></div>
  </div></div>
  <div class="amounts">
    <div><span class="field"><span>Estimate</span><b>Rs. ${escapeHtml(money(detail.estimated_amount ?? row.total_amount))}</b></span></div>
    <div><span class="field"><span>Final</span><b>Rs. ${escapeHtml(money(row.final_amount))}</b></span></div>
    <div><span class="field"><span>Outstanding</span><b>Rs. ${escapeHtml(money(row.outstanding))}</b></span></div>
  </div>
  <div class="sign"><div>Customer signature</div><div>Received by</div></div>
  <div class="foot">This job sheet is a service record. Keep it safe and present it when collecting the device.</div>
  </body></html>`;
}

export function RepairWorkspace({ isAdmin, onError, refreshKey = 0, selectedRepairId }: Props) {
  const [rows, setRows] = useState<RepairRow[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [detail, setDetail] = useState<RepairDetail | null>(null);
  const [timeline, setTimeline] = useState<RepairTimelineEvent[]>([]);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [loading, setLoading] = useState(false);
  const [quickBusy, setQuickBusy] = useState('');
  const modal = useModal();

  const visibleRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter((row) => {
      const statusMatch = statusFilter === 'ALL' || row.status === statusFilter;
      if (!statusMatch) return false;
      if (!q) return true;
      return [
        row.repair_no,
        row.device_brand,
        row.model,
        row.device_imei,
        row.customer_name,
        row.contact_no,
        row.status,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(q);
    });
  }, [rows, query, statusFilter]);

  async function loadRows(keepSelection = true) {
    try {
      setLoading(true);
      const result = await api<RepairRow[]>('/repairs');
      setRows(result);
      if (keepSelection && selectedId) {
        const selected = result.find((row) => row.repair_id === selectedId);
        if (selected) {
          await loadDetail(selected.repair_id, false);
        }
      }
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setLoading(false);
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
  }, []);

  useEffect(() => {
    if (refreshKey > 0) {
      void loadRows(true).then(() => {
        if (selectedRepairId) void loadDetail(selectedRepairId, true);
      });
    }
  }, [refreshKey, selectedRepairId]);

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
      await loadRows(true);
    } catch (error) {
      onError((error as Error).message);
    }
  }

  async function changeStatus(nextStatus: string) {
    if (!detail) return;
    await action(`/repairs/${detail.repair_id}/status`, {
      status: nextStatus,
      version: detail.version,
    });
  }

  async function deliver() {
    if (!detail) return;
    await action(
      `/repairs/${detail.repair_id}/deliver`,
      {},
      `?version=${encodeURIComponent(detail.version)}`,
    );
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
      await loadRows(true);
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
      // The list row still has enough information for a minimal job sheet.
    }
    await printHtml(jobSheetHTML(data), { onError });
  }

  async function markNotified() {
    if (!detail) return;
    await action(`/repairs/${detail.repair_id}/notify`, {}, `?version=${encodeURIComponent(detail.version)}`);
    toast.success('Customer notification recorded');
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
    await action(`/repairs/${detail.repair_id}/unrepairable`, {
      version: detail.version,
      reason: reason.trim(),
    });
    toast.success('Marked as Returned (Unrepairable)');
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

  return (
    <section className="repairs-workspace-root">
      <div className="glass panel repairs-shell">
        <div className="section-head repairs-head">
          <div>
            <span className="eyebrow">SERVICE DESK</span>
            <h2>Repair jobs</h2>
            <p className="muted">
              Intake, diagnosis, parts, consumables, payments, customer notification and hand-over.
            </p>
          </div>
          <div className="repairs-head-actions">
            <span className="feature-badge">{visibleRows.length} job{visibleRows.length === 1 ? '' : 's'}</span>
            <button type="button" className="btn-secondary btn-sm" disabled={loading} onClick={() => void loadRows()}>
              {loading ? 'Refreshing…' : 'Refresh'}
            </button>
          </div>
        </div>

        <div className="repairs-toolbar">
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search repair no, customer, phone, brand, model, IMEI..."
            aria-label="Search repair jobs"
          />

          <select
            value={statusFilter}
            onChange={(event) => setStatusFilter(event.target.value)}
            aria-label="Filter repair status"
          >
            <option value="ALL">All statuses</option>
            <option value="RECEIVED">Received</option>
            <option value="CHECKING">Checking</option>
            <option value="WAITING FOR CUSTOMER">Waiting for Customer</option>
            <option value="WAITING FOR PART">Waiting for Part</option>
            <option value="REPAIRING">Repairing</option>
            <option value="READY">Ready to Collect</option>
            <option value="DELIVERED">Delivered</option>
            <option value="RETURNED TO CUSTOMER">Returned / Unrepairable</option>
            <option value="CANCELLED">Cancelled</option>
          </select>
        </div>

        <div className="repairs-master-detail">
          <div className="repairs-list-pane">
            {visibleRows.length === 0 && (
              <div className="empty-state repair-empty">
                <b>No repair jobs found</b>
                <span>Change the search/filter or create a new repair intake above.</span>
              </div>
            )}

            {visibleRows.map((row) => {
              const status = String(row.status || '').toUpperCase();
              const isSelected = selectedId === row.repair_id;
              return (
                <article
                  className={`rp-card ${isSelected ? 'selected' : ''}`}
                  key={row.repair_id}
                >
                  <button
                    type="button"
                    className="rp-card-main"
                    onClick={() => void loadDetail(row.repair_id)}
                  >
                    <span className="rp-card-top">
                      <span className="rp-job-no">{row.repair_no}</span>
                      <span className={`status-badge ${STATUS_TONE[status] ?? 'status-info'}`}>
                        {statusLabel(status)}
                      </span>
                    </span>
                    <span className="rp-customer">
                      <b>{row.customer_name || 'Walk-in customer'}</b>
                      <small>{row.contact_no || 'No contact number'}</small>
                    </span>
                    <span className="rp-device">
                      {[row.device_brand, row.model].filter(Boolean).join(' ') || 'Device not specified'}
                    </span>
                    {row.device_imei && (
                      <span className="rp-imei">IMEI: {row.device_imei}</span>
                    )}
                    {status === 'READY' && !row.customer_notified_at && (
                      <span className="rp-call-reminder">Call customer to collect</span>
                    )}
                    <span className="rp-card-meta">
                      <span>
                        <small>Date In</small>
                        <b>{formatDate(row.date_in)}</b>
                      </span>
                      <span className="rp-card-outstanding">
                        <small>Outstanding</small>
                        <b>Rs. {money(row.outstanding)}</b>
                      </span>
                    </span>
                  </button>
                  <div className="rp-card-actions">
                    {canMarkReady(status) && (
                      <button
                        type="button"
                        className="btn-primary btn-sm"
                        disabled={quickBusy === row.repair_id}
                        onClick={() => void markReady(row)}
                      >
                        {quickBusy === row.repair_id ? 'Marking…' : 'Mark Ready'}
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      onClick={() => void printJobSheet(row)}
                    >
                      Print Job Sheet
                    </button>
                  </div>
                </article>
              );
            })}
          </div>

          <div className="repairs-detail-pane">
            {detail ? (
              <RepairDetailPanel
                detail={detail}
                timeline={timeline}
                isAdmin={isAdmin}
                onError={onError}
                onReload={() => loadDetail(detail.repair_id, false)}
                onAction={action}
                onStatus={changeStatus}
                onDeliver={deliver}
                onNotify={markNotified}
                onUnrepairable={markUnrepairable}
                onPrint={() => void printJobSheet(detail)}
                onCancel={cancel}
              />
            ) : (
              <div className="empty-state rp-empty-detail">
                <b>Select a repair job</b>
                <span>
                  Choose any repair on the left to manage diagnosis, parts, consumables,
                  customer calls, payments, warranty and timeline.
                </span>
              </div>
            )}
          </div>
        </div>
      </div>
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
  onDeliver,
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
  ) => Promise<void>;
  onStatus: (status: string) => Promise<void>;
  onDeliver: () => Promise<void>;
  onNotify: () => Promise<void>;
  onUnrepairable: () => Promise<void>;
  onPrint: () => void;
  onCancel: () => Promise<void>;
}) {
  const [paymentAmount, setPaymentAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('CASH');
  const [paymentReference, setPaymentReference] = useState('');
  const [paymentKey, setPaymentKey] = useState(() => crypto.randomUUID());
  const [finalAmount, setFinalAmount] = useState(String(detail.final_amount ?? ''));
  const [labourAmount, setLabourAmount] = useState(String(detail.labour_amount ?? ''));
  const [invoiceRef, setInvoiceRef] = useState(detail.repair_invoice_ref ?? '');
  const [descriptionAmount, setDescriptionAmount] = useState(detail.description_amount ?? '');
  const [handoverDate, setHandoverDate] = useState(detail.hand_over_date ?? '');
  const [labourChargeAmount, setLabourChargeAmount] = useState('');
  const [partSearch, setPartSearch] = useState('');
  const [partItems, setPartItems] = useState<any[]>([]);
  const [partItemId, setPartItemId] = useState('');
  const [partQuantity, setPartQuantity] = useState('1');
  const [partCharge, setPartCharge] = useState('0');
  const [partNote, setPartNote] = useState('');
  const [partUnit, setPartUnit] = useState<AvailableUnit | null>(null);
  const [unitPickerOpen, setUnitPickerOpen] = useState(false);
  const [partUnitOverride, setPartUnitOverride] = useState(false);
  const [partOverrideReason, setPartOverrideReason] = useState('');
  const [partInlineError, setPartInlineError] = useState('');
  const [warranty, setWarranty] = useState<any>(null);
  const [consumablePickerOpen, setConsumablePickerOpen] = useState(false);
  const modal = useModal();
  const canEditConsumables = ['RECEIVED', 'CHECKING', 'WAITING FOR CUSTOMER', 'WAITING FOR PART', 'REPAIRING', 'READY'].includes(detail.status);
  const selectedPartItem = partItems.find((item) => item.item_id === partItemId) || null;
  const selectedPartTracking = partTrackingMethod(selectedPartItem);
  const selectedPartIsImei = !!selectedPartItem && selectedPartTracking === 'IMEI';
  const selectedPartIsIndividual = !!selectedPartItem && selectedPartTracking === 'INDIVIDUAL_UNIT';

  useEffect(() => {
    setFinalAmount(String(detail.final_amount ?? ''));
    setLabourAmount(String(detail.labour_amount ?? ''));
    setInvoiceRef(detail.repair_invoice_ref ?? '');
    setDescriptionAmount(detail.description_amount ?? '');
    setHandoverDate(detail.hand_over_date ?? '');
  }, [detail]);

  async function searchParts() {
    if (!partSearch.trim()) {
      onError('Enter a part or item search term.');
      return;
    }

    try {
      setPartItems(
        await api<any[]>(
          `/inventory/items/search?q=${encodeURIComponent(partSearch.trim())}&kind=REPAIR`,
        ),
      );
    } catch (error) {
      onError((error as Error).message);
    }
  }

  function addLabourCharge() {
    const charge = Number(labourChargeAmount || 0);
    if (!labourChargeAmount.trim() || !Number.isFinite(charge) || charge <= 0) {
      onError('Enter a valid labour charge amount.');
      return;
    }
    // Labor has no physical item, so it never touches FIFO stock. It is added
    // to the repair's labour/final amount and saved by Finalize Amount.
    const nextLabour = (Number(labourAmount || 0) + charge).toFixed(2);
    const nextFinal = (Number(finalAmount || 0) + charge).toFixed(2);
    setLabourAmount(nextLabour);
    setFinalAmount(nextFinal);
    setLabourChargeAmount('');
    toast.success(`Labour charge Rs. ${charge.toFixed(2)} added`);
  }

  function selectPartItem(itemId: string) {
    setPartItemId(itemId);
    setPartUnit(null);
    setPartUnitOverride(false);
    setPartOverrideReason('');
    setPartInlineError('');
    const item = partItems.find((row) => row.item_id === itemId);
    if (partTrackingMethod(item) === 'INDIVIDUAL_UNIT') setPartQuantity('1');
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
      charge_amount: partCharge,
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

    const basePath = `/repairs/${detail.repair_id}/part`;
    await onAction(basePath + queryString, body);

    setPartQuantity('1');
    setPartCharge('0');
    setPartNote('');
    clearPartUnit();
  }

  async function addPayment() {
    if (!paymentAmount || Number(paymentAmount) <= 0) {
      onError('Enter a valid repair payment amount.');
      return;
    }

    await onAction(`/repairs/${detail.repair_id}/payment`, {
      method: paymentMethod,
      amount: paymentAmount,
      reference: paymentReference.trim() || null,
      payment_type: 'RECEIPT',
      idempotency_key: paymentKey,
    });
    notifyCashChanged();

    setPaymentAmount('');
    setPaymentReference('');
    setPaymentKey(crypto.randomUUID());
  }

  async function finalize() {
    if (!finalAmount || Number(finalAmount) < 0) {
      onError('Enter the final repair amount.');
      return;
    }

    await onAction(`/repairs/${detail.repair_id}/finalize`, {
      version: detail.version,
      final_amount: finalAmount,
      labour_amount: labourAmount || '0',
      repair_invoice_ref: invoiceRef.trim() || null,
      description_amount: descriptionAmount.trim() || null,
      hand_over_date: handoverDate || null,
    });
  }

  async function loadWarranty() {
    try {
      setWarranty(
        await api<any>(
          `/repairs/${encodeURIComponent(detail.repair_id)}/warranty`,
        ),
      );
    } catch (error) {
      onError((error as Error).message);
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
      `/repairs/${detail.repair_id}/part/${part.id}/damage-review?admin_password=${encodeURIComponent(pw)}`,
      { approve: true, reject_reason: null, version: detail.version },
    );
  }

  async function attachConsumable(itemId: string, quantity: string) {
    await onAction(`/repairs/${detail.repair_id}/consumable`, {
      item_id: itemId,
      quantity,
      notes: null,
    });
    toast.success('Consumable added');
  }

  async function removeConsumable(consumable: RepairConsumable) {
    const reason = await modal.prompt({
      title: 'Remove Consumable',
      message: 'Enter the reason for removing this consumable (stock will be restored).',
      placeholder: 'Reason',
      confirmText: 'Remove Consumable',
    });
    if (!reason?.trim()) return;
    await onAction(
      `/repairs/${detail.repair_id}/consumable/${consumable.id}/remove`,
      { reason: reason.trim() },
    );
    toast.success('Consumable removed');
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
  return (
    <div className="detail-card rp-detail-card">
      <div className="section-head">
        <div>
          <span className="eyebrow">REPAIR {detail.repair_no}</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
            <h3 style={{ margin: 0 }}>{[detail.device_brand, detail.model].filter(Boolean).join(' ') || 'Repair Job'}</h3>
            <span className={`status-badge ${STATUS_TONE[detail.status] ?? 'status-info'}`}>
              {statusLabel(detail.status)}
            </span>
          </div>
          <p className="muted" style={{ marginTop: 4 }}>
            {detail.customer_name || 'Walk-in customer'} · {detail.contact_no || 'No contact'} · v{detail.version}
          </p>
        </div>

        <div className="button-row">
          <button type="button" className="btn-secondary btn-sm" onClick={onPrint}>
            Print Job Sheet
          </button>
          <button type="button" className="btn-ghost btn-sm" onClick={() => void onReload()}>
            Reload
          </button>
        </div>
      </div>

      {detail.status === 'READY' && !detail.customer_notified_at && (
        <div className="rp-notify-banner" role="status">
          <div>
            <b>Call customer to collect</b>
            <span>{detail.contact_no ? `Contact: ${detail.contact_no}` : 'No phone number on file'}</span>
          </div>
          <button type="button" className="btn-primary btn-sm" onClick={() => void onNotify()}>
            Mark Customer Notified
          </button>
        </div>
      )}

      {detail.customer_notified_at && (
        <p className="muted" style={{ margin: '0.25rem 0 0', fontSize: 'var(--text-xs)' }}>
          Customer notified: <b>{formatDateTime(detail.customer_notified_at)}</b>
        </p>
      )}

      {detail.return_reason && (
        <div className="rp-return-reason">
          <b>Return / Unrepairable reason:</b> {detail.return_reason}
        </div>
      )}

      <div className="status-strip rp-status-strip">
        <div>
          <span>Estimate</span>
          <b>Rs. {money(detail.estimated_amount)}</b>
        </div>
        <div>
          <span>Final</span>
          <b>Rs. {money(detail.final_amount)}</b>
        </div>
        <div>
          <span>Outstanding</span>
          <b>Rs. {money(detail.outstanding)}</b>
        </div>
      </div>

      <div className="info-grid rp-info-grid">
        <div><span>Device</span><b>{[detail.device_brand, detail.model].filter(Boolean).join(' ') || '—'}</b></div>
        {detail.device_imei && <div><span>IMEI / Serial</span><b>{detail.device_imei}</b></div>}
        <div><span>Date In</span><b>{formatDateTime(detail.date_in)}</b></div>
        <div><span>Hand-over</span><b>{detail.hand_over_date || '—'}</b></div>
        <div><span>Reported Fault</span><b>{detail.reported_fault || '—'}</b></div>
        <div><span>Accessories</span><b>{detail.given_accessories || '—'}</b></div>
        <div><span>Warranty Period</span><b>{detail.warranty_period || '—'}</b></div>
        <div><span>Special Note</span><b>{detail.special_note || '—'}</b></div>
      </div>

      <h4>Workflow actions</h4>
      <div className="button-row rp-workflow-actions">
        {canMarkReady(detail.status) && (
          <button type="button" className="btn-primary btn-sm" onClick={() => void onStatus('READY')}>
            Mark Repair Success / Ready
          </button>
        )}

        {detail.status === 'READY' && (
          <button type="button" className="btn-primary btn-sm" onClick={() => void onDeliver()}>
            Collect &amp; Deliver
          </button>
        )}

        {!isTerminal && (
          <button type="button" className="btn-secondary btn-sm" onClick={() => void onUnrepairable()}>
            Return / Unrepairable
          </button>
        )}

        {(STATUS_FLOW[detail.status] ?? []).map((status) => (
          <button key={status} type="button" className="btn-ghost btn-sm" onClick={() => void onStatus(status)}>
            {statusLabel(status)}
          </button>
        ))}

        {!isTerminal && (
          <button type="button" className="btn-danger btn-sm" onClick={() => void onCancel()}>
            Cancel Repair
          </button>
        )}
      </div>

      <div className="section-divider" />

      <div className="section-head">
        <div>
          <h4>Parts used</h4>
          <p className="muted">
            Adding a part consumes FIFO stock. Removing a good part restores stock;
            damaged removals go through Admin damage review.
          </p>
        </div>
        {canEditConsumables && (
          <button
            type="button"
            className="btn-secondary btn-sm"
            onClick={() => setConsumablePickerOpen(true)}
          >
            Add Consumable
          </button>
        )}
      </div>

      <div className="form-grid compact">
        <input
          value={partSearch}
          onChange={(event) => setPartSearch(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void searchParts();
          }}
          placeholder="Search part / barcode / item code"
        />
        <button onClick={() => void searchParts()}>Find Part</button>
        <select aria-label="Part item" value={partItemId} onChange={(event) => selectPartItem(event.target.value)}>
          <option value="">Select part</option>
          {partItems.map((item) => (
            <option key={item.item_id} value={item.item_id}>
              {item.item_code} · {item.description}{partCompatText(item)} · Stock {item.stock ?? '—'}
            </option>
          ))}
        </select>
        <input
          {...intInputProps(partQuantity, setPartQuantity, 1)}
          placeholder="Qty"
        />
        <input
          {...moneyInputProps(partCharge, setPartCharge)}
          placeholder="Customer charge"
        />
        <input
          value={partNote}
          onChange={(event) => setPartNote(event.target.value)}
          placeholder="Part note"
        />
        <button disabled={!partItemId || selectedPartIsImei} onClick={() => void addPart()}>
          Use Part
        </button>
      </div>

      {selectedPartIsImei && (
        <p className="field-error" role="alert">IMEI-tracked items cannot be used as repair parts</p>
      )}

      {selectedPartIsIndividual && (
        <div className="repair-part-unit">
          {partUnit ? (
            <>
              <span className="unit-code-chip">{partUnit.serial_number}</span>
              <button type="button" className="ghost btn-sm" onClick={() => setUnitPickerOpen(true)}>Replace</button>
              <button type="button" className="ghost btn-sm" onClick={clearPartUnit}>Remove</button>
            </>
          ) : (
            <button type="button" className="btn-sm" onClick={() => setUnitPickerOpen(true)}>Select Unit</button>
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
                <button type="button" className="btn-sm" onClick={() => setUnitPickerOpen(true)}>
                  Select FIFO-next unit instead
                </button>
              )}
            </div>
          )}
          {partInlineError && <p className="field-error" role="alert">{partInlineError}</p>}
        </div>
      )}

      <div className="list-stack">
        {detail.parts.length === 0 && <p className="muted">No parts used yet.</p>}
        {detail.parts.map((part) => (
          <div className="stock-row" key={part.id}>
            <span>
              <b>{part.item_code || part.item_id}</b>
              {part.description ? ` · ${part.description}` : ''} · Qty {formatQty(part.quantity)} · {part.status}
              {(part.serial_number || part.serialized_unit_id) && (
                <> <span className="unit-code-chip">{part.serial_number || part.serialized_unit_id}</span></>
              )}
              {part.notes ? ` · ${part.notes}` : ''}
            </span>
            <span>
              <b>Rs. {money(part.charge_amount)}</b>{' '}
              {part.fifo_cost != null && <small>FIFO Rs. {money(part.fifo_cost)}</small>}
            </span>
            <div className="button-row">
              {part.status === 'USED' && (
                <>
                  <button
                    className="btn-sm"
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
                  <button onClick={() => void approveDamageReview(part)}>
                    Approve Damage/Loss
                  </button>
                  <button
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

      <div className="section-divider" />

      <h4>Consumables</h4>
      <p className="muted">
        Shop supplies used during this repair. They are deducted from stock as internal use
        and are not added to the customer bill.
      </p>
      <div className="list-stack">
        {(detail.consumables ?? []).length === 0 && <p className="muted">No consumables used yet.</p>}
        {(detail.consumables ?? []).map((consumable) => (
          <div className="stock-row" key={consumable.id}>
            <span>
              <b>{consumable.item_code || consumable.item_id}</b>
              {consumable.description ? ` · ${consumable.description}` : ''} · Qty {formatQty(consumable.quantity)}
              {consumable.notes ? ` · ${consumable.notes}` : ''}
            </span>
            {isAdmin && consumable.fifo_cost != null && (
              <span><small>FIFO Rs. {money(consumable.fifo_cost)}</small></span>
            )}
            {canEditConsumables && (
              <button
                type="button"
                className="btn-danger btn-sm"
                onClick={() => void removeConsumable(consumable)}
              >
                Remove
              </button>
            )}
          </div>
        ))}
      </div>

      <div className="section-divider" />

      <h4>Labor charge</h4>
      <p className="muted">Add labour without a physical part — no FIFO stock is consumed.</p>
      <div className="form-grid compact">
        <input
          {...moneyInputProps(labourChargeAmount, setLabourChargeAmount)}
          placeholder="Labour charge (Rs.)"
          aria-label="Labour charge amount"
        />
        <button type="button" onClick={addLabourCharge} disabled={!labourChargeAmount.trim()}>
          Add Labor Charge
        </button>
        <span className="muted">Labour so far: Rs. {money(labourAmount || '0')}</span>
      </div>

      <div className="section-divider" />

      <h4>Final amount</h4>
      <div className="form-grid compact">
        <input
          {...moneyInputProps(finalAmount, setFinalAmount)}
          placeholder="Final repair amount"
        />
        <input
          {...moneyInputProps(labourAmount, setLabourAmount)}
          placeholder="Labour amount"
        />
        <input
          value={invoiceRef}
          onChange={(event) => setInvoiceRef(event.target.value)}
          placeholder="Repair invoice reference"
        />
        <input
          value={descriptionAmount}
          onChange={(event) => setDescriptionAmount(event.target.value)}
          placeholder="Description / amount note"
        />
        <input
          type="date"
          value={handoverDate}
          onChange={(event) => setHandoverDate(event.target.value)}
        />
        <button onClick={() => void finalize()}>Finalize Amount</button>
      </div>

      <div className="section-divider" />

      <h4>Payments</h4>
      <div className="list-stack">
        {detail.payments.length === 0 && <p className="muted">No repair payments yet.</p>}
        {detail.payments.map((payment) => (
          <div className="stock-row" key={payment.id}>
            <span>
              <b>{payment.method}</b> · {payment.payment_type} ·{' '}
              {payment.proof_no || 'No proof number'}
              {payment.reference ? ` · ${payment.reference}` : ''}
            </span>
            <span>Rs. {money(payment.amount)}</span>
            {payment.proof_no && (
              <button
                className="btn-sm"
                onClick={async () => {
                  try {
                    await api(`/documents/REPAIR_PAYMENT/${payment.id}/reprint`, {
                      method: 'POST',
                    });
                  } catch (error) {
                    onError((error as Error).message);
                  }
                }}
              >
                Reprint Proof
              </button>
            )}
            {isAdmin && payment.payment_type === 'RECEIPT' && !detail.payments.some((x) => x.reversal_of_id === payment.id) && (
              <button className="btn-danger btn-sm" onClick={() => void reversePayment(payment)}>
                Reverse / Refund
              </button>
            )}
          </div>
        ))}
      </div>

      <div className="form-grid compact">
        <select value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value)}>
          <option value="CASH">Cash</option>
          <option value="CARD">Card</option>
          <option value="ONLINE">Online</option>
        </select>
        <input
          {...moneyInputProps(paymentAmount, setPaymentAmount)}
          placeholder="Payment amount"
        />
        <input
          value={paymentReference}
          onChange={(event) => setPaymentReference(event.target.value)}
          placeholder="Reference"
        />
        <button onClick={() => void addPayment()}>Add Payment</button>
      </div>

      <div className="section-divider" />

      <div className="section-head">
        <div>
          <h4>Repair warranty</h4>
          <p className="muted">
            Warranty starts from the hand-over/finalization date when a valid repair warranty period exists.
          </p>
        </div>
        <button onClick={() => void loadWarranty()}>Check Warranty</button>
      </div>

      {warranty && (
        <div className="success-banner">
          <b>{warranty.status}</b> · {warranty.start_date} →{' '}
          {warranty.expiry_date || 'No expiry'} · {warranty.warranty_period}
        </div>
      )}

      <div className="section-divider" />

      <h4>Timeline</h4>
      {timeline.length === 0 ? (
        <p className="muted">No timeline events recorded yet.</p>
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
      {consumablePickerOpen && (
        <ConsumablePickerModal
          repairId={detail.repair_id}
          onAttach={attachConsumable}
          onClose={() => setConsumablePickerOpen(false)}
          onError={onError}
        />
      )}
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

function formatDateTime(value?: string | null) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}