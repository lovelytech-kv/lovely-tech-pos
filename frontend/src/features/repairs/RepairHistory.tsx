import { useEffect, useRef, useState } from 'react';
import { api } from '../../api/client';
import { money } from '../../services/money';
import { formatPhoneDisplay } from '../../utils/phone';
import { todayLocal } from '../../utils/date';
import { printHtml } from '../../lib/printHtml';
import { toast } from '../../ui/toast';
import { jobSheetHTML, type RepairRow } from './RepairWorkspace';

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
  estimated_amount?: string | number | null;
  labour_amount?: string | number | null;
  warranty_period?: string | null;
  repair_invoice_ref?: string | null;
  description_amount?: string | null;
  parts: Array<{
    id: string;
    item_code?: string | null;
    description?: string | null;
    quantity: string | number;
    charge_amount: string | number;
    status: string;
    serial_number?: string | null;
  }>;
  payments: Array<{
    id: string;
    method: string;
    amount: string | number;
    payment_datetime?: string | null;
    reference?: string | null;
    proof_no?: string | null;
    payment_type: string;
  }>;
};

type PaginatedRepairs = {
  items: RepairRow[];
  total: number;
  limit: number;
  offset: number;
  has_more: boolean;
};

const PAGE_SIZE = 50;

const STATUS_TONE: Record<string, string> = {
  DELIVERED: 'status-success',
  'RETURNED TO CUSTOMER': 'status-neutral',
  CANCELLED: 'status-danger',
};

function statusLabel(status: string): string {
  const value = String(status || '').trim();
  if (!value) return 'Unknown';
  return value
    .toLowerCase()
    .split(/[\s_]+/)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function formatDate(value?: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString();
}

function formatDateTime(value?: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

export function RepairHistory({ onError }: { onError: (message: string) => void }) {
  const [rows, setRows] = useState<RepairRow[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [offset, setOffset] = useState(0);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [loading, setLoading] = useState(false);
  const [selectedId, setSelectedId] = useState('');
  const [detail, setDetail] = useState<RepairDetail | null>(null);
  const [timeline, setTimeline] = useState<RepairTimelineEvent[]>([]);
  const [returnHandoverDate, setReturnHandoverDate] = useState(todayLocal());
  const [handoverBusy, setHandoverBusy] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  async function fetchPage(nextOffset: number, append: boolean, searchTerm: string, statusVal: string) {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    try {
      const params = new URLSearchParams({
        scope: 'history',
        paginated: 'true',
        limit: String(PAGE_SIZE),
        offset: String(nextOffset),
      });
      if (searchTerm.trim()) params.set('q', searchTerm.trim());
      if (statusVal && statusVal !== 'ALL') params.set('status', statusVal);
      const res = await api<PaginatedRepairs>(`/repairs?${params.toString()}`, {
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      const items = Array.isArray(res?.items) ? res.items : [];
      setRows((prev) => (append ? [...prev, ...items] : items));
      setTotal(Number(res?.total ?? items.length));
      setHasMore(Boolean(res?.has_more));
      setOffset(nextOffset + items.length);
    } catch (e) {
      if (controller.signal.aborted) return;
      onError((e as Error).message);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  // Live 300ms debounced search & status filter
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void fetchPage(0, false, query, statusFilter);
    }, 300);
    return () => {
      window.clearTimeout(timer);
      abortRef.current?.abort();
    };
  }, [query, statusFilter]);

  async function loadDetail(repairId: string) {
    try {
      const [res, tl] = await Promise.all([
        api<RepairDetail>(`/repairs/${encodeURIComponent(repairId)}`),
        api<RepairTimelineEvent[]>(`/repairs/${encodeURIComponent(repairId)}/timeline`).catch(() => [] as RepairTimelineEvent[]),
      ]);
      setDetail(res);
      setTimeline(Array.isArray(tl) ? tl : []);
      setSelectedId(repairId);
      setReturnHandoverDate(res.hand_over_date || todayLocal());
    } catch (e) {
      onError((e as Error).message);
    }
  }

  async function completeReturnedHandover() {
    if (!detail || handoverBusy) return;
    setHandoverBusy(true);
    try {
      await api(`/repairs/${encodeURIComponent(detail.repair_id)}/handover-return`, {
        method: 'POST',
        body: JSON.stringify({
          version: detail.version,
          hand_over_date: returnHandoverDate || todayLocal(),
        }),
      });
      toast.success('Returned device handover date saved');
      await loadDetail(detail.repair_id);
      await fetchPage(0, false, query, statusFilter);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setHandoverBusy(false);
    }
  }

  return (
    <section className="repairs-workspace-root">
      <div className="glass panel repairs-shell">
        <div className="section-head repairs-head">
          <div>
            <span className="eyebrow">SERVICE ARCHIVE</span>
            <h2>Repair History</h2>
            <p className="muted">
              Delivered, returned (unrepairable), and cancelled repairs. Full server-side search and pagination.
            </p>
          </div>
          <div className="repairs-head-actions">
            <span className="feature-badge">{total} record{total === 1 ? '' : 's'}</span>
            <button
              type="button"
              className="btn-secondary btn-sm"
              disabled={loading}
              onClick={() => void fetchPage(0, false, query, statusFilter)}
            >
              {loading ? 'Refreshing…' : 'Refresh'}
            </button>
          </div>
        </div>

        <div className="repairs-toolbar">
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search invoice ref, repair no, customer, phone, brand, model, IMEI..."
            aria-label="Search repair history"
          />
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            aria-label="Filter repair history status"
          >
            <option value="ALL">All terminal statuses</option>
            <option value="DELIVERED">Delivered</option>
            <option value="RETURNED TO CUSTOMER">Returned / Unrepairable</option>
            <option value="CANCELLED">Cancelled</option>
          </select>
        </div>

        <div className="repairs-master-detail">
          <div className="repairs-list-pane">
            {rows.length === 0 && !loading && (
              <div className="empty-state repair-empty">
                <b>No repair history found</b>
                <span>Try a different search term or status filter.</span>
              </div>
            )}

            {rows.map((row) => {
              const status = String(row.status || '').toUpperCase();
              const isSelected = selectedId === row.repair_id;
              const displayPhone = formatPhoneDisplay(row.contact_no, row.contact_no_normalized);
              return (
                <article className={`rp-card ${isSelected ? 'selected' : ''}`} key={row.repair_id}>
                  <button type="button" className="rp-card-main" onClick={() => void loadDetail(row.repair_id)}>
                    <span className="rp-card-top">
                      <span className="rp-job-no">
                        {row.repair_no}
                        {row.repair_invoice_ref ? <small className="rp-inv-chip"> · {row.repair_invoice_ref}</small> : null}
                      </span>
                      <span className={`status-badge ${STATUS_TONE[status] ?? 'status-neutral'}`}>
                        {statusLabel(status)}
                      </span>
                    </span>
                    <span className="rp-customer">
                      <b>{row.customer_name || 'Walk-in customer'}</b>
                      <small>{displayPhone || 'No contact number'}</small>
                    </span>
                    <span className="rp-device">
                      {[row.device_brand, row.model].filter(Boolean).join(' ') || 'Device not specified'}
                    </span>
                    {row.device_imei && <span className="rp-imei">IMEI: {row.device_imei}</span>}
                    <span className="rp-card-meta">
                      <span>
                        <small>Hand-over</small>
                        <b>{row.hand_over_date || formatDate(row.date_in)}</b>
                      </span>
                      <span className="rp-card-outstanding">
                        <small>Final</small>
                        <b>Rs. {money(row.final_amount ?? row.total_amount)}</b>
                      </span>
                    </span>
                  </button>
                  <div className="rp-card-actions">
                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      onClick={() => void printHtml(jobSheetHTML(row), { onError })}
                    >
                      Reprint Job Sheet
                    </button>
                  </div>
                </article>
              );
            })}

            {hasMore && (
              <button
                type="button"
                className="btn-secondary btn-sm"
                disabled={loading}
                onClick={() => void fetchPage(offset, true, query, statusFilter)}
              >
                {loading ? 'Loading…' : `Load more (${total - rows.length} remaining)`}
              </button>
            )}
          </div>

          <div className="repairs-detail-pane">
            {detail ? (
              <div className="detail-card rp-detail-card">
                <div className="section-head">
                  <div>
                    <span className="eyebrow">
                      REPAIR {detail.repair_no}
                      {detail.repair_invoice_ref ? ` · INV ${detail.repair_invoice_ref}` : ''}
                    </span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                      <h3 style={{ margin: 0 }}>
                        {[detail.device_brand, detail.model].filter(Boolean).join(' ') || 'Repair Job'}
                      </h3>
                      <span className={`status-badge ${STATUS_TONE[detail.status] ?? 'status-neutral'}`}>
                        {statusLabel(detail.status)}
                      </span>
                    </div>
                    <p className="muted" style={{ marginTop: 4 }}>
                      {detail.customer_name || 'Walk-in customer'} · {formatPhoneDisplay(detail.contact_no, detail.contact_no_normalized) || 'No contact'}
                    </p>
                  </div>
                  <div className="button-row">
                    <button type="button" className="btn-secondary btn-sm" onClick={() => void printHtml(jobSheetHTML(detail), { onError })}>
                      Reprint Job Sheet
                    </button>
                  </div>
                </div>

                {detail.return_reason && (
                  <div className="rp-return-reason">
                    <b>Return / Unrepairable reason:</b> {detail.return_reason}
                  </div>
                )}

                <div className="status-strip rp-status-strip">
                  <div><span>Final</span><b>Rs. {money(detail.final_amount ?? detail.total_amount)}</b></div>
                  <div><span>Labour</span><b>Rs. {money(detail.labour_amount)}</b></div>
                  <div><span>Outstanding</span><b>Rs. {money(detail.outstanding)}</b></div>
                </div>

                <div className="info-grid rp-info-grid">
                  <div><span>Invoice Ref</span><b>{detail.repair_invoice_ref || '—'}</b></div>
                  <div><span>Device</span><b>{[detail.device_brand, detail.model].filter(Boolean).join(' ') || '—'}</b></div>
                  {detail.device_imei && <div><span>IMEI / Serial</span><b>{detail.device_imei}</b></div>}
                  <div><span>Date In</span><b>{formatDateTime(detail.date_in)}</b></div>
                  <div><span>Hand-over</span><b>{detail.hand_over_date || '—'}</b></div>
                  <div><span>Warranty</span><b>{detail.warranty_period || 'NONE'}</b></div>
                  <div><span>Reported Fault</span><b>{detail.reported_fault || '—'}</b></div>
                  <div><span>Special Note</span><b>{detail.special_note || '—'}</b></div>
                </div>

                {detail.status === 'RETURNED TO CUSTOMER' && (
                  <div className="rp-handover-panel">
                    <h4>Returned Device Handover</h4>
                    <p className="muted">Update hand-over date (no payment, no warranty, no stock movement).</p>
                    <div className="form-grid compact">
                      <label>
                        Hand-over date
                        <input
                          type="date"
                          value={returnHandoverDate}
                          onChange={(e) => setReturnHandoverDate(e.target.value)}
                        />
                      </label>
                      <button
                        type="button"
                        className="btn-primary btn-sm"
                        disabled={handoverBusy}
                        onClick={() => void completeReturnedHandover()}
                      >
                        {handoverBusy ? 'Saving…' : 'Handover Complete'}
                      </button>
                    </div>
                  </div>
                )}

                <h4>Parts used</h4>
                <div className="list-stack">
                  {detail.parts.length === 0 && <p className="muted">No parts recorded.</p>}
                  {detail.parts.map((p) => (
                    <div className="stock-row" key={p.id}>
                      <span>
                        <b>{p.item_code || 'Part'}</b>
                        {p.description ? ` · ${p.description}` : ''} · Qty {p.quantity} · {p.status}
                        {p.serial_number ? ` · ${p.serial_number}` : ''}
                      </span>
                      <span><b>Rs. {money(p.charge_amount)}</b></span>
                    </div>
                  ))}
                </div>

                <h4>Payments</h4>
                <div className="list-stack">
                  {detail.payments.length === 0 && <p className="muted">No payments recorded.</p>}
                  {detail.payments.map((pay) => (
                    <div className="stock-row" key={pay.id}>
                      <span>
                        <b>{pay.method}</b> · {pay.payment_type} · {pay.proof_no || '—'}
                        {pay.reference ? ` · ${pay.reference}` : ''}
                      </span>
                      <span>Rs. {money(pay.amount)}</span>
                    </div>
                  ))}
                </div>

                <h4>Timeline</h4>
                {timeline.length === 0 ? (
                  <p className="muted">No timeline events recorded.</p>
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
            ) : (
              <div className="empty-state rp-empty-detail">
                <b>Select a past repair</b>
                <span>Inspect parts, payments, invoice ref, warranty, and timeline, or reprint the job sheet.</span>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
