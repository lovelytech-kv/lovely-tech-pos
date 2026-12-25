import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api/client';
import { Icon } from '../../components/Icon';
import { notifyCashChanged } from '../../lib/cashEvents';
import { formatCurrency, formatQty, money, moneyPositive } from '../../services/money';
import { formatDateTimeLocal } from '../../utils/date';
import { moneyInputProps, intInputProps } from '../../utils/numberInput';
import { useMyPermissions } from '../../hooks/useMyPermissions';
import { Modal } from '../../ui/Modal';
import { toast } from '../../ui/toast';
import { formatPhoneDisplay } from '../../utils/phone';

type Props = { isAdmin: boolean; onError: (message: string) => void };

type SaleLine = {
  sale_line_id: string;
  item_id: string;
  item_code: string;
  description: string;
  quantity: string | number;
  final_total: string | number;
  serialized_unit_id?: string | null;
};

type ReturnLineDraft = SaleLine & { return_qty: string; condition: 'GOOD' | 'DAMAGED' };

type Sale = {
  sale_id: string;
  invoice_no: string;
  grand_total: string | number;
  customer_name?: string | null;
  customer_contact?: string | null;
  sale_datetime?: string | null;
  lines: SaleLine[];
};

type ReturnListItem = {
  return_id: string;
  return_no: string;
  entry_type: 'RETURN' | 'EXCHANGE' | string;
  exchange_no?: string | null;
  return_datetime: string;
  original_sale_id: string;
  invoice_no?: string | null;
  customer_name?: string | null;
  customer_contact?: string | null;
  cashier_name?: string | null;
  item_count: number;
  items_summary?: string | null;
  refund_total: string | number;
  return_charge: string | number;
  paid_total: string | number;
  remaining_refund: string | number;
  refund_status: 'PAID' | 'PARTIAL' | 'UNPAID' | string;
  refund_methods?: string[];
  status: string;
  reason?: string | null;
};

type ReturnListSummary = {
  total_count: number;
  return_count: number;
  exchange_count: number;
  total_refunded: string | number;
  pending_refund: string | number;
};

type ReturnListResponse = {
  items: ReturnListItem[];
  total: number;
  has_more: boolean;
  summary?: ReturnListSummary;
};

type ReturnInfo = {
  return_id: string;
  return_no: string;
  original_sale_id: string;
  invoice_no?: string | null;
  customer_name?: string | null;
  customer_contact?: string | null;
  cashier_name?: string | null;
  entry_type?: string | null;
  exchange_no?: string | null;
  return_datetime?: string | null;
  refund_total: string | number;
  return_charge: string | number;
  status: string;
  reason?: string | null;
  paid_total: string | number;
  remaining_refund: string | number;
  lines: Array<{
    return_line_id: string;
    item_id: string;
    item_code: string;
    description: string;
    quantity: string | number;
    refund_amount: string | number;
    condition: string;
  }>;
};

type RefundPayment = {
  payment_id: string;
  payment_method: string;
  amount: string | number;
  payment_datetime: string;
  reference?: string | null;
};

type ExchangeInvoiceOption = {
  sale_id: string;
  invoice_no: string;
  sale_datetime: string;
  grand_total: string | number;
  customer_name?: string | null;
  customer_contact?: string | null;
};

type ExchangeSaleLine = {
  sale_line_id: string;
  item_id: string;
  item_code: string;
  description: string;
  quantity: string | number;
  unit_price?: string | number | null;
  final_total: string | number;
  serialized_unit_id?: string | null;
};

type ExchangeSale = {
  sale_id: string;
  invoice_no: string;
  grand_total: string | number;
  lines: ExchangeSaleLine[];
};

type ExchangeReturnDraft = ExchangeSaleLine & {
  return_qty: string;
  condition: 'GOOD' | 'DAMAGED';
};

type ExchangeCatalogItem = {
  item_id: string;
  item_code: string;
  description: string;
  sale_price: string | number | null;
  stock: string | number;
  is_serialized: boolean;
};

type ExchangeSerialUnit = {
  serialized_unit_id: string;
  serial_number: string;
  status?: string;
};

type ExchangeNewLine = {
  key: string;
  item_id: string;
  item_code: string;
  description: string;
  quantity: string;
  unit_price: string;
  is_serialized: boolean;
  serialized_unit_id?: string | null;
  serial_unit_no?: string;
};

type ExchangeHistoryRow = {
  exchange_id: string;
  exchange_no: string;
  date: string;
  return_id?: string;
  return_no: string;
  invoice_no: string;
  return_value: string | number;
  new_sale_total: string | number;
  difference_amount: string | number;
  status: string;
  customer_name?: string | null;
  customer_contact?: string | null;
};

const PAGE_SIZE = 25;
const EXCHANGE_STEPS = ['Find invoice', 'Return items', 'New items', 'Review'] as const;

function customerText(name?: string | null, contact?: string | null): string {
  const fullName = (name || '').trim();
  const phone = formatPhoneDisplay(contact);
  if (fullName && phone) return `${fullName} · ${phone}`;
  return fullName || phone || 'Walk-in';
}

function refundStatusMeta(status: string): { label: string; className: string } {
  const normalized = (status || '').toUpperCase();
  if (normalized === 'PAID') return { label: 'Paid', className: 'ret-pill--success' };
  if (normalized === 'PARTIAL') return { label: 'Partial', className: 'ret-pill--warning' };
  return { label: 'Unpaid', className: 'ret-pill--danger' };
}

function entryTypeMeta(entryType?: string | null): { label: string; className: string } {
  const normalized = (entryType || '').toUpperCase();
  if (normalized === 'EXCHANGE') return { label: 'Exchange', className: 'ret-pill--info' };
  return { label: 'Return', className: 'ret-pill--neutral' };
}

function conditionMeta(condition: string): { label: string; className: string } {
  return (condition || '').toUpperCase() === 'DAMAGED'
    ? { label: 'Damaged', className: 'ret-pill--danger' }
    : { label: 'Good', className: 'ret-pill--success' };
}

function roundMoney(value: number): string {
  return money((Math.round(value * 100) / 100).toFixed(2));
}

export function ReturnsWorkspace({ isAdmin, onError }: Props) {
  const permissions = useMyPermissions();
  const canCreateReturn = isAdmin || (permissions ?? []).includes('RETURN_CREATE');

  const [activeTab, setActiveTab] = useState<'returns' | 'exchanges'>('returns');

  // List & filter state
  const [searchQuery, setSearchQuery] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [refundFilter, setRefundFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [page, setPage] = useState(0);

  const [returnsList, setReturnsList] = useState<ReturnListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [summary, setSummary] = useState<ReturnListSummary>({
    total_count: 0,
    return_count: 0,
    exchange_count: 0,
    total_refunded: '0.00',
    pending_refund: '0.00',
  });
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState('');

  // Detail drawer state
  const [selectedReturnId, setSelectedReturnId] = useState<string | null>(null);
  const [returnInfo, setReturnInfo] = useState<ReturnInfo | null>(null);
  const [refunds, setRefunds] = useState<RefundPayment[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [refundMethod, setRefundMethod] = useState('CASH');
  const [refundAmount, setRefundAmount] = useState('');
  const [refundReference, setRefundReference] = useState('');
  const [refundBusy, setRefundBusy] = useState(false);
  const [refundKey, setRefundKey] = useState(() => crypto.randomUUID());

  // Create Return modal state
  const [createOpen, setCreateOpen] = useState(false);
  const [saleQuery, setSaleQuery] = useState('');
  const [saleSuggestions, setSaleSuggestions] = useState<ExchangeInvoiceOption[]>([]);
  const [saleSuggestLoading, setSaleSuggestLoading] = useState(false);
  const [saleSearching, setSaleSearching] = useState(false);
  const [sale, setSale] = useState<Sale | null>(null);
  const [lines, setLines] = useState<ReturnLineDraft[]>([]);
  const [returnCharge, setReturnCharge] = useState('0.00');
  const [reason, setReason] = useState('');
  const [createBusy, setCreateBusy] = useState(false);
  const [returnKey, setReturnKey] = useState(() => crypto.randomUUID());

  // Exchange history + modal state
  const [exchangeOpen, setExchangeOpen] = useState(false);
  const [historyRows, setHistoryRows] = useState<ExchangeHistoryRow[]>([]);
  const [historyBusy, setHistoryBusy] = useState(false);

  const listSeqRef = useRef(0);
  const detailSeqRef = useRef(0);
  const debounceRef = useRef<number | null>(null);
  const saleSuggestAbortRef = useRef<AbortController | null>(null);
  const saleSuggestSeqRef = useRef(0);

  const loadReturnsList = useCallback(
    async (pageOverride?: number) => {
      if (!canCreateReturn) return;
      const seq = ++listSeqRef.current;
      const targetPage = pageOverride ?? page;
      setListLoading(true);
      setListError('');
      try {
        const params = new URLSearchParams();
        if (searchQuery.trim()) params.set('q', searchQuery.trim());
        if (dateFrom) params.set('date_from', dateFrom);
        if (dateTo) params.set('date_to', dateTo);
        if (statusFilter) params.set('status', statusFilter);
        if (typeFilter) params.set('entry_type', typeFilter);
        if (refundFilter) params.set('refund_status', refundFilter);
        params.set('limit', String(PAGE_SIZE));
        params.set('offset', String(targetPage * PAGE_SIZE));

        const data = await api<ReturnListResponse>(`/returns?${params.toString()}`);
        if (seq !== listSeqRef.current) return;
        const rows = Array.isArray(data?.items) ? data.items : [];
        const totalCount = Number(data?.total ?? rows.length);
        setReturnsList(rows);
        setTotal(totalCount);
        setSummary(
          data?.summary ?? {
            total_count: totalCount,
            return_count: rows.filter((r) => (r.entry_type || '').toUpperCase() !== 'EXCHANGE').length,
            exchange_count: rows.filter((r) => (r.entry_type || '').toUpperCase() === 'EXCHANGE').length,
            total_refunded: rows.reduce((s, r) => s + Number(r.refund_total || 0), 0).toFixed(2),
            pending_refund: rows.reduce((s, r) => s + Number(r.remaining_refund || 0), 0).toFixed(2),
          },
        );
      } catch (err) {
        if (seq !== listSeqRef.current) return;
        const message = (err as Error).message || 'Could not load returns.';
        setListError(message);
        setReturnsList([]);
      } finally {
        if (seq === listSeqRef.current) setListLoading(false);
      }
    },
    [canCreateReturn, dateFrom, dateTo, page, refundFilter, searchQuery, statusFilter, typeFilter],
  );

  const loadExchangeHistory = useCallback(async () => {
    if (!canCreateReturn) return;
    setHistoryBusy(true);
    try {
      const rows = await api<ExchangeHistoryRow[]>('/exchanges?limit=50');
      setHistoryRows(Array.isArray(rows) ? rows : []);
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setHistoryBusy(false);
    }
  }, [canCreateReturn, onError]);

  useEffect(() => {
    if (!canCreateReturn) return;
    if (debounceRef.current) window.clearTimeout(debounceRef.current);
    const delay = searchQuery ? 300 : 0;
    debounceRef.current = window.setTimeout(() => {
      void loadReturnsList();
    }, delay);
    return () => {
      if (debounceRef.current) window.clearTimeout(debounceRef.current);
    };
  }, [canCreateReturn, searchQuery, dateFrom, dateTo, statusFilter, typeFilter, refundFilter, page, loadReturnsList]);

  useEffect(() => {
    if (!canCreateReturn || !createOpen) return;
    const term = saleQuery.trim();
    if (!term || (sale && term.toLowerCase() === sale.invoice_no.toLowerCase())) {
      saleSuggestAbortRef.current?.abort();
      setSaleSuggestions([]);
      setSaleSuggestLoading(false);
      return;
    }
    const seq = ++saleSuggestSeqRef.current;
    const timer = window.setTimeout(async () => {
      saleSuggestAbortRef.current?.abort();
      const controller = new AbortController();
      saleSuggestAbortRef.current = controller;
      setSaleSuggestLoading(true);
      try {
        const rows = await api<ExchangeInvoiceOption[]>(
          `/sales/exchange-search?q=${encodeURIComponent(term)}`,
          { signal: controller.signal },
        );
        if (seq !== saleSuggestSeqRef.current || controller.signal.aborted) return;
        setSaleSuggestions(Array.isArray(rows) ? rows : []);
      } catch {
        if (seq !== saleSuggestSeqRef.current || controller.signal.aborted) return;
        setSaleSuggestions([]);
      } finally {
        if (seq === saleSuggestSeqRef.current && !controller.signal.aborted) setSaleSuggestLoading(false);
      }
    }, 300);
    return () => {
      window.clearTimeout(timer);
      saleSuggestAbortRef.current?.abort();
    };
  }, [canCreateReturn, createOpen, saleQuery, sale]);

  useEffect(() => {
    if (!canCreateReturn) return;
    void loadExchangeHistory();
  }, [canCreateReturn, loadExchangeHistory]);

  const findSale = useCallback(
    async (queryOverride?: string) => {
      const query = (queryOverride ?? saleQuery).trim();
      if (!query) {
        onError('Enter the completed sale ID or invoice number.');
        return;
      }
      setSaleSearching(true);
      try {
        const result = await api<Sale>(`/sales/${encodeURIComponent(query)}`);
        setSale(result);
        setSaleQuery(result.invoice_no);
        setLines((result.lines || []).map((line) => ({ ...line, return_qty: '0', condition: 'GOOD' })));
      } catch (err) {
        onError((err as Error).message);
      } finally {
        setSaleSearching(false);
      }
    },
    [onError, saleQuery],
  );

  // Pre-fill from Sales History "Return" button opens the Create Return modal immediately.
  useEffect(() => {
    if (!canCreateReturn) return;
    try {
      const prefill = localStorage.getItem('ltpos_return_prefill');
      if (prefill) {
        localStorage.removeItem('ltpos_return_prefill');
        setSaleQuery(prefill);
        setCreateOpen(true);
        void findSale(prefill);
      }
    } catch {
      // ignore storage errors
    }
  }, [canCreateReturn, findSale]);

  const openReturnDetail = useCallback(async (id: string) => {
    const normalized = id.trim();
    if (!normalized) return;
    const seq = ++detailSeqRef.current;
    setSelectedReturnId(normalized);
    setDetailLoading(true);
    setDetailError('');
    setRefundAmount('');
    setRefundReference('');
    try {
      const [info, payments] = await Promise.all([
        api<ReturnInfo>(`/returns/${encodeURIComponent(normalized)}`),
        api<RefundPayment[]>(`/returns/${encodeURIComponent(normalized)}/refund-payments`),
      ]);
      if (seq !== detailSeqRef.current) return;
      setReturnInfo(info);
      setRefunds(Array.isArray(payments) ? payments : []);
      if (Number(info.remaining_refund || 0) > 0) {
        setRefundAmount(money(info.remaining_refund));
      }
    } catch (err) {
      if (seq !== detailSeqRef.current) return;
      setDetailError((err as Error).message || 'Could not load return details.');
      setReturnInfo(null);
      setRefunds([]);
    } finally {
      if (seq === detailSeqRef.current) setDetailLoading(false);
    }
  }, []);

  function closeDetailDrawer() {
    detailSeqRef.current += 1;
    setSelectedReturnId(null);
    setReturnInfo(null);
    setRefunds([]);
    setDetailError('');
    setRefundAmount('');
    setRefundReference('');
  }

  function resetCreateForm() {
    saleSuggestAbortRef.current?.abort();
    setSaleQuery('');
    setSaleSuggestions([]);
    setSaleSuggestLoading(false);
    setSale(null);
    setLines([]);
    setReturnCharge('0.00');
    setReason('');
    setReturnKey(crypto.randomUUID());
  }

  function openCreateModal() {
    resetCreateForm();
    setCreateOpen(true);
  }

  function closeCreateModal() {
    if (createBusy) return;
    setCreateOpen(false);
  }

  function updateLine(lineId: string, patch: Partial<ReturnLineDraft>) {
    setLines((current) => current.map((line) => (line.sale_line_id === lineId ? { ...line, ...patch } : line)));
  }

  const grossSelectedTotal = useMemo(
    () =>
      lines.reduce((sum, line) => {
        if (!moneyPositive(line.return_qty)) return sum;
        const ratio = Number(line.return_qty) / Math.max(Number(line.quantity), 1);
        return sum + Number(line.final_total) * ratio;
      }, 0),
    [lines],
  );

  const estimatedNetRefund = Math.max(0, grossSelectedTotal - Number(returnCharge || 0));

  async function completeReturn() {
    if (createBusy || !sale) return;
    const selected = lines.filter((line) => moneyPositive(line.return_qty));
    if (!selected.length) {
      onError('Select at least one item and enter a return quantity.');
      return;
    }
    const invalid = selected.find((line) => Number(line.return_qty) > Number(line.quantity));
    if (invalid) {
      onError(`Return quantity cannot exceed sold quantity for ${invalid.item_code}.`);
      return;
    }
    if (!reason.trim()) {
      onError('A return reason is required.');
      return;
    }

    try {
      setCreateBusy(true);
      const result = await api<{ return_id: string; return_no: string }>('/returns', {
        method: 'POST',
        body: JSON.stringify({
          idempotency_key: returnKey,
          original_sale_id: sale.sale_id,
          lines: selected.map((line) => ({
            sale_line_id: line.sale_line_id,
            quantity: String(line.return_qty),
            condition: line.condition,
            serialized_unit_id: line.serialized_unit_id || null,
            warranty_type: null,
            warranty_duration_value: null,
            warranty_custom_rule: null,
          })),
          return_charge: String(returnCharge || '0'),
          reason: reason.trim(),
          admin_override: isAdmin,
        }),
      });
      setReturnKey(crypto.randomUUID());
      notifyCashChanged();
      toast.success(`Return ${result.return_no} created.`);
      setCreateOpen(false);
      resetCreateForm();
      setActiveTab('returns');
      setPage(0);
      await loadReturnsList(0);
      await openReturnDetail(result.return_id);
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setCreateBusy(false);
    }
  }

  async function recordRefund() {
    if (!returnInfo || refundBusy) return;
    if (!moneyPositive(refundAmount)) {
      onError('Enter a valid refund amount.');
      return;
    }
    if (Number(refundAmount) > Number(returnInfo.remaining_refund)) {
      onError('Refund amount cannot exceed the remaining refund.');
      return;
    }
    try {
      setRefundBusy(true);
      await api(`/returns/${encodeURIComponent(returnInfo.return_id)}/refund-payment`, {
        method: 'POST',
        body: JSON.stringify({
          idempotency_key: refundKey,
          payment_method: refundMethod,
          amount: refundAmount,
          reference: refundReference.trim() || null,
        }),
      });
      setRefundKey(crypto.randomUUID());
      notifyCashChanged();
      toast.success('Refund payment recorded.');
      await Promise.all([openReturnDetail(returnInfo.return_id), loadReturnsList()]);
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setRefundBusy(false);
    }
  }

  const hasFilters = Boolean(searchQuery || dateFrom || dateTo || typeFilter || refundFilter || statusFilter);

  function clearFilters() {
    setSearchQuery('');
    setDateFrom('');
    setDateTo('');
    setTypeFilter('');
    setRefundFilter('');
    setStatusFilter('');
    setPage(0);
  }

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const rangeStart = total === 0 ? 0 : page * PAGE_SIZE + 1;
  const rangeEnd = Math.min(total, (page + 1) * PAGE_SIZE);

  // Close drawer/create modal on Escape
  useEffect(() => {
    if (!selectedReturnId && !createOpen) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        if (createOpen && !createBusy) {
          event.preventDefault();
          setCreateOpen(false);
        } else if (selectedReturnId) {
          event.preventDefault();
          closeDetailDrawer();
        }
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [createBusy, createOpen, selectedReturnId]);

  if (!canCreateReturn) {
    return (
      <section className="ret-workspace">
        <div className="glass panel ret-empty-gate">
          <div className="ret-page-header">
            <div>
              <span className="eyebrow">AFTER-SALES</span>
              <h2>Returns &amp; Exchanges</h2>
              <p className="muted">
                Returns and exchanges require the <b>RETURN_CREATE</b> permission. Ask an Admin to grant it, then sign in again.
              </p>
            </div>
          </div>
          <div className="empty-state">
            <b>Returns unavailable</b>
            <span>Your account does not currently have permission to create returns.</span>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="ret-workspace">
      {/* Page Header */}
      <div className="glass panel ret-header-card">
        <div className="ret-page-header">
          <div className="ret-page-title">
            <span className="eyebrow">AFTER-SALES</span>
            <h2>Returns &amp; Exchanges</h2>
            <p className="muted">Track customer returns, record refund payments, and process item exchanges in one place.</p>
          </div>
          <div className="ret-header-actions">
            <button
              type="button"
              className="btn-secondary btn-md"
              onClick={() => setExchangeOpen(true)}
            >
              <Icon name="return-undo" size={16} /> Process Exchange
            </button>
            <button
              type="button"
              className="btn-primary btn-md"
              onClick={openCreateModal}
            >
              <Icon name="plus" size={16} /> Create Return
            </button>
          </div>
        </div>

        {/* KPI Strip */}
        <div className="ret-kpi-grid">
          <div className="ret-kpi-card is-neutral">
            <span className="ret-kpi-label">Total records</span>
            <b className="ret-kpi-value" title={String(summary.total_count)}>{summary.total_count}</b>
            <small className="muted">
              {summary.return_count} returns · {summary.exchange_count} exchanges
            </small>
          </div>
          <div className="ret-kpi-card is-success">
            <span className="ret-kpi-label">Total refunded</span>
            <b className="ret-kpi-value" title={formatCurrency(summary.total_refunded)}>{formatCurrency(summary.total_refunded)}</b>
            <small className="muted">Filtered return total</small>
          </div>
          <div className={`ret-kpi-card${Number(summary.pending_refund || 0) > 0 ? ' is-warning' : ' is-success'}`}>
            <span className="ret-kpi-label">Pending refund</span>
            <b className="ret-kpi-value" title={formatCurrency(summary.pending_refund)}>{formatCurrency(summary.pending_refund)}</b>
            <small className="muted">
              {Number(summary.pending_refund || 0) > 0 ? 'Awaiting payout' : 'All settled'}
            </small>
          </div>
          <div className="ret-kpi-card is-info">
            <span className="ret-kpi-label">Recent exchanges</span>
            <b className="ret-kpi-value" title={String(historyRows.length)}>{historyRows.length}</b>
            <small className="muted">Atomic return + replacement</small>
          </div>
        </div>

        {/* Sub-view Tabs */}
        <div className="ret-view-tabs" role="tablist" aria-label="Returns view">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'returns'}
            className={`ret-view-tab${activeTab === 'returns' ? ' is-active' : ''}`}
            onClick={() => setActiveTab('returns')}
          >
            Returns <span className="ret-tab-count">{total}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'exchanges'}
            className={`ret-view-tab${activeTab === 'exchanges' ? ' is-active' : ''}`}
            onClick={() => setActiveTab('exchanges')}
          >
            Exchanges <span className="ret-tab-count">{historyRows.length}</span>
          </button>
        </div>
      </div>

      {activeTab === 'returns' ? (
        <div className="glass panel ret-list-card">
          {/* Toolbar */}
          <div className="ret-toolbar">
            <div className="ret-search-box">
              <Icon name="search" size={16} className="ret-search-icon" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => { setSearchQuery(e.target.value); setPage(0); }}
                placeholder="Search return #, invoice #, customer, phone, item or reason…"
                aria-label="Search returns"
              />
            </div>
            <div className="ret-filters">
              <select
                value={typeFilter}
                onChange={(e) => { setTypeFilter(e.target.value); setPage(0); }}
                aria-label="Filter by type"
              >
                <option value="">All types</option>
                <option value="RETURN">Return</option>
                <option value="EXCHANGE">Exchange</option>
              </select>
              <select
                value={refundFilter}
                onChange={(e) => { setRefundFilter(e.target.value); setPage(0); }}
                aria-label="Filter by refund status"
              >
                <option value="">All refunds</option>
                <option value="PAID">Paid</option>
                <option value="PARTIAL">Partial</option>
                <option value="UNPAID">Unpaid</option>
              </select>
              <select
                value={statusFilter}
                onChange={(e) => { setStatusFilter(e.target.value); setPage(0); }}
                aria-label="Filter by status"
              >
                <option value="">All statuses</option>
                <option value="COMPLETED">Completed</option>
              </select>
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => { setDateFrom(e.target.value); setPage(0); }}
                aria-label="From date"
                title="From date"
              />
              <input
                type="date"
                value={dateTo}
                onChange={(e) => { setDateTo(e.target.value); setPage(0); }}
                aria-label="To date"
                title="To date"
              />
              {hasFilters && (
                <button type="button" className="btn-ghost btn-sm" onClick={clearFilters}>
                  Clear filters
                </button>
              )}
              <button
                type="button"
                className="btn-secondary btn-sm"
                onClick={() => void loadReturnsList()}
                disabled={listLoading}
              >
                <Icon name="refresh" size={14} /> {listLoading ? 'Refreshing…' : 'Refresh'}
              </button>
            </div>
          </div>

          {listError && (
            <div className="error-banner ret-inline-error" role="alert">
              <span>{listError}</span>
              <button type="button" className="btn-secondary btn-sm" onClick={() => void loadReturnsList()}>
                Retry
              </button>
            </div>
          )}

          {listLoading && returnsList.length === 0 ? (
            <div className="ret-loading-state">
              <span className="spinner spinner-lg" />
              <p className="muted">Loading returns…</p>
            </div>
          ) : returnsList.length === 0 ? (
            <div className="empty-state ret-empty-state">
              <Icon name="return-undo" size={28} />
              <b>{hasFilters ? 'No matching returns found' : 'No returns recorded yet'}</b>
              <span className="muted">
                {hasFilters
                  ? 'Try adjusting your search or date filters.'
                  : 'Create a return from a completed sale to process a refund or restock items.'}
              </span>
              {hasFilters ? (
                <button type="button" className="btn-secondary btn-sm" onClick={clearFilters}>
                  Clear filters
                </button>
              ) : (
                <button type="button" className="btn-primary btn-md" onClick={openCreateModal}>
                  <Icon name="plus" size={15} /> Create Return
                </button>
              )}
            </div>
          ) : (
            <>
              <div className="data-table-wrap">
                <table className="data-table data-table--interactive ret-table">
                  <thead>
                    <tr>
                      <th>Return #</th>
                      <th>Type</th>
                      <th>Invoice / Customer</th>
                      <th>Items</th>
                      <th>Date / Time</th>
                      <th className="num">Refund</th>
                      <th>Refund Status</th>
                      <th className="actions">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {returnsList.map((row) => {
                      const typeMeta = entryTypeMeta(row.entry_type);
                      const payMeta = refundStatusMeta(row.refund_status);
                      return (
                        <tr
                          key={row.return_id}
                          className={selectedReturnId === row.return_id ? 'is-selected' : undefined}
                          tabIndex={0}
                          aria-label={`View return ${row.return_no}`}
                          onClick={() => void openReturnDetail(row.return_id)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              void openReturnDetail(row.return_id);
                            }
                          }}
                        >
                          <td className="col-nowrap">
                            <b>{row.return_no}</b>
                            {row.exchange_no && <small className="ret-cell-sub">{row.exchange_no}</small>}
                          </td>
                          <td>
                            <span className={`ret-pill ${typeMeta.className}`}>{typeMeta.label}</span>
                          </td>
                          <td>
                            <b>{row.invoice_no || '—'}</b>
                            <small className="ret-cell-sub">{customerText(row.customer_name, row.customer_contact)}</small>
                          </td>
                          <td className="ret-items-cell" title={row.items_summary || undefined}>
                            {row.items_summary || (row.item_count ? `${row.item_count} item(s)` : '—')}
                            {row.reason && <small className="ret-cell-sub">{row.reason}</small>}
                          </td>
                          <td className="col-nowrap">{formatDateTimeLocal(row.return_datetime)}</td>
                          <td className="num">
                            <b>{formatCurrency(row.refund_total)}</b>
                            {Number(row.remaining_refund || 0) > 0 && (
                              <small className="ret-cell-sub ret-text-warning">
                                Due {formatCurrency(row.remaining_refund)}
                              </small>
                            )}
                          </td>
                          <td>
                            <span className={`ret-pill ${payMeta.className}`}>{payMeta.label}</span>
                          </td>
                          <td className="actions" onClick={(e) => e.stopPropagation()}>
                            <button
                              type="button"
                              className="btn-ghost btn-sm"
                              onClick={() => void openReturnDetail(row.return_id)}
                            >
                              View
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="ret-pagination">
                <span className="muted">
                  Showing {rangeStart}–{rangeEnd} of {total}
                </span>
                <div className="ret-pagination-controls">
                  <button
                    type="button"
                    className="btn-secondary btn-sm"
                    disabled={page === 0 || listLoading}
                    onClick={() => setPage((p) => Math.max(0, p - 1))}
                  >
                    Prev
                  </button>
                  <span className="ret-page-indicator">
                    Page {page + 1} of {totalPages}
                  </span>
                  <button
                    type="button"
                    className="btn-secondary btn-sm"
                    disabled={page + 1 >= totalPages || listLoading}
                    onClick={() => setPage((p) => p + 1)}
                  >
                    Next
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      ) : (
        <div className="glass panel ret-list-card">
          <div className="ret-toolbar">
            <div>
              <h3 className="ret-subhead">Exchange history</h3>
              <p className="muted" style={{ margin: '2px 0 0', fontSize: 'var(--text-sm)' }}>
                Atomic return + replacement sale exchanges for this branch.
              </p>
            </div>
            <button
              type="button"
              className="btn-secondary btn-sm"
              disabled={historyBusy}
              onClick={() => void loadExchangeHistory()}
            >
              <Icon name="refresh" size={14} /> {historyBusy ? 'Refreshing…' : 'Refresh'}
            </button>
          </div>
          {historyRows.length === 0 ? (
            <div className="empty-state ret-empty-state">
              <Icon name="return-undo" size={28} />
              <b>No exchanges recorded yet</b>
              <span className="muted">Use Process Exchange to return items and sell replacements in one transaction.</span>
              <button type="button" className="btn-primary btn-md" onClick={() => setExchangeOpen(true)}>
                <Icon name="return-undo" size={15} /> Process Exchange
              </button>
            </div>
          ) : (
            <div className="data-table-wrap">
              <table className="data-table ret-table">
                <thead>
                  <tr>
                    <th>Exchange #</th>
                    <th>Date / Time</th>
                    <th>New Invoice</th>
                    <th>Linked Return</th>
                    <th className="num">Return Value</th>
                    <th className="num">New Sale</th>
                    <th className="num">Net Difference</th>
                  </tr>
                </thead>
                <tbody>
                  {historyRows.map((row) => {
                    const diff = Number(row.difference_amount || 0);
                    return (
                      <tr
                        key={row.exchange_id}
                        className={row.return_id ? 'sales-history-row' : undefined}
                        onClick={() => row.return_id && void openReturnDetail(row.return_id)}
                      >
                        <td>
                          <b>{row.exchange_no}</b>
                          <small className="ret-cell-sub">{customerText(row.customer_name, row.customer_contact)}</small>
                        </td>
                        <td className="col-nowrap">{formatDateTimeLocal(row.date)}</td>
                        <td className="col-nowrap">{row.invoice_no}</td>
                        <td className="col-nowrap">{row.return_no}</td>
                        <td className="num">{formatCurrency(row.return_value)}</td>
                        <td className="num">{formatCurrency(row.new_sale_total)}</td>
                        <td className="num">
                          <span className={`ret-pill ${diff < 0 ? 'ret-pill--warning' : 'ret-pill--success'}`}>
                            {diff < 0 ? 'Refund ' : 'Collect '}
                            {formatCurrency(Math.abs(diff))}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Return Detail Slide-Over Drawer */}
      {selectedReturnId && (
        <Modal
          overlayClassName="ret-drawer-overlay"
          ariaLabel={returnInfo ? `Return details for ${returnInfo.return_no}` : 'Return details'}
          onBackdropClick={closeDetailDrawer}
        >
          <aside className="ret-drawer" onClick={(e) => e.stopPropagation()}>
            <div className="ret-drawer-header">
              <div>
                <span className="eyebrow">RETURN DETAIL</span>
                <h3>{returnInfo?.return_no || 'Loading…'}</h3>
                {returnInfo?.return_datetime && (
                  <p className="muted ret-drawer-sub">{formatDateTimeLocal(returnInfo.return_datetime)}</p>
                )}
              </div>
              <div className="ret-drawer-badges">
                {returnInfo && (
                  <>
                    <span className={`ret-pill ${entryTypeMeta(returnInfo.entry_type).className}`}>
                      {entryTypeMeta(returnInfo.entry_type).label}
                    </span>
                    <span
                      className={`ret-pill ${
                        Number(returnInfo.remaining_refund || 0) <= 0
                          ? 'ret-pill--success'
                          : Number(returnInfo.paid_total || 0) > 0
                            ? 'ret-pill--warning'
                            : 'ret-pill--danger'
                      }`}
                    >
                      {Number(returnInfo.remaining_refund || 0) <= 0
                        ? 'Paid'
                        : Number(returnInfo.paid_total || 0) > 0
                          ? 'Partial'
                          : 'Unpaid'}
                    </span>
                  </>
                )}
                <button type="button" className="modal-close" aria-label="Close return details" onClick={closeDetailDrawer}>
                  <Icon name="close-x" size={18} />
                </button>
              </div>
            </div>

            <div className="ret-drawer-body">
              {detailLoading ? (
                <div className="ret-loading-state">
                  <span className="spinner spinner-lg" />
                  <p className="muted">Loading return details…</p>
                </div>
              ) : detailError ? (
                <div className="error-banner" role="alert">
                  <span>{detailError}</span>
                  <button type="button" className="btn-secondary btn-sm" onClick={() => void openReturnDetail(selectedReturnId)}>
                    Retry
                  </button>
                </div>
              ) : returnInfo ? (
                <>
                  <div className="ret-fact-grid">
                    <div>
                      <small>Original invoice</small>
                      <b>{returnInfo.invoice_no || returnInfo.original_sale_id}</b>
                    </div>
                    <div>
                      <small>Customer</small>
                      <b>{customerText(returnInfo.customer_name, returnInfo.customer_contact)}</b>
                    </div>
                    <div>
                      <small>Cashier</small>
                      <b>{returnInfo.cashier_name || '—'}</b>
                    </div>
                    <div>
                      <small>Status</small>
                      <b>{returnInfo.status}</b>
                    </div>
                    {returnInfo.exchange_no && (
                      <div>
                        <small>Exchange ref</small>
                        <b>{returnInfo.exchange_no}</b>
                      </div>
                    )}
                    <div>
                      <small>Return charge</small>
                      <b>{formatCurrency(returnInfo.return_charge)}</b>
                    </div>
                  </div>

                  {returnInfo.reason && (
                    <div className="ret-reason-box">
                      <small>Reason</small>
                      <p>{returnInfo.reason}</p>
                    </div>
                  )}

                  <div className="ret-section">
                    <h4>Returned Items</h4>
                    <div className="ret-table-wrap">
                      <table className="data-table data-table--compact">
                        <thead>
                          <tr>
                            <th>Item</th>
                            <th>Condition</th>
                            <th className="num">Qty</th>
                            <th className="num">Refund</th>
                          </tr>
                        </thead>
                        <tbody>
                          {(returnInfo.lines || []).map((line) => {
                            const cond = conditionMeta(line.condition);
                            return (
                              <tr key={line.return_line_id}>
                                <td>
                                  <b>{line.description}</b>
                                  <small className="ret-cell-sub">{line.item_code}</small>
                                </td>
                                <td>
                                  <span className={`ret-pill ${cond.className}`}>{cond.label}</span>
                                </td>
                                <td className="num">{formatQty(line.quantity)}</td>
                                <td className="num"><b>{formatCurrency(line.refund_amount)}</b></td>
                              </tr>
                            );
                          })}
                          {(!returnInfo.lines || returnInfo.lines.length === 0) && (
                            <tr>
                              <td colSpan={4} className="muted">No returned lines recorded</td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  <div className="ret-totals-box">
                    <div><span>Refund total</span><b>{formatCurrency(returnInfo.refund_total)}</b></div>
                    <div><span>Paid</span><b>{formatCurrency(returnInfo.paid_total)}</b></div>
                    <div className="ret-totals-remaining">
                      <span>Remaining refund</span>
                      <b>{formatCurrency(returnInfo.remaining_refund)}</b>
                    </div>
                  </div>

                  <div className="ret-section">
                    <h4>Refund Payments</h4>
                    {refunds.length === 0 ? (
                      <p className="muted" style={{ fontSize: 'var(--text-sm)', margin: 0 }}>
                        No refund payments recorded yet.
                      </p>
                    ) : (
                      <div className="ret-payment-list">
                        {refunds.map((payment) => (
                          <div className="ret-payment-item" key={payment.payment_id}>
                            <div>
                              <span className="ret-pill ret-pill--neutral">{payment.payment_method}</span>
                              <small className="muted">
                                {formatDateTimeLocal(payment.payment_datetime)}
                                {payment.reference ? ` · ${payment.reference}` : ''}
                              </small>
                            </div>
                            <b>{formatCurrency(payment.amount)}</b>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {Number(returnInfo.remaining_refund || 0) > 0 && (
                    <div className="ret-refund-form">
                      <h4>Record Refund Payment</h4>
                      <div className="ret-refund-grid">
                        <label>
                          Method
                          <select value={refundMethod} onChange={(e) => setRefundMethod(e.target.value)}>
                            <option value="CASH">Cash</option>
                            <option value="CARD">Card</option>
                            <option value="ONLINE">Online</option>
                          </select>
                        </label>
                        <label>
                          Amount (Rs.)
                          <input {...moneyInputProps(refundAmount, setRefundAmount)} placeholder="0.00" />
                        </label>
                      </div>
                      <label className="ret-field-full">
                        Reference (optional)
                        <input
                          value={refundReference}
                          onChange={(e) => setRefundReference(e.target.value)}
                          placeholder="Bank ref, receipt note…"
                        />
                      </label>
                      <button
                        type="button"
                        className="btn-primary btn-md"
                        disabled={
                          refundBusy ||
                          !moneyPositive(refundAmount) ||
                          Number(refundAmount) > Number(returnInfo.remaining_refund)
                        }
                        onClick={() => void recordRefund()}
                      >
                        {refundBusy ? 'Recording…' : 'Record Refund Payment'}
                      </button>
                    </div>
                  )}
                </>
              ) : null}
            </div>

            <div className="ret-drawer-footer">
              <button type="button" className="btn-secondary btn-md" onClick={closeDetailDrawer}>
                Close
              </button>
            </div>
          </aside>
        </Modal>
      )}

      {/* Create Return Modal */}
      {createOpen && (
        <Modal ariaLabel="Create Return" onBackdropClick={closeCreateModal}>
          <div className="modal-card ret-create-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <div>
                <span className="eyebrow">NEW RETURN</span>
                <h3>Create Return</h3>
                <p className="muted" style={{ fontSize: 'var(--text-sm)', margin: '2px 0 0' }}>
                  Find the original completed sale, pick returned items and quantities, then submit.
                </p>
              </div>
              <button type="button" className="modal-close" aria-label="Close create return" disabled={createBusy} onClick={closeCreateModal}>
                <Icon name="close-x" size={18} />
              </button>
            </div>
            <div className="modal-body ret-create-body">
              <div className="search-row">
                <input
                  value={saleQuery}
                  onChange={(e) => setSaleQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void findSale();
                    }
                  }}
                  placeholder="Completed sale ID / invoice #, customer or phone…"
                  aria-label="Completed sale ID or invoice number"
                  autoComplete="off"
                />
                <button type="button" className="btn-primary btn-md" disabled={saleSearching} onClick={() => void findSale()}>
                  {saleSearching ? 'Finding…' : 'Find Sale'}
                </button>
              </div>

              {!sale && saleQuery.trim() !== '' && (saleSuggestLoading || saleSuggestions.length > 0) && (
                <div className="list-stack ret-live-results" role="listbox" aria-label="Matching sales">
                  {saleSuggestLoading && saleSuggestions.length === 0 && (
                    <div className="muted" style={{ padding: 'var(--space-2) var(--space-3)', fontSize: 'var(--text-sm)' }}>Searching sales…</div>
                  )}
                  {saleSuggestions.map((option) => (
                    <button
                      type="button"
                      role="option"
                      aria-selected={false}
                      className="list-row exchange-result"
                      key={option.sale_id}
                      onClick={() => {
                        setSaleSuggestions([]);
                        void findSale(option.sale_id);
                      }}
                    >
                      <span>
                        <b>{option.invoice_no}</b>
                        <small>
                          {customerText(option.customer_name, option.customer_contact)} · {formatDateTimeLocal(option.sale_datetime)}
                        </small>
                      </span>
                      <span><b>{formatCurrency(option.grand_total)}</b><Icon name="chevron-right" size={16} /></span>
                    </button>
                  ))}
                </div>
              )}

              {sale ? (
                <>
                  <div className="success-banner ret-sale-found">
                    <div>
                      <b>{sale.invoice_no}</b>
                      <small>{customerText(sale.customer_name, sale.customer_contact)}</small>
                    </div>
                    <b>{formatCurrency(sale.grand_total)}</b>
                  </div>

                  <div className="ret-create-lines">
                    {lines.map((line) => (
                      <div className="ret-create-line" key={line.sale_line_id}>
                        <div className="ret-create-line-info">
                          <b>{line.description}</b>
                          <small className="muted">
                            {line.item_code} · Sold {formatQty(line.quantity)} · Line total {formatCurrency(line.final_total)}
                          </small>
                        </div>
                        <input
                          className="qty-input"
                          {...intInputProps(line.return_qty, (v) => updateLine(line.sale_line_id, { return_qty: v }), 0)}
                          max={line.quantity}
                          aria-label={`Return quantity for ${line.item_code}`}
                        />
                        <select
                          aria-label={`Condition for ${line.item_code}`}
                          value={line.condition}
                          onChange={(e) =>
                            updateLine(line.sale_line_id, { condition: e.target.value as 'GOOD' | 'DAMAGED' })
                          }
                        >
                          <option value="GOOD">Good</option>
                          <option value="DAMAGED">Damaged</option>
                        </select>
                      </div>
                    ))}
                  </div>

                  <div className="ret-create-summary">
                    <div>
                      <span>Gross return value</span>
                      <b>{formatCurrency(grossSelectedTotal.toFixed(2))}</b>
                    </div>
                    <div>
                      <span>Estimated net refund</span>
                      <b>{formatCurrency(estimatedNetRefund.toFixed(2))}</b>
                    </div>
                    <div>
                      <span>Admin override</span>
                      <b>{isAdmin ? 'Available' : 'Not available'}</b>
                    </div>
                  </div>

                  <div className="ret-refund-grid">
                    <label>
                      Return charge (Rs.)
                      <input {...moneyInputProps(returnCharge, setReturnCharge)} placeholder="0.00" />
                    </label>
                    <label>
                      Reason (required)
                      <input
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                        placeholder="e.g. Defective item, wrong model"
                      />
                    </label>
                  </div>
                </>
              ) : (
                <div className="empty-state">
                  <b>Start with the original sale</b>
                  <span>Enter the invoice number (e.g. INV-000123) or sale ID to load returnable items.</span>
                </div>
              )}
            </div>
            <div className="modal-actions ret-create-actions">
              <button type="button" className="btn-secondary btn-sm" onClick={resetCreateForm} disabled={createBusy}>
                Reset form
              </button>
              <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
                <button type="button" className="btn-ghost btn-md" onClick={closeCreateModal} disabled={createBusy}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn-primary btn-md"
                  disabled={createBusy || !sale}
                  onClick={() => void completeReturn()}
                >
                  {createBusy ? 'Processing return…' : 'Complete Return'}
                </button>
              </div>
            </div>
          </div>
        </Modal>
      )}

      {/* Guided Atomic Exchange Modal */}
      {exchangeOpen && (
        <ExchangeModal
          onClose={() => setExchangeOpen(false)}
          onError={onError}
          onCompleted={async (returnId) => {
            await Promise.all([loadReturnsList(0), loadExchangeHistory()]);
            if (returnId) {
              setPage(0);
              setActiveTab('exchanges');
            }
          }}
        />
      )}
    </section>
  );
}

/* Guided atomic exchange modal — preserves exact Chunk 40 workflow and `/exchanges/process`. */
function ExchangeModal({
  onClose,
  onError,
  onCompleted,
}: {
  onClose: () => void;
  onError: (message: string) => void;
  onCompleted: (returnId?: string) => Promise<void>;
}) {
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [invoiceQuery, setInvoiceQuery] = useState('');
  const [invoiceResults, setInvoiceResults] = useState<ExchangeInvoiceOption[]>([]);
  const [invoiceBusy, setInvoiceBusy] = useState(false);
  const [sale, setSale] = useState<ExchangeSale | null>(null);
  const [returnDrafts, setReturnDrafts] = useState<ExchangeReturnDraft[]>([]);
  const [returnCharge, setReturnCharge] = useState('0.00');
  const [reason, setReason] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<'CASH' | 'CARD' | 'ONLINE'>('CASH');
  const [cash, setCash] = useState('');
  const [card, setCard] = useState('');
  const [online, setOnline] = useState('');
  const [catalogQuery, setCatalogQuery] = useState('');
  const [catalogResults, setCatalogResults] = useState<ExchangeCatalogItem[]>([]);
  const [catalogBusy, setCatalogBusy] = useState(false);
  const [serialPick, setSerialPick] = useState<{ item: ExchangeCatalogItem; units: ExchangeSerialUnit[] } | null>(null);
  const [newLines, setNewLines] = useState<ExchangeNewLine[]>([]);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<any>(null);
  const [exchangeKey, setExchangeKey] = useState(() => crypto.randomUUID());
  const invoiceAbortRef = useRef<AbortController | null>(null);
  const invoiceSeqRef = useRef(0);
  const catalogAbortRef = useRef<AbortController | null>(null);
  const catalogSeqRef = useRef(0);

  function resetFlow() {
    invoiceAbortRef.current?.abort();
    catalogAbortRef.current?.abort();
    setStep(1);
    setInvoiceQuery('');
    setInvoiceResults([]);
    setSale(null);
    setReturnDrafts([]);
    setReturnCharge('0.00');
    setReason('');
    setPaymentMethod('CASH');
    setCash('');
    setCard('');
    setOnline('');
    setCatalogQuery('');
    setCatalogResults([]);
    setSerialPick(null);
    setNewLines([]);
    setResult(null);
    setExchangeKey(crypto.randomUUID());
  }

  function closeExchange() {
    if (busy) return;
    invoiceAbortRef.current?.abort();
    catalogAbortRef.current?.abort();
    onClose();
  }

  async function searchInvoices(options?: { silentEmpty?: boolean; termOverride?: string }) {
    const term = (options?.termOverride ?? invoiceQuery).trim();
    if (!term) {
      invoiceAbortRef.current?.abort();
      setInvoiceResults([]);
      if (!options?.silentEmpty) onError('Enter an invoice number, customer name or phone number.');
      return;
    }
    const seq = ++invoiceSeqRef.current;
    invoiceAbortRef.current?.abort();
    const controller = new AbortController();
    invoiceAbortRef.current = controller;
    try {
      setInvoiceBusy(true);
      const rows = await api<ExchangeInvoiceOption[]>(
        `/sales/exchange-search?q=${encodeURIComponent(term)}`,
        { signal: controller.signal },
      );
      if (seq !== invoiceSeqRef.current || controller.signal.aborted) return;
      setInvoiceResults(Array.isArray(rows) ? rows : []);
      if (!options?.silentEmpty && !rows.length) onError(`No completed sale matches "${term}".`);
    } catch (error) {
      if (seq !== invoiceSeqRef.current || controller.signal.aborted) return;
      onError((error as Error).message);
    } finally {
      if (seq === invoiceSeqRef.current && !controller.signal.aborted) setInvoiceBusy(false);
    }
  }

  useEffect(() => {
    if (step !== 1 || result) return;
    const term = invoiceQuery.trim();
    if (!term) {
      invoiceAbortRef.current?.abort();
      setInvoiceResults([]);
      setInvoiceBusy(false);
      return;
    }
    const timer = window.setTimeout(() => {
      void searchInvoices({ silentEmpty: true, termOverride: term });
    }, 300);
    return () => {
      window.clearTimeout(timer);
      invoiceAbortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invoiceQuery, step, result]);

  async function chooseInvoice(option: ExchangeInvoiceOption) {
    try {
      setBusy(true);
      const detail = await api<ExchangeSale>(`/sales/${encodeURIComponent(option.sale_id)}`);
      setSale(detail);
      setInvoiceQuery(detail.invoice_no);
      setReturnDrafts((detail.lines || []).map((line) => ({ ...line, return_qty: '0', condition: 'GOOD' })));
      setStep(2);
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function updateReturnLine(lineId: string, patch: Partial<ExchangeReturnDraft>) {
    setReturnDrafts((current) => current.map((line) => (line.sale_line_id === lineId ? { ...line, ...patch } : line)));
  }

  async function searchCatalog(options?: { silentEmpty?: boolean; termOverride?: string }) {
    const term = (options?.termOverride ?? catalogQuery).trim();
    if (!term) {
      catalogAbortRef.current?.abort();
      setCatalogResults([]);
      if (!options?.silentEmpty) onError('Enter an item code or description to search the catalogue.');
      return;
    }
    const seq = ++catalogSeqRef.current;
    catalogAbortRef.current?.abort();
    const controller = new AbortController();
    catalogAbortRef.current = controller;
    try {
      setCatalogBusy(true);
      setSerialPick(null);
      const rows = await api<ExchangeCatalogItem[]>(
        `/inventory/items/search?q=${encodeURIComponent(term)}&limit=20`,
        { signal: controller.signal },
      );
      if (seq !== catalogSeqRef.current || controller.signal.aborted) return;
      setCatalogResults(Array.isArray(rows) ? rows : []);
    } catch (error) {
      if (seq !== catalogSeqRef.current || controller.signal.aborted) return;
      onError((error as Error).message);
    } finally {
      if (seq === catalogSeqRef.current && !controller.signal.aborted) setCatalogBusy(false);
    }
  }

  useEffect(() => {
    if (step !== 3 || result) return;
    const term = catalogQuery.trim();
    if (!term) {
      catalogAbortRef.current?.abort();
      setCatalogResults([]);
      setCatalogBusy(false);
      return;
    }
    const timer = window.setTimeout(() => {
      void searchCatalog({ silentEmpty: true, termOverride: term });
    }, 300);
    return () => {
      window.clearTimeout(timer);
      catalogAbortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalogQuery, step, result]);

  function priceOf(item: ExchangeCatalogItem): string {
    return item.sale_price == null || item.sale_price === '' ? '' : money(item.sale_price);
  }

  function addNewLine(item: ExchangeCatalogItem, unit?: ExchangeSerialUnit) {
    if (unit && newLines.some((line) => line.serialized_unit_id === unit.serialized_unit_id)) {
      onError(`Serial ${unit.serial_number} is already in the exchange.`);
      return;
    }
    setNewLines((current) => [
      ...current,
      {
        key: crypto.randomUUID(),
        item_id: item.item_id,
        item_code: item.item_code,
        description: item.description,
        quantity: '1',
        unit_price: priceOf(item),
        is_serialized: Boolean(item.is_serialized),
        serialized_unit_id: unit?.serialized_unit_id ?? null,
        serial_unit_no: unit?.serial_number,
      },
    ]);
    setSerialPick(null);
  }

  async function chooseCatalogItem(item: ExchangeCatalogItem) {
    if (!item.is_serialized) {
      addNewLine(item);
      return;
    }
    try {
      setCatalogBusy(true);
      const units = await api<ExchangeSerialUnit[]>(
        `/inventory/serialized/search?q=&item_id=${encodeURIComponent(item.item_id)}&status=IN_STOCK`,
      );
      if (!units.length) {
        onError(`No serialized ${item.item_code} units are in stock.`);
        return;
      }
      setSerialPick({ item, units });
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setCatalogBusy(false);
    }
  }

  function updateNewLine(key: string, patch: Partial<ExchangeNewLine>) {
    setNewLines((current) => current.map((line) => (line.key === key ? { ...line, ...patch } : line)));
  }

  function removeNewLine(key: string) {
    setNewLines((current) => current.filter((line) => line.key !== key));
  }

  const selectedReturnLines = returnDrafts.filter((line) => moneyPositive(line.return_qty));
  const grossReturnValue = selectedReturnLines.reduce((sum, line) => {
    const ratio = Number(line.return_qty) / Math.max(Number(line.quantity), 1);
    return sum + Number(line.final_total) * ratio;
  }, 0);
  const returnValue = grossReturnValue - Number(returnCharge || 0);
  const newSaleValue = newLines.reduce((sum, line) => sum + Number(line.quantity || 0) * Number(line.unit_price || 0), 0);
  const netDifference = newSaleValue - returnValue;
  const exchangeCashPortion = Math.min(Number(cash || 0), Math.max(0, newSaleValue - Number(card || 0) - Number(online || 0)));
  const exchangeTotalPaid = exchangeCashPortion + Number(card || 0) + Number(online || 0);
  const exchangeChangeDue = Math.max(0, Number(cash || 0) - exchangeCashPortion);
  const exchangeRemaining = Math.max(0, newSaleValue - exchangeTotalPaid);
  const exchangeIsFullyPaid = exchangeRemaining < 0.01 || exchangeTotalPaid >= newSaleValue;
  const exchangePayments = [
    ['CASH', exchangeCashPortion > 0 ? exchangeCashPortion.toFixed(2) : ''],
    ['CARD', card],
    ['ONLINE', online],
  ]
    .filter(([, value]) => moneyPositive(String(value)))
    .map(([method, amount]) => ({ method, amount: String(amount) }));

  function validateReturnStep(): boolean {
    if (!sale) return false;
    if (!selectedReturnLines.length) {
      onError('Select at least one returned item and enter a quantity.');
      return false;
    }
    const over = selectedReturnLines.find((line) => Number(line.return_qty) > Number(line.quantity));
    if (over) {
      onError(`Return quantity cannot exceed the sold quantity for ${over.item_code}.`);
      return false;
    }
    if (!reason.trim()) {
      onError('A reason is required for every exchange.');
      return false;
    }
    return true;
  }

  function goNext() {
    if (step === 1) {
      if (!sale) {
        onError('Select the original invoice first.');
        return;
      }
      setStep(2);
      return;
    }
    if (step === 2) {
      if (validateReturnStep()) setStep(3);
      return;
    }
    if (step === 3) {
      if (!newLines.length) {
        onError('Add at least one replacement item.');
        return;
      }
      const missingPrice = newLines.find((line) => !line.unit_price || Number(line.unit_price) <= 0);
      if (missingPrice) {
        onError(`Enter a sale price for ${missingPrice.item_code}.`);
        return;
      }
      const missingSerial = newLines.find((line) => line.is_serialized && !line.serialized_unit_id);
      if (missingSerial) {
        onError(`Choose a serial number for ${missingSerial.item_code}.`);
        return;
      }
      const invalidQty = newLines.find((line) => Number(line.quantity) <= 0);
      if (invalidQty) {
        onError(`Enter a quantity for ${invalidQty.item_code}.`);
        return;
      }
      setStep(4);
    }
  }

  function goBack() {
    if (busy) return;
    setStep((current) => (current > 1 ? ((current - 1) as 1 | 2 | 3) : current));
  }

  async function submitExchange() {
    if (busy || !sale) return;
    if (!validateReturnStep()) return;
    if (!newLines.length) {
      onError('Add at least one replacement item.');
      return;
    }
    if (exchangePayments.length) {
      const cardAndOnline = Number(card || 0) + Number(online || 0);
      if (cardAndOnline > newSaleValue + 0.01) {
        onError('Card + Online exceeds the replacement sale total. Reduce the amounts.');
        return;
      }
      if (!exchangeIsFullyPaid) {
        onError(`Payment short. Remaining: Rs. ${exchangeRemaining.toFixed(2)}`);
        return;
      }
    }
    try {
      setBusy(true);
      const response = await api<any>('/exchanges/process', {
        method: 'POST',
        body: JSON.stringify({
          original_sale_id: sale.sale_id,
          return_lines: selectedReturnLines.map((line) => ({
            sale_line_id: line.sale_line_id,
            quantity: String(line.return_qty),
            condition: line.condition,
            serialized_unit_id: line.serialized_unit_id || null,
          })),
          new_lines: newLines.map((line) => ({
            item_id: line.item_id,
            quantity: String(line.quantity),
            unit_price: String(line.unit_price),
            serialized_unit_id: line.serialized_unit_id || null,
          })),
          payment_method: paymentMethod,
          payments: exchangePayments,
          reason: reason.trim(),
          return_charge: String(returnCharge || '0'),
          idempotency_key: exchangeKey,
        }),
      });
      setResult(response);
      setExchangeKey(crypto.randomUUID());
      notifyCashChanged();
      await onCompleted(response.return_id);
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal ariaLabel="Process Exchange" onBackdropClick={closeExchange}>
      <div className="modal-card exchange-modal" onClick={(event) => event.stopPropagation()}>
        <div className="modal-header">
          <div>
            <span className="eyebrow">EXCHANGE</span>
            <h3>Process Exchange</h3>
            <p className="muted" style={{ margin: '2px 0 0', fontSize: 'var(--text-sm)' }}>
              Return value vs new sale value, with the net difference paid or refunded.
            </p>
          </div>
          <button type="button" className="modal-close" aria-label="Close" onClick={closeExchange}>
            <Icon name="close-x" size={18} />
          </button>
        </div>
        <div className="modal-body">
          <div className="exchange-steps" aria-label="Exchange steps">
            {EXCHANGE_STEPS.map((label, index) => {
              const number = index + 1;
              return (
                <span key={label} className={`exchange-step ${step === number ? 'active' : ''} ${step > number ? 'done' : ''}`}>
                  <b>{step > number ? <Icon name="check" size={13} /> : number}</b>
                  {label}
                </span>
              );
            })}
          </div>

          {result ? (
            <div className="exchange-success">
              <div className="success-banner">
                Exchange {result.exchange_no} completed · Return {result.return_no} · New sale {result.invoice_no}
              </div>
              <div className="exchange-summary">
                <div><span>Return value</span><b>{formatCurrency(result.return_value)}</b></div>
                <div><span>New sale value</span><b>{formatCurrency(result.new_sale_total)}</b></div>
                <div className={Number(result.difference_amount) >= 0 ? 'positive' : 'negative'}>
                  <span>{Number(result.difference_amount) >= 0 ? 'Customer pays' : 'Refund customer'}</span>
                  <b>{formatCurrency(Math.abs(Number(result.difference_amount)))}</b>
                </div>
              </div>
              <div className="modal-actions">
                <button type="button" className="btn-ghost btn-md" onClick={closeExchange}>Close</button>
                <button type="button" className="btn-primary btn-md" onClick={resetFlow}>New exchange</button>
              </div>
            </div>
          ) : (
            <>
              {step === 1 && (
                <div className="exchange-step-body">
                  <label className="exchange-label" htmlFor="exchange-invoice">Find the original invoice</label>
                  <div className="search-row">
                    <input
                      id="exchange-invoice"
                      value={invoiceQuery}
                      onChange={(event) => setInvoiceQuery(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault();
                          void searchInvoices();
                        }
                      }}
                      placeholder="Invoice no., customer name or phone"
                    />
                    <button type="button" className="btn-secondary btn-md" disabled={invoiceBusy} onClick={() => void searchInvoices()}>
                      {invoiceBusy ? 'Searching…' : 'Search'}
                    </button>
                  </div>
                  <div className="list-stack">
                    {invoiceResults.map((option) => (
                      <button
                        type="button"
                        className="list-row exchange-result"
                        key={option.sale_id}
                        onClick={() => void chooseInvoice(option)}
                      >
                        <span>
                          <b>{option.invoice_no}</b>
                          <small>
                            {customerText(option.customer_name, option.customer_contact)} · {formatDateTimeLocal(option.sale_datetime)}
                          </small>
                        </span>
                        <span><b>{formatCurrency(option.grand_total)}</b><Icon name="chevron-right" size={16} /></span>
                      </button>
                    ))}
                    {invoiceResults.length === 0 && (
                      <p className="muted">Search by invoice number, customer or phone to begin.</p>
                    )}
                  </div>
                </div>
              )}

              {step === 2 && sale && (
                <div className="exchange-step-body">
                  <div className="success-banner">
                    <b>{sale.invoice_no}</b> · Original total {formatCurrency(sale.grand_total)}
                  </div>
                  <label className="exchange-label">Returned items and condition</label>
                  <div className="list-stack">
                    {returnDrafts.map((line) => (
                      <div className="claim-row return-line" key={line.sale_line_id}>
                        <div>
                          <b>{line.item_code} · {line.description}</b>
                          <small>Sold {formatQty(line.quantity)} · Line total {formatCurrency(line.final_total)}</small>
                        </div>
                        <input
                          className="qty-input"
                          {...intInputProps(line.return_qty, (value) => updateReturnLine(line.sale_line_id, { return_qty: value }), 0)}
                          max={line.quantity}
                          aria-label={`Return quantity for ${line.item_code}`}
                        />
                        <select
                          aria-label={`Condition for ${line.item_code}`}
                          value={line.condition}
                          onChange={(event) =>
                            updateReturnLine(line.sale_line_id, { condition: event.target.value as 'GOOD' | 'DAMAGED' })
                          }
                        >
                          <option value="GOOD">Good</option>
                          <option value="DAMAGED">Damaged</option>
                        </select>
                      </div>
                    ))}
                  </div>
                  <div className="form-grid compact" style={{ marginTop: '0.75rem' }}>
                    <input {...moneyInputProps(returnCharge, setReturnCharge)} placeholder="Return charge (optional)" aria-label="Return charge" />
                    <input value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Reason for the exchange (required)" aria-label="Exchange reason" />
                  </div>
                  <div className="exchange-summary single">
                    <div><span>Estimated return value</span><b>Rs. {roundMoney(returnValue)}</b></div>
                  </div>
                </div>
              )}

              {step === 3 && (
                <div className="exchange-step-body">
                  <label className="exchange-label" htmlFor="exchange-item">Search replacement items</label>
                  <div className="search-row">
                    <input
                      id="exchange-item"
                      value={catalogQuery}
                      onChange={(event) => setCatalogQuery(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault();
                          void searchCatalog();
                        }
                      }}
                      placeholder="Item code, description or barcode"
                    />
                    <button type="button" className="btn-secondary btn-md" disabled={catalogBusy} onClick={() => void searchCatalog()}>
                      {catalogBusy ? 'Searching…' : 'Search'}
                    </button>
                  </div>
                  <div className="list-stack">
                    {catalogResults.map((item) => (
                      <div className="claim-row exchange-result" key={item.item_id}>
                        <div>
                          <b>{item.item_code} · {item.description}</b>
                          <small>
                            Stock {item.stock} · {item.sale_price == null ? 'No price' : formatCurrency(item.sale_price)}
                            {item.is_serialized ? ' · Serialized' : ''}
                          </small>
                        </div>
                        <button type="button" className="ghost btn-sm" disabled={Number(item.stock) <= 0} onClick={() => void chooseCatalogItem(item)}>
                          <Icon name="plus" size={14} /> Add
                        </button>
                      </div>
                    ))}
                    {catalogResults.length === 0 && <p className="muted">Search the catalogue to add replacement items.</p>}
                  </div>

                  {serialPick && (
                    <div className="exchange-serial-picker">
                      <div className="section-head" style={{ marginBottom: '0.35rem' }}>
                        <b>Choose a serial number for {serialPick.item.item_code}</b>
                        <button type="button" className="ghost btn-sm" onClick={() => setSerialPick(null)}>Cancel</button>
                      </div>
                      <div className="list-stack">
                        {serialPick.units.map((unit) => (
                          <button type="button" className="list-row" key={unit.serialized_unit_id} onClick={() => addNewLine(serialPick.item, unit)}>
                            <span><b>{unit.serial_number}</b><small>{unit.status || 'IN_STOCK'}</small></span>
                            <Icon name="plus" size={15} />
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <label className="exchange-label" style={{ marginTop: '0.75rem' }}>Replacement items</label>
                  {newLines.length === 0 ? (
                    <p className="muted">No replacement items added yet.</p>
                  ) : (
                    <div className="list-stack">
                      {newLines.map((line) => (
                        <div className="exchange-new-line" key={line.key}>
                          <div>
                            <b>{line.item_code} · {line.description}</b>
                            <small>
                              {line.serial_unit_no ? `Serial ${line.serial_unit_no}` : line.is_serialized ? 'Serialized item' : 'Stock item'}
                            </small>
                          </div>
                          <input
                            className="qty-input"
                            {...intInputProps(line.quantity, (value) => updateNewLine(line.key, { quantity: value }), 1)}
                            disabled={line.is_serialized}
                            aria-label={`Quantity for ${line.item_code}`}
                          />
                          <input
                            {...moneyInputProps(line.unit_price, (value) => updateNewLine(line.key, { unit_price: value }))}
                            placeholder="Sale price"
                            aria-label={`Sale price for ${line.item_code}`}
                          />
                          <button type="button" className="ghost btn-sm" aria-label={`Remove ${line.item_code}`} onClick={() => removeNewLine(line.key)}>
                            <Icon name="trash" size={14} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {step === 4 && sale && (
                <div className="exchange-step-body">
                  <div className="exchange-summary">
                    <div><span>Return value</span><b>Rs. {roundMoney(returnValue)}</b></div>
                    <div><span>New sale value</span><b>Rs. {roundMoney(newSaleValue)}</b></div>
                    <div className={netDifference >= 0 ? 'positive' : 'negative'}>
                      <span>{netDifference >= 0 ? 'Net difference — customer pays' : 'Net difference — refund customer'}</span>
                      <b>Rs. {roundMoney(Math.abs(netDifference))}</b>
                    </div>
                  </div>
                  <div className="exchange-payment-grid">
                    <div className={`payment-method ${Number(cash) > 0 ? 'active' : ''}`}>
                      <label><Icon name="cash" size={15} /> Cash (customer gives) <span>Rs.</span></label>
                      <input {...moneyInputProps(cash, setCash)} placeholder="0.00" aria-label="Exchange cash amount" />
                    </div>
                    <div className={`payment-method ${Number(card) > 0 ? 'active' : ''}`}>
                      <label><Icon name="card" size={15} /> Card <span>Rs.</span></label>
                      <input {...moneyInputProps(card, setCard)} placeholder="0.00" aria-label="Exchange card amount" />
                    </div>
                    <div className={`payment-method ${Number(online) > 0 ? 'active' : ''}`}>
                      <label><Icon name="bank" size={15} /> Online <span>Rs.</span></label>
                      <input {...moneyInputProps(online, setOnline)} placeholder="0.00" aria-label="Exchange online amount" />
                    </div>
                    {exchangeChangeDue > 0 && (
                      <div className="sales-change-due">
                        <span>CHANGE TO GIVE</span>
                        <span className="amount">{formatCurrency(exchangeChangeDue.toFixed(2))}</span>
                      </div>
                    )}
                    {exchangePayments.length > 0 && (
                      <div className={`sales-paid-status ${exchangeIsFullyPaid ? 'complete' : ''}`}>
                        <span>{exchangeIsFullyPaid ? <><Icon name="success-check" size={14} /> Paid in full</> : 'Remaining'}</span>
                        <span>
                          {formatCurrency((exchangeIsFullyPaid ? exchangeTotalPaid : exchangeRemaining).toFixed(2))} / {formatCurrency(newSaleValue)}
                        </span>
                      </div>
                    )}
                  </div>
                  <div className="form-grid compact">
                    <select
                      value={paymentMethod}
                      onChange={(event) => setPaymentMethod(event.target.value as 'CASH' | 'CARD' | 'ONLINE')}
                      aria-label="Settlement method"
                    >
                      <option value="CASH">Cash</option>
                      <option value="CARD">Card</option>
                      <option value="ONLINE">Online</option>
                    </select>
                    <div className="exchange-review-meta">
                      <span>{selectedReturnLines.length} returned line(s) · {newLines.length} replacement line(s)</span>
                      <small>{sale.invoice_no} · {reason.trim()}</small>
                    </div>
                  </div>
                  <p className="muted">
                    Completing creates a completed return, a completed replacement sale and the exchange link in one database transaction. The drawer is settled for the net difference only.
                  </p>
                </div>
              )}

              <div className="modal-actions">
                {step > 1 && <button type="button" className="btn-ghost btn-md" disabled={busy} onClick={goBack}>Back</button>}
                <button type="button" className="btn-ghost btn-md" disabled={busy} onClick={closeExchange}>Cancel</button>
                {step < 4 ? (
                  <button type="button" className="btn-primary btn-md" onClick={goNext} disabled={busy}>
                    {step === 1 ? 'Continue' : step === 2 ? 'Next: new items' : 'Review exchange'}
                  </button>
                ) : (
                  <button type="button" className="btn-primary btn-md" onClick={() => void submitExchange()} disabled={busy}>
                    {busy ? 'Processing exchange…' : 'Complete Exchange'}
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
