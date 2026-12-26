import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api/client';
import { Icon } from '../../components/Icon';
import { money } from '../../services/money';
import { moneyInputProps } from '../../utils/numberInput';
import { formatPhoneDisplay } from '../../utils/phone';
import { todayLocal } from '../../utils/date';
import { printHtml } from '../../lib/printHtml';
import { notifyCashChanged } from '../../lib/cashEvents';
import { useModal } from '../../ui/modals';
import { Modal } from '../../ui/Modal';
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

export function RepairHistory({
  isAdmin = false,
  onError,
  embedded = false,
  refreshKey = 0,
}: {
  isAdmin?: boolean;
  onError: (message: string) => void;
  embedded?: boolean;
  refreshKey?: number;
}) {
  const modal = useModal();
  const [rows, setRows] = useState<RepairRow[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [offset, setOffset] = useState(0);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [quickOnly, setQuickOnly] = useState(false);
  const [loading, setLoading] = useState(false);
  const [selectedId, setSelectedId] = useState('');
  const [detail, setDetail] = useState<RepairDetail | null>(null);
  const [timeline, setTimeline] = useState<RepairTimelineEvent[]>([]);
  const [returnHandoverDate, setReturnHandoverDate] = useState(todayLocal());
  const [refundAmount, setRefundAmount] = useState('0');
  const [refundMethod, setRefundMethod] = useState<'CASH' | 'CARD' | 'ONLINE'>('CASH');
  const [refundReference, setRefundReference] = useState('');
  const [handoverBusy, setHandoverBusy] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  async function fetchPage(nextOffset: number, append: boolean, searchTerm: string, statusVal: string, onlyQuick = quickOnly) {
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
      if (onlyQuick) params.set('quick_only', 'true');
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

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void fetchPage(0, false, query, statusFilter, quickOnly);
    }, 300);
    return () => {
      window.clearTimeout(timer);
      abortRef.current?.abort();
    };
  }, [query, statusFilter, quickOnly, refreshKey]);

  useEffect(() => {
    if (!detail) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setDetail(null);
        setSelectedId('');
      }
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [detail]);

  const counts = useMemo(() => {
    let delivered = 0;
    let returned = 0;
    let cancelled = 0;
    for (const r of rows) {
      const s = String(r.status || '').toUpperCase();
      if (s === 'DELIVERED') delivered += 1;
      else if (s === 'RETURNED TO CUSTOMER') returned += 1;
      else if (s === 'CANCELLED') cancelled += 1;
    }
    return { delivered, returned, cancelled };
  }, [rows]);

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
      const adv = Number(res.advance_paid ?? 0);
      setRefundAmount(adv > 0 ? adv.toFixed(2) : '0');
      setRefundMethod('CASH');
      setRefundReference('');
    } catch (e) {
      onError((e as Error).message);
    }
  }

  async function voidQuickRepair(row: RepairRow) {
    if (!isAdmin) return;
    const reason = await modal.prompt({
      title: `Void Quick Repair (${row.repair_no})`,
      message: 'Enter reason for voiding. Any received payment will be reversed and audited.',
      placeholder: 'Reason for void',
      confirmText: 'Continue',
    });
    if (!reason?.trim()) return;
    const password = await modal.prompt({
      title: 'Admin re-authentication',
      message: 'Enter admin password to void this quick repair',
      placeholder: 'Password',
      confirmText: 'Void',
      type: 'password',
    });
    if (!password) return;
    try {
      await api(
        `/repairs/${encodeURIComponent(row.repair_id)}/void?reason=${encodeURIComponent(reason.trim())}&admin_password=${encodeURIComponent(password)}${row.version ? `&version=${row.version}` : ''}`,
        { method: 'POST' },
      );
      notifyCashChanged();
      toast.success('Quick repair voided');
      await fetchPage(0, false, query, statusFilter, quickOnly);
      if (detail?.repair_id === row.repair_id) await loadDetail(row.repair_id);
    } catch (e) {
      onError((e as Error).message);
    }
  }

  async function completeReturnedHandover() {
    if (!detail || handoverBusy) return;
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
      await api(`/repairs/${encodeURIComponent(detail.repair_id)}/handover-return`, {
        method: 'POST',
        body: JSON.stringify({
          version: detail.version,
          hand_over_date: returnHandoverDate || todayLocal(),
          refund_amount: refNum > 0 ? refNum.toFixed(2) : null,
          refund_method: refNum > 0 ? refundMethod : null,
          refund_reference: refNum > 0 ? (refundReference.trim() || null) : null,
        }),
      });
      if (refNum > 0 && refundMethod === 'CASH') notifyCashChanged();
      toast.success(refNum > 0 ? `Handover complete — refunded Rs. ${refNum.toFixed(2)}` : 'Returned device handover date saved');
      await loadDetail(detail.repair_id);
      await fetchPage(0, false, query, statusFilter, quickOnly);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setHandoverBusy(false);
    }
  }

  function closeDrawer() {
    setDetail(null);
    setSelectedId('');
  }

  return (
    <section className={embedded ? 'rh-workspace rh-embedded' : 'rh-workspace'}>
      <div className={embedded ? 'rh-shell rh-shell-embedded' : 'glass panel rh-shell'}>
        {!embedded && (
          <div className="rp-header">
            <div className="rp-header-text">
              <span className="rp-eyebrow">SERVICE ARCHIVE</span>
              <h2>Repair History</h2>
              <p className="muted">
                Delivered, returned (unrepairable), and cancelled repairs with live search and pagination.
              </p>
            </div>
            <div className="repairs-head-actions">
              <span className="rp-count-pill">{total} record{total === 1 ? '' : 's'}</span>
              <button
                type="button"
                className="btn-secondary btn-sm"
                disabled={loading}
                onClick={() => void fetchPage(0, false, query, statusFilter)}
              >
                <Icon name="refresh" size={14} />
                <span>{loading ? 'Refreshing…' : 'Refresh'}</span>
              </button>
            </div>
          </div>
        )}

        <div className="rh-kpi-strip">
          <div className="rp-kpi-tile"><span>Total Matching</span><b>{total}</b></div>
          <div className="rp-kpi-tile"><span>Delivered</span><b>{counts.delivered}</b></div>
          <div className="rp-kpi-tile"><span>Returned</span><b>{counts.returned}</b></div>
          <div className="rp-kpi-tile"><span>Cancelled</span><b>{counts.cancelled}</b></div>
        </div>

        <div className="repairs-toolbar">
          <div className="rp-search-wrap">
            <Icon name="search" size={16} className="rp-search-icon" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search invoice ref, repair no, customer, phone, brand, model, IMEI..."
              aria-label="Search repair history"
            />
          </div>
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
          <label className="check" style={{ whiteSpace: 'nowrap', display: 'flex', alignItems: 'center', gap: 6 }}>
            <input type="checkbox" checked={quickOnly} onChange={(e) => setQuickOnly(e.target.checked)} />
            Quick Repairs only
          </label>
          {(query.trim() || statusFilter !== 'ALL' || quickOnly) && (
            <button
              type="button"
              className="btn-ghost btn-sm"
              onClick={() => {
                setQuery('');
                setStatusFilter('ALL');
                setQuickOnly(false);
              }}
            >
              Clear
            </button>
          )}
        </div>

        <div className="rh-table-wrap">
          {rows.length === 0 && !loading ? (
            <div className="rp-empty-card">
              <span className="rp-empty-icon" aria-hidden="true">
                <Icon name="empty-search" size={24} />
              </span>
              <b>No repair history found</b>
              <span className="muted">Try a different search term or status filter.</span>
            </div>
          ) : (
            <table className="data-table data-table--interactive rh-table">
              <thead>
                <tr>
                  <th>Repair No</th>
                  <th>Invoice Ref</th>
                  <th>Customer</th>
                  <th>Device</th>
                  <th>Status</th>
                  <th>Hand-over</th>
                  <th className="rh-num">Final / Out.</th>
                  <th className="rh-actions-col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const status = String(row.status || '').toUpperCase();
                  const isSelected = selectedId === row.repair_id;
                  const displayPhone = formatPhoneDisplay(row.contact_no, row.contact_no_normalized);
                  const outstandingNum = Number(row.outstanding ?? 0);
                  return (
                    <tr
                      key={row.repair_id}
                      className={isSelected ? 'rh-row-selected glass-selected' : undefined}
                      tabIndex={0}
                      onClick={() => void loadDetail(row.repair_id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          void loadDetail(row.repair_id);
                        }
                      }}
                    >
                      <td>
                        <div className="rh-cell-stack">
                          <span className="rp-job-no">{row.repair_no}</span>
                          {row.is_quick_repair && (
                            <span className="status-badge status-info" style={{ width: 'fit-content' }}>
                              Quick · {row.quick_service_type || 'SERVICE'}
                            </span>
                          )}
                        </div>
                      </td>
                      <td>
                        {row.repair_invoice_ref ? (
                          <span className="rp-inv-badge">{row.repair_invoice_ref}</span>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      <td>
                        <div className="rh-cell-stack">
                          <b>{row.customer_name || 'Walk-in customer'}</b>
                          <small className="muted">{displayPhone || 'No contact'}</small>
                        </div>
                      </td>
                      <td>
                        <div className="rh-cell-stack">
                          <span>{[row.device_brand, row.model].filter(Boolean).join(' ') || 'Device not specified'}</span>
                          {row.device_imei && <small className="muted rp-mono">{row.device_imei}</small>}
                        </div>
                      </td>
                      <td>
                        <span className={`status-badge ${STATUS_TONE[status] ?? 'status-neutral'}`}>
                          {statusLabel(status)}
                        </span>
                      </td>
                      <td className="rh-date-cell">{row.hand_over_date || formatDate(row.date_in)}</td>
                      <td className="rh-num">
                        <div className="rh-cell-stack rh-align-end">
                          <b>Rs. {money(row.final_amount ?? row.total_amount)}</b>
                          {Number(row.discount_amount ?? 0) > 0 && (
                            <small className="rp-disc-tag">Disc. Rs. {money(row.discount_amount)}</small>
                          )}
                          <small className={outstandingNum > 0 ? 'rp-amount-due' : 'muted'}>
                            {outstandingNum > 0 ? `Due Rs. ${money(row.outstanding)}` : 'Settled'}
                          </small>
                        </div>
                      </td>
                      <td className="rh-actions-col" onClick={(e) => e.stopPropagation()}>
                        <div className="rh-row-actions">
                          <button
                            type="button"
                            className="btn-ghost btn-sm"
                            onClick={() => void loadDetail(row.repair_id)}
                          >
                            View
                          </button>
                          <button
                            type="button"
                            className="btn-secondary btn-sm"
                            onClick={() => void printHtml(jobSheetHTML(row), { onError })}
                          >
                            Reprint Job Sheet
                          </button>
                          {isAdmin && row.is_quick_repair && status !== 'CANCELLED' && (
                            <button
                              type="button"
                              className="btn-danger btn-sm"
                              onClick={() => void voidQuickRepair(row)}
                            >
                              Void
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        <div className="rh-footer">
          <span className="muted">
            Showing {rows.length} of {total} record{total === 1 ? '' : 's'}
          </span>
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
      </div>

      {detail && (
        <Modal
          overlayClassName="modal-overlay drawer-overlay"
          zIndex={9990}
          role="dialog"
          ariaModal
          ariaLabel={`Repair ${detail.repair_no}`}
          onBackdropClick={closeDrawer}
        >
          <div className="drawer-card rh-drawer-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div className="rp-detail-title-group">
                <div className="rp-detail-eyebrow-row">
                  <span className="rp-eyebrow">REPAIR {detail.repair_no}</span>
                  {detail.repair_invoice_ref && (
                    <span className="rp-inv-badge">{detail.repair_invoice_ref}</span>
                  )}
                </div>
                <div className="rp-detail-name-row">
                  <h3>{[detail.device_brand, detail.model].filter(Boolean).join(' ') || 'Repair Job'}</h3>
                  <span className={`status-badge ${STATUS_TONE[detail.status] ?? 'status-neutral'}`}>
                    {statusLabel(detail.status)}
                  </span>
                </div>
              </div>
              <button type="button" className="modal-close" aria-label="Close repair details" onClick={closeDrawer}>
                <Icon name="close-x" size={16} />
              </button>
            </div>

            <div className="modal-body rh-drawer-body">
              <div className="rp-kpi-grid rp-kpi-grid-4">
                <div className="rp-kpi-tile"><span>Labour</span><b>Rs. {money(detail.labour_amount)}</b></div>
                <div className={`rp-kpi-tile${Number(detail.discount_amount ?? 0) > 0 ? ' is-disc' : ''}`}><span>Discount</span><b>Rs. {money(detail.discount_amount ?? 0)}</b></div>
                <div className="rp-kpi-tile"><span>Final</span><b>Rs. {money(detail.final_amount ?? detail.total_amount)}</b></div>
                <div className={`rp-kpi-tile ${Number(detail.outstanding ?? 0) > 0 ? 'is-due' : 'is-clear'}`}>
                  <span>Outstanding</span>
                  <b>Rs. {money(detail.outstanding)}</b>
                </div>
              </div>

              {detail.return_reason && (
                <div className="rp-return-reason">
                  <b>Return / Unrepairable reason:</b> {detail.return_reason}
                </div>
              )}

              <div className="rp-section-card">
                <h4 className="rp-section-title">Customer &amp; device</h4>
                <div className="rp-info-grid">
                  <div className="rp-info-cell"><span>Customer</span><b>{detail.customer_name || 'Walk-in customer'}</b></div>
                  <div className="rp-info-cell"><span>Phone</span><b>{formatPhoneDisplay(detail.contact_no, detail.contact_no_normalized) || 'No contact'}</b></div>
                  <div className="rp-info-cell"><span>Invoice Ref</span><b>{detail.repair_invoice_ref || '—'}</b></div>
                  {detail.device_imei && <div className="rp-info-cell"><span>IMEI / Serial</span><b className="rp-mono">{detail.device_imei}</b></div>}
                  <div className="rp-info-cell"><span>Date In</span><b>{formatDateTime(detail.date_in)}</b></div>
                  <div className="rp-info-cell"><span>Hand-over</span><b>{detail.hand_over_date || '—'}</b></div>
                  <div className="rp-info-cell"><span>Warranty</span><b>{detail.warranty_period || 'NONE'}</b></div>
                  <div className="rp-info-cell rp-info-span-2"><span>Reported Fault</span><b>{detail.reported_fault || '—'}</b></div>
                  {detail.special_note && <div className="rp-info-cell rp-info-span-full"><span>Special Note</span><b>{detail.special_note}</b></div>}
                </div>
              </div>

              {detail.status === 'RETURNED TO CUSTOMER' && (
                <div className="rp-section-card rp-handover-card">
                  <h4 className="rp-section-title">Returned Device Handover</h4>
                  <p className="muted">Update hand-over date and refund any advance paid.</p>
                  <div className="rp-field-grid">
                    <label className="rp-field">
                      <span>Hand-over date</span>
                      <input type="date" value={returnHandoverDate} onChange={(e) => setReturnHandoverDate(e.target.value)} />
                    </label>
                    <div className="rp-field">
                      <span>Advance Paid</span>
                      <b>Rs. {money(detail.advance_paid ?? 0)}</b>
                    </div>
                  </div>
                  {Number(detail.advance_paid ?? 0) > 0 && (
                    <div className="rp-field-grid" style={{ marginTop: 'var(--space-2)' }}>
                      <label className="rp-field">
                        <span>Refund Amount (Rs.)</span>
                        <input {...moneyInputProps(refundAmount, setRefundAmount)} placeholder="0.00" />
                      </label>
                      <label className="rp-field">
                        <span>Refund Method</span>
                        <select value={refundMethod} onChange={(e) => setRefundMethod(e.target.value as 'CASH' | 'CARD' | 'ONLINE')}>
                          <option value="CASH">Cash (drawer out)</option>
                          <option value="CARD">Card (non-cash)</option>
                          <option value="ONLINE">Online (non-cash)</option>
                        </select>
                      </label>
                      <label className="rp-field">
                        <span>Reference (optional)</span>
                        <input value={refundReference} onChange={(e) => setRefundReference(e.target.value)} placeholder="Receipt / ref" />
                      </label>
                    </div>
                  )}
                  <div className="rp-action-row" style={{ marginTop: 'var(--space-2)' }}>
                    <button type="button" className="btn-primary btn-sm" disabled={handoverBusy} onClick={() => void completeReturnedHandover()}>
                      {handoverBusy ? 'Saving…' : 'Handover Complete'}
                    </button>
                  </div>
                </div>
              )}

              <div className="rp-section-card">
                <h4 className="rp-section-title">Parts used</h4>
                <div className="rp-item-list">
                  {detail.parts.length === 0 && <p className="muted rp-list-empty">No parts recorded.</p>}
                  {detail.parts.map((p) => (
                    <div className="rp-line-row" key={p.id}>
                      <div className="rp-line-main">
                        <div className="rp-line-title">
                          <b>{p.item_code || 'Part'}</b>
                          {p.description ? ` · ${p.description}` : ''}
                          <span className="status-badge status-neutral">{p.status}</span>
                          {p.serial_number && <span className="unit-code-chip">{p.serial_number}</span>}
                        </div>
                        <small className="muted">Qty {p.quantity}</small>
                      </div>
                      <div className="rp-line-amount"><b>Rs. {money(p.charge_amount)}</b></div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="rp-section-card">
                <h4 className="rp-section-title">Payments</h4>
                <div className="rp-item-list">
                  {detail.payments.length === 0 && <p className="muted rp-list-empty">No payments recorded.</p>}
                  {detail.payments.map((pay) => (
                    <div className="rp-line-row" key={pay.id}>
                      <div className="rp-line-main">
                        <div className="rp-line-title">
                          <b>{pay.method}</b>
                          <span className={`status-badge ${pay.payment_type === 'REVERSAL' ? 'status-danger' : 'status-success'}`}>
                            {pay.payment_type}
                          </span>
                          {pay.proof_no && <span className="rp-mono muted">{pay.proof_no}</span>}
                        </div>
                        {pay.reference && <small className="muted">{pay.reference}</small>}
                      </div>
                      <div className="rp-line-amount"><b>Rs. {money(pay.amount)}</b></div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="rp-section-card">
                <h4 className="rp-section-title">Timeline</h4>
                {timeline.length === 0 ? (
                  <p className="muted rp-list-empty">No timeline events recorded.</p>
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
            </div>

            <div className="drawer-footer">
              <button type="button" className="btn-secondary btn-md" onClick={() => void printHtml(jobSheetHTML(detail), { onError })}>
                Reprint Job Sheet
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
