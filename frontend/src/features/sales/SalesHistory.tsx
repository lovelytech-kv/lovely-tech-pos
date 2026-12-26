import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api/client';
import { Icon } from '../../components/Icon';
import { ApprovalRequestsPanel } from './ApprovalRequestsPanel';
import { formatCurrency, formatQty, money } from '../../services/money';
import { useModal } from '../../ui/modals';
import { toast } from '../../ui/toast';
import { printHtml } from '../../lib/printHtml';
import { formatDateTimeLocal, todayLocal } from '../../utils/date';
import { nowServer } from '../../lib/time';
import { useShopProfile } from '../settings/ShopContext';
import { buildReceiptHTML, loadDefaultTemplate, type PaperSize } from '../receipt/receiptTemplate';
import { useMyPermissions } from '../../hooks/useMyPermissions';
import { Modal } from '../../ui/Modal';
import { formatPhoneDisplay } from '../../utils/phone';

type Props = {
  isAdmin: boolean;
  onError: (message: string) => void;
  onNavigate: (key: string) => void;
  user: { display_name: string; role: string; branch_id: string; username?: string };
};

type SaleListItem = {
  sale_id: string;
  invoice_no: string;
  sale_datetime: string;
  customer_name: string | null;
  customer_contact: string | null;
  item_count: number;
  items_summary?: string | null;
  grand_total: string;
  payment_summary: string;
  payment_methods?: string[];
  cashier_name: string;
  cashier_id: string;
  status: string;
  is_voided: boolean;
  return_status?: string | null;
  void_reason?: string | null;
};

type SaleLine = {
  sale_line_id: string;
  item_id: string;
  item_code: string;
  description?: string | null;
  item_description?: string | null;
  quantity: string | number;
  unit_price: string | number;
  discount: string | number;
  final_total: string | number;
  serialized_unit_id?: string | null;
  serial_number?: string | null;
  warranty_type?: string | null;
  warranty_duration_value?: string | number | null;
  warranty_days?: number | null;
  warranty_expiry_date?: string | null;
  warranty_no?: string | null;
  warranty_status?: string | null;
  warranty_custom_rule?: string | null;
};

type SaleDetail = {
  sale_id: string;
  invoice_no: string;
  sale_datetime: string;
  grand_total: string | number;
  subtotal?: string | number | null;
  discount_total?: string | number | null;
  amount_paid?: string | number | null;
  tendered_amount?: string | number | null;
  change_amount?: string | number | null;
  cash_amount?: string | number | null;
  card_amount?: string | number | null;
  online_amount?: string | number | null;
  balance_amount?: string | number | null;
  payments?: Array<{ payment_method?: string; method?: string; amount: string | number }>;
  void_reason?: string | null;
  return_info?: string | null;
  version: number;
  customer_name?: string | null;
  customer_contact?: string | null;
  customer_notes?: string | null;
  cashier_name?: string | null;
  payment_method_summary?: string | null;
  lines: SaleLine[];
};

type CustomerOption = {
  customer_id: string;
  name: string | null;
  contact_no: string | null;
};

type Filters = {
  date_from: string;
  date_to: string;
  q: string;
  payment_method: string;
  status: string;
  cashier_id: string;
  customer_id: string;
};

const today = () => todayLocal();
const LIMIT = 50;

function customerText(name?: string | null, contact?: string | null): string {
  const fullName = (name || '').trim();
  const phone = formatPhoneDisplay(contact);
  if (fullName && phone) return `${fullName} · ${phone}`;
  return fullName || phone || '—';
}

const ITEM_SUMMARY_MAX_LENGTH = 60;

function truncateSummary(text: string, maxLength = ITEM_SUMMARY_MAX_LENGTH): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxLength) return trimmed;
  return `${trimmed.slice(0, maxLength - 3).trimEnd()}...`;
}

function itemSummaryDisplay(sale: SaleListItem): { display: string; title: string } {
  const summary = (sale.items_summary || '').trim();
  if (summary) {
    return { display: truncateSummary(summary), title: summary };
  }
  const count = Number(sale.item_count || 0);
  if (count > 0) {
    const fallback = `${count} ${count === 1 ? 'item' : 'items'}`;
    return { display: fallback, title: fallback };
  }
  return { display: '—', title: '—' };
}

function returnStatusText(returnStatus?: string | null): string | null {
  const normalized = (returnStatus || '').toUpperCase();
  if (normalized === 'PARTIAL') return 'Partially Returned';
  if (normalized === 'FULL') return 'Fully Returned';
  return null;
}

function saleStatus(status: string, returnStatus?: string | null) {
  const normalized = (status || '').toUpperCase();
  const returned = (returnStatus || '').toUpperCase();
  if (normalized.includes('VOID')) return { label: 'Voided', className: 'sh-status-void' };
  if (returned === 'PARTIAL' || normalized.includes('PARTIAL')) return { label: 'Partially Returned', className: 'sh-status-partial' };
  if (returned === 'FULL' || normalized.includes('RETURN')) return { label: 'Fully Returned', className: 'sh-status-returned' };
  return { label: 'Active', className: 'sh-status-ok' };
}

function paymentMethodBadge(sale: SaleListItem): string {
  const methods = (sale.payment_methods || [])
    .map((method) => String(method || '').trim().toUpperCase())
    .filter(Boolean);
  if (methods.length > 0) return Array.from(new Set(methods)).join(' + ');
  const summary = (sale.payment_summary || '').trim();
  if (!summary) return 'CREDIT';
  const parts = summary.split(/\s*\+\s*/).map((part) => part.trim().toUpperCase()).filter(Boolean);
  const unique = Array.from(new Set(parts));
  return unique.length > 0 ? unique.join(' + ') : 'CREDIT';
}

export function SalesHistory({ isAdmin, onError, onNavigate, user }: Props) {
  const permissions = useMyPermissions();
  const canCreateReturn = isAdmin || (permissions ?? []).includes('RETURN_CREATE');
  const [filters, setFilters] = useState<Filters>({
    date_from: today(),
    date_to: today(),
    q: '',
    payment_method: '',
    status: '',
    cashier_id: '',
    customer_id: '',
  });
  const [sales, setSales] = useState<SaleListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [selectedItem, setSelectedItem] = useState<SaleListItem | null>(null);
  const [selectedDetail, setSelectedDetail] = useState<SaleDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailForbidden, setDetailForbidden] = useState(false);
  const [paperSize, setPaperSize] = useState<PaperSize>('80mm');
  const [cashiers, setCashiers] = useState<Array<{ user_id: string; display_name: string; role: string }>>([]);
  const [customerQuery, setCustomerQuery] = useState('');
  const [customerFilterLabel, setCustomerFilterLabel] = useState('');
  const [customerMatches, setCustomerMatches] = useState<CustomerOption[]>([]);
  const [customerSearching, setCustomerSearching] = useState(false);
  const [quickRangeKey, setQuickRangeKey] = useState<'' | 'today' | 'yesterday' | 'week' | 'month'>('');

  const modal = useModal();
  const shop = useShopProfile();
  const debounceRef = useRef<number | null>(null);
  // M12 — abort superseded list requests and ignore stale responses.
  const salesRequestSeq = useRef(0);
  const salesAbortRef = useRef<AbortController | null>(null);
  // M13 — only the latest opened sale may populate the detail panel.
  const detailRequestSeq = useRef(0);
  const customerAbortRef = useRef<AbortController | null>(null);

  // Load cashiers dropdown (admin only)
  useEffect(() => {
    if (!isAdmin) return;
    (async () => {
      try {
        const users = await api<Array<{ user_id: string; display_name: string; role: string }>>('/admin/users');
        setCashiers(users.filter((u) => u.role.toUpperCase() === 'CASHIER'));
      } catch {
        // non-critical
      }
    })();
  }, [isAdmin]);

  // Debounced customer filter lookup (phone or name).
  useEffect(() => {
    const term = customerQuery.trim();
    if (filters.customer_id && term === customerFilterLabel) {
      setCustomerMatches([]);
      setCustomerSearching(false);
      return;
    }
    if (!term) {
      setCustomerMatches([]);
      setCustomerSearching(false);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      customerAbortRef.current?.abort();
      const controller = new AbortController();
      customerAbortRef.current = controller;
      setCustomerSearching(true);
      try {
        const rows = await api<CustomerOption[]>(
          `/customers?q=${encodeURIComponent(term)}&limit=10`,
          { signal: controller.signal },
        );
        if (!cancelled && !controller.signal.aborted) setCustomerMatches(rows);
      } catch {
        if (!cancelled) setCustomerMatches([]);
      } finally {
        if (!cancelled) setCustomerSearching(false);
      }
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [customerQuery, filters.customer_id, customerFilterLabel]);

  useEffect(() => () => customerAbortRef.current?.abort(), []);

  const fetchSales = useCallback(
    async (append = false) => {
      const seq = ++salesRequestSeq.current;
      salesAbortRef.current?.abort();
      const controller = new AbortController();
      salesAbortRef.current = controller;
      try {
        if (append) setLoadingMore(true);
        else setLoading(true);
        const params = new URLSearchParams();
        if (filters.date_from) params.set('date_from', filters.date_from);
        if (filters.date_to) params.set('date_to', filters.date_to);
        if (filters.q.trim()) params.set('q', filters.q.trim());
        if (filters.payment_method) params.set('payment_method', filters.payment_method);
        if (filters.status) params.set('status', filters.status);
        if (filters.customer_id) params.set('customer_id', filters.customer_id);
        if (isAdmin && filters.cashier_id) params.set('cashier_id', filters.cashier_id);
        params.set('limit', String(LIMIT));
        params.set('offset', String(append ? sales.length : 0));
        const result = await api<{ items: SaleListItem[]; total: number; has_more: boolean }>(
          `/sales?${params.toString()}`,
          { signal: controller.signal },
        );
        if (seq !== salesRequestSeq.current) return;
        if (append) setSales((prev) => [...prev, ...result.items]);
        else setSales(result.items);
        setTotal(result.total);
        setHasMore(result.has_more);
      } catch (e) {
        if (seq !== salesRequestSeq.current || controller.signal.aborted) return;
        onError((e as Error).message);
      } finally {
        if (seq === salesRequestSeq.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [filters, isAdmin, onError, sales.length],
  );

  // Fetch on filter change (debounced for text search)
  useEffect(() => {
    if (debounceRef.current) window.clearTimeout(debounceRef.current);
    const delay = filters.q !== '' ? 300 : 0;
    debounceRef.current = window.setTimeout(() => {
      void fetchSales(false);
    }, delay);
    return () => {
      if (debounceRef.current) window.clearTimeout(debounceRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters.date_from, filters.date_to, filters.q, filters.payment_method, filters.status, filters.cashier_id, filters.customer_id]);

  async function openSale(item: SaleListItem) {
    const seq = ++detailRequestSeq.current;
    setSelectedItem(item);
    setSelectedDetail(null);
    setDetailForbidden(false);
    try {
      setDetailLoading(true);
      const detail = await api<SaleDetail>(`/sales/${encodeURIComponent(item.invoice_no)}`);
      if (seq !== detailRequestSeq.current) return;
      setSelectedDetail(detail);
    } catch (e) {
      if (seq !== detailRequestSeq.current) return;
      const err = e as Error & { status?: number };
      const isForbidden = err.status === 403 || /permission|only view sales/i.test(err.message || '');
      if (isForbidden) {
        setDetailForbidden(true);
      } else {
        onError(err.message);
      }
      // If sale is VOIDED, backend get_sale_detail returns 409/404 (only COMPLETED).
      // We still show the list-item info; user can't view lines for voided sales.
      setSelectedDetail(null);
    } finally {
      if (seq === detailRequestSeq.current) setDetailLoading(false);
    }
  }

  function closeDetail() {
    detailRequestSeq.current += 1;
    setSelectedItem(null);
    setSelectedDetail(null);
    setDetailForbidden(false);
    setDetailLoading(false);
  }

  function quickRange(kind: 'today' | 'yesterday' | 'week' | 'month') {
    setQuickRangeKey(kind);
    const now = nowServer();
    if (kind === 'today') {
      setFilters((f) => ({ ...f, date_from: today(), date_to: today() }));
    } else if (kind === 'yesterday') {
      const y = new Date(now);
      y.setDate(y.getDate() - 1);
      const yStr = todayLocal(y);
      setFilters((f) => ({ ...f, date_from: yStr, date_to: yStr }));
    } else if (kind === 'week') {
      const w = new Date(now);
      w.setDate(w.getDate() - 6);
      setFilters((f) => ({ ...f, date_from: todayLocal(w), date_to: today() }));
    } else {
      const m = new Date(now);
      m.setDate(m.getDate() - 29);
      setFilters((f) => ({ ...f, date_from: todayLocal(m), date_to: today() }));
    }
  }

  function pickCustomerFilter(customer: CustomerOption) {
    const label = customer.name || customer.contact_no || 'Customer';
    setFilters((f) => ({ ...f, customer_id: customer.customer_id }));
    setCustomerQuery(label);
    setCustomerFilterLabel(label);
    setCustomerMatches([]);
  }

  function clearCustomerFilter() {
    setFilters((f) => ({ ...f, customer_id: '' }));
    setCustomerQuery('');
    setCustomerFilterLabel('');
    setCustomerMatches([]);
  }

  async function printReceipt(detail: SaleDetail) {
    // Receipt must use the shop profile, not a hardcoded product name.
    let fullShop: { address?: string | null; phone?: string | null; email?: string | null } | null = null;
    try {
      fullShop = await api('/branch/profile');
    } catch {
      // Contact block is optional; the receipt still prints with the shop name/logo.
    }
    try {
      const template = await loadDefaultTemplate(paperSize);
      const html = await buildReceiptHTML(detail, shop, fullShop, template, { autoPrint: false });
      await printHtml(html, { onError });
    } catch (e) {
      onError((e as Error).message);
    }
  }

  async function reprintSale(item: SaleListItem) {
    try {
      const detail = await api<SaleDetail>(`/sales/${encodeURIComponent(item.invoice_no)}`);
      await printReceipt(detail);
    } catch (e) {
      onError((e as Error).message);
    }
  }

  async function voidSale() {
    if (!selectedItem || !selectedDetail) return;
    if (selectedItem.is_voided) {
      onError('This sale is already voided.');
      return;
    }
    const ok = await modal.confirm({
      title: 'Void Sale',
      message: `Void ${selectedItem.invoice_no}? Stock, IMEI, warranty, drawer and reports will be reversed. The invoice number is never reused.`,
      confirmText: 'Void Sale',
      cancelText: 'Cancel',
    });
    if (!ok) return;
    const reason = await modal.prompt({
      title: 'Void reason',
      message: 'Enter the reason for voiding this sale',
      placeholder: 'Reason',
      confirmText: 'Continue',
    });
    if (!reason?.trim()) return;
        const pw = await modal.prompt({
      title: 'Admin re-authentication',
      message: 'Enter admin password to void this sale',
      placeholder: 'Password',
      confirmText: 'Void Sale',
      type: 'password',
    });
    if (!pw) return;
    try {
      await api(
        `/sales/${encodeURIComponent(selectedDetail.sale_id)}/void?reason=${encodeURIComponent(reason.trim())}&version=${encodeURIComponent(String(selectedDetail.version))}&admin_password=${encodeURIComponent(pw)}`,
        { method: 'POST' },
      );
      toast.success(`${selectedItem.invoice_no} voided.`);
      closeDetail();
      await fetchSales(false);
    } catch (e) {
      onError((e as Error).message);
    }
  }

  function startReturn(item: SaleListItem) {
    try {
      localStorage.setItem('ltpos_return_prefill', item.invoice_no);
    } catch {
      // ignore storage errors
    }
    closeDetail();
    onNavigate('Returns');
  }

  function goToReturn() {
    if (selectedItem) startReturn(selectedItem);
  }

  const selectedReturnLabel = selectedItem ? returnStatusText(selectedItem.return_status) : null;
  const selectedVoidReason = selectedItem
    ? (selectedItem.void_reason || selectedDetail?.void_reason || null)
    : null;
  const detailLines = Array.isArray(selectedDetail?.lines) ? selectedDetail.lines : [];
  const computedLineDiscount = detailLines.reduce((sum, line) => sum + Number(line.discount || 0), 0);
  const computedLineSubtotal = detailLines.reduce(
    (sum, line) => sum + Number(line.unit_price || 0) * Number(line.quantity || 0),
    0,
  );
  const detailDiscountTotal = selectedDetail?.discount_total != null
    ? Number(selectedDetail.discount_total)
    : computedLineDiscount;
  const detailSubtotal = selectedDetail?.subtotal != null
    ? Number(selectedDetail.subtotal)
    : detailLines.length > 0
      ? computedLineSubtotal
      : Number(selectedDetail?.grand_total ?? selectedItem?.grand_total ?? 0) + detailDiscountTotal;
  const detailPaymentRows: Array<{ key: string; method: string; amount: string | number }> = (() => {
    if (!selectedDetail) return [];
    if (Array.isArray(selectedDetail.payments) && selectedDetail.payments.length > 0) {
      return selectedDetail.payments.map((p, index) => ({
        key: `${p.payment_method ?? p.method ?? 'PAYMENT'}-${index}`,
        method: String(p.payment_method ?? p.method ?? 'PAYMENT').toUpperCase(),
        amount: p.amount,
      }));
    }
    const breakdown = (
      [
        ['CASH', selectedDetail.cash_amount],
        ['CARD', selectedDetail.card_amount],
        ['ONLINE', selectedDetail.online_amount],
      ] as const
    )
      .filter(([, amount]) => Number(amount || 0) > 0)
      .map(([method, amount]) => ({ key: method, method, amount: amount ?? 0 }));
    if (breakdown.length > 0) return breakdown;
    return [{
      key: 'fallback',
      method: (selectedDetail.payment_method_summary || selectedItem?.payment_summary || 'CREDIT').toUpperCase(),
      amount: selectedDetail.amount_paid ?? selectedDetail.grand_total,
    }];
  })();

  const detailPaymentDisplay = (() => {
    if (!selectedDetail) return null;
    const grandTotal = Number(selectedDetail.grand_total ?? selectedItem?.grand_total ?? 0);
    const amountPaid = selectedDetail.amount_paid != null ? Number(selectedDetail.amount_paid) : null;
    const balanceRaw = selectedDetail.balance_amount != null ? Number(selectedDetail.balance_amount) : null;
    const tenderedRaw = selectedDetail.tendered_amount != null ? Number(selectedDetail.tendered_amount) : null;
    const cashRaw = Number(selectedDetail.cash_amount || 0);
    const cardRaw = Number(selectedDetail.card_amount || 0);
    const onlineRaw = Number(selectedDetail.online_amount || 0);
    const explicitChange = selectedDetail.change_amount != null ? Math.max(0, Number(selectedDetail.change_amount)) : null;

    const changeAmount = (() => {
      if (explicitChange != null && explicitChange > 0.004) return explicitChange;
      if (balanceRaw != null && balanceRaw > 0.004) return balanceRaw;
      if (tenderedRaw != null && amountPaid != null && tenderedRaw > amountPaid + 0.004) return tenderedRaw - amountPaid;
      if (cashRaw + cardRaw + onlineRaw > grandTotal + 0.004) return cashRaw + cardRaw + onlineRaw - grandTotal;
      return 0;
    })();

    const hasChange = changeAmount > 0.004;
    const balanceDue = balanceRaw != null && balanceRaw < -0.004 ? Math.abs(balanceRaw) : 0;
    const appliedSum = detailPaymentRows.reduce((sum, row) => sum + Number(row.amount || 0), 0);
    const netPaid = amountPaid != null && Number.isFinite(amountPaid)
      ? amountPaid
      : Math.max(0, appliedSum - changeAmount);
    const isMultiPayment = detailPaymentRows.length > 1;
    const isSingleCashTender = !isMultiPayment && hasChange && detailPaymentRows.some((row) => row.method === 'CASH');

    const rows: Array<{ key: string; label: string; value: string; tone?: 'muted' | 'strong' | 'change' }> = [];
    if (isSingleCashTender) {
      const cashTendered = tenderedRaw != null && tenderedRaw > netPaid + 0.004
        ? tenderedRaw
        : Number(detailPaymentRows[0]?.amount ?? cashRaw);
      rows.push({ key: 'cash-tendered', label: 'Cash (tendered)', value: formatCurrency(cashTendered.toFixed(2)) });
      rows.push({ key: 'change', label: 'Change', value: formatCurrency(changeAmount.toFixed(2)), tone: 'change' });
      rows.push({ key: 'net-paid', label: 'Net paid', value: formatCurrency(netPaid.toFixed(2)), tone: 'strong' });
    } else if (isMultiPayment) {
      for (const row of detailPaymentRows) {
        rows.push({
          key: row.key,
          label: row.method,
          value: formatCurrency(row.amount),
        });
      }
      rows.push({ key: 'total-paid', label: 'Total paid', value: formatCurrency(netPaid.toFixed(2)), tone: 'strong' });
      if (hasChange) {
        rows.push({ key: 'change', label: 'Change', value: formatCurrency(changeAmount.toFixed(2)), tone: 'change' });
      }
    } else {
      for (const row of detailPaymentRows) {
        rows.push({
          key: row.key,
          label: row.method,
          value: formatCurrency(row.amount),
        });
      }
      rows.push({ key: 'paid', label: 'Paid', value: formatCurrency(netPaid.toFixed(2)), tone: 'strong' });
    }
    if (balanceDue > 0.004) {
      rows.push({ key: 'balance-due', label: 'Balance due', value: formatCurrency(balanceDue.toFixed(2)), tone: 'muted' });
    }
    return rows;
  })();

    return (
    <section style={{ display: 'grid', gap: '1rem', minWidth: 0 }}>
      {/* FILTERS */}
      <div className="glass panel">
        <div className="section-head">
          <div>
            <span className="eyebrow">SALES HISTORY</span>
            <h2>All sales</h2>
            <p className="muted">
              {isAdmin
                ? 'Full sales list. Search, filter, view details, void or start a return.'
                : 'Your sales history. Search, filter, view details or start a return.'}
            </p>
          </div>
          <button type="button" className="btn-secondary btn-sm" onClick={() => void fetchSales(false)} disabled={loading}>
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>

        <div className="form-grid compact" style={{ marginBottom: '0.5rem' }}>
          <label>
            From
            <input type="date" value={filters.date_from} onChange={(e) => { setQuickRangeKey(''); setFilters({ ...filters, date_from: e.target.value }); }} />
          </label>
          <label>
            To
            <input type="date" value={filters.date_to} onChange={(e) => { setQuickRangeKey(''); setFilters({ ...filters, date_to: e.target.value }); }} />
          </label>
          <div className="button-row sales-range-row">
            <button type="button" aria-pressed={quickRangeKey === 'today'} className={`sales-range-btn${quickRangeKey === 'today' ? ' is-active' : ''}`} onClick={() => quickRange('today')}>Today</button>
            <button type="button" aria-pressed={quickRangeKey === 'yesterday'} className={`sales-range-btn${quickRangeKey === 'yesterday' ? ' is-active' : ''}`} onClick={() => quickRange('yesterday')}>Yest</button>
            <button type="button" aria-pressed={quickRangeKey === 'week'} className={`sales-range-btn${quickRangeKey === 'week' ? ' is-active' : ''}`} onClick={() => quickRange('week')}>Week</button>
            <button type="button" aria-pressed={quickRangeKey === 'month'} className={`sales-range-btn${quickRangeKey === 'month' ? ' is-active' : ''}`} onClick={() => quickRange('month')}>Month</button>
          </div>
        </div>

        <div className="search-row" style={{ marginBottom: '0.5rem' }}>
          <input
            value={filters.q}
            onChange={(e) => setFilters({ ...filters, q: e.target.value })}
            placeholder="Search invoice / customer / phone / item code / description"
          />
        </div>

        <div className="form-grid compact">
          <label>
            Payment
            <select value={filters.payment_method} onChange={(e) => setFilters({ ...filters, payment_method: e.target.value })}>
              <option value="">All</option>
              <option value="CASH">Cash</option>
              <option value="CARD">Card</option>
              <option value="ONLINE">Online</option>
            </select>
          </label>
          <label>
            Status
            <select value={filters.status} onChange={(e) => setFilters({ ...filters, status: e.target.value })}>
              <option value="">All</option>
              <option value="COMPLETED">Completed</option>
              <option value="VOIDED">Voided</option>
            </select>
          </label>
          {isAdmin && (
            <label>
              Cashier
              <select value={filters.cashier_id} onChange={(e) => setFilters({ ...filters, cashier_id: e.target.value })}>
                <option value="">All cashiers</option>
                {cashiers.map((c) => (
                  <option key={c.user_id} value={c.user_id}>{c.display_name}</option>
                ))}
              </select>
            </label>
          )}
        </div>

        <div style={{ marginTop: '0.5rem', display: 'grid', gap: '0.35rem' }}>
          <label className="sales-filter-label" htmlFor="sales-customer-filter">Customer filter</label>
          <div className="search-row" style={{ margin: 0 }}>
            <input
              id="sales-customer-filter"
              value={customerQuery}
              onChange={(e) => {
                const value = e.target.value;
                setCustomerQuery(value);
                if (filters.customer_id && value.trim() !== customerFilterLabel) {
                  setFilters((f) => ({ ...f, customer_id: '' }));
                }
                if (!value.trim()) setCustomerFilterLabel('');
              }}
              placeholder="Filter by customer (phone or name)"
              aria-label="Filter by customer"
            />
            {(filters.customer_id || customerQuery) && (
              <button type="button" className="ghost" onClick={clearCustomerFilter}>Clear</button>
            )}
          </div>
          {customerSearching && <small className="muted">Searching customers…</small>}
          {filters.customer_id && <small className="muted">Showing only the selected customer’s sales.</small>}
          {!customerSearching && customerMatches.length > 0 && (
            <div className="list-stack">
              {customerMatches.map((customer) => (
                <button
                  type="button"
                  className="list-row customer-row"
                  key={customer.customer_id}
                  onClick={() => pickCustomerFilter(customer)}
                >
                  <span>
                    <b>{customer.name || formatPhoneDisplay(customer.contact_no) || 'Unnamed customer'}</b>
                    <small>{formatPhoneDisplay(customer.contact_no) || 'No phone number'}</small>
                  </span>
                  <span><Icon name="chevron-right" size={16} /></span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* FULL-WIDTH SALES TABLE */}
      <div className="glass panel sales-history-table-wrap sales-history-full-width">
        {loading && sales.length === 0 ? (
          <div style={{ padding: '2rem', textAlign: 'center' }}>
            <span className="spinner spinner-lg" />
            <p className="muted" style={{ marginTop: '0.5rem' }}>Loading sales…</p>
          </div>
        ) : sales.length === 0 ? (
          <div className="empty-state" style={{ padding: '2rem', textAlign: 'center' }}>
            <b>No sales for selected range</b>
            <span className="muted">Adjust the date range, filters or search term.</span>
          </div>
        ) : (
          <>
            <div className="data-table-wrap">
              <table className="data-table data-table--interactive">
                <thead>
                  <tr>
                    <th>Invoice No</th>
                    <th>Date / Time</th>
                    <th>Customer</th>
                    <th>Item Description</th>
                    <th className="num">Total</th>
                    <th>Status</th>
                    <th>Payment Method</th>
                    <th className="actions">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {sales.map((s) => {
                    const status = saleStatus(s.status, s.return_status);
                    const summary = itemSummaryDisplay(s);
                    return (
                      <tr
                        key={s.sale_id}
                        className={selectedItem?.sale_id === s.sale_id ? 'is-selected sales-history-row' : 'sales-history-row'}
                        onClick={() => void openSale(s)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault();
                            void openSale(s);
                          }
                        }}
                        tabIndex={0}
                        aria-label={`View sale ${s.invoice_no}`}
                      >
                        <td className="col-nowrap"><b>{s.invoice_no}</b></td>
                        <td className="col-nowrap">{new Date(s.sale_datetime).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}</td>
                        <td>{customerText(s.customer_name, s.customer_contact)}</td>
                        <td className="sales-item-description" title={summary.title}>
                          {summary.display}
                        </td>
                        <td className="num">Rs. {money(s.grand_total)}</td>
                        <td><span className={`sh-status ${status.className}`}>{status.label}</span></td>
                        <td><span className="sh-status sh-payment">{paymentMethodBadge(s)}</span></td>
                        <td className="actions" onClick={(event) => event.stopPropagation()}>
                          <div className="button-row sales-history-actions">
                            <button type="button" className="btn-ghost btn-sm" onClick={() => void openSale(s)}>View</button>
                            <button type="button" className="btn-ghost btn-sm" onClick={() => void reprintSale(s)}>Reprint</button>
                            {canCreateReturn && !s.is_voided && <button type="button" className="btn-ghost btn-sm" onClick={() => startReturn(s)}>Return</button>}
                            {isAdmin && !s.is_voided && <button type="button" className="btn-ghost-danger btn-sm" onClick={() => void openSale(s)}>Void</button>}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="sales-history-pagination">
              <span className="muted" style={{ fontSize: 'var(--text-xs)' }}>Showing {sales.length} of {total}</span>
              {hasMore && (
                <button className="btn-ghost btn-sm" onClick={() => void fetchSales(true)} disabled={loadingMore}>
                  {loadingMore ? 'Loading…' : 'Load more'}
                </button>
              )}
            </div>
          </>
        )}
      </div>

      {selectedItem && (
        <Modal onBackdropClick={closeDetail} ariaLabel={`Sale details for ${selectedItem.invoice_no}`}>
          <div className="modal-card sales-detail-modal" onClick={(event) => event.stopPropagation()}>
            <div className="modal-header">
              <div>
                <span className="eyebrow">SALE DETAIL</span>
                <h3>{selectedItem.invoice_no}</h3>
                <p className="muted" style={{ fontSize: 'var(--text-sm)', margin: '2px 0 0' }}>
                  {formatDateTimeLocal(selectedItem.sale_datetime)}
                </p>
              </div>
              <span className={`sh-status ${saleStatus(selectedItem.status, selectedItem.return_status).className}`}>
                {saleStatus(selectedItem.status, selectedItem.return_status).label}
              </span>
              <button type="button" className="modal-close" onClick={closeDetail} aria-label="Close sale details">
                <Icon name="close-x" size={18} />
              </button>
            </div>
            <div className="modal-body sales-detail-body">
              <div className="sales-detail-facts">
                <span>Customer</span><b>{customerText(selectedItem.customer_name, selectedItem.customer_contact)}</b>
                <span>Cashier</span><b>{selectedItem.cashier_name || '—'}</b>
                <span>Payment Method</span><b>{selectedItem.payment_summary || 'Credit'}</b>
                <span>Sale Status</span><b>{saleStatus(selectedItem.status, selectedItem.return_status).label}</b>
                {selectedReturnLabel && (
                  <>
                    <span>Return Status</span><b>{selectedReturnLabel}</b>
                  </>
                )}
              </div>

              <h4>Items</h4>
              {detailLoading ? (
                <div style={{ padding: '1rem', textAlign: 'center' }}><span className="spinner" /></div>
              ) : selectedDetail ? (
                <div className="data-table-wrap">
                  <table className="data-table data-table--compact">
                    <thead><tr><th>Description</th><th>Qty</th><th className="num">Unit Price</th><th className="num">Discount</th><th className="num">Final Total</th><th>Unit / Warranty</th></tr></thead>
                    <tbody>
                      {detailLines.map((line) => (
                        <tr key={line.sale_line_id}>
                          <td><b>{line.description || line.item_description || line.item_code || 'Item'}</b><small className="muted">{line.item_code}</small></td>
                          <td>{formatQty(line.quantity)}</td>
                          <td className="num">{formatCurrency(line.unit_price)}</td>
                          <td className="num">{formatCurrency(line.discount)}</td>
                          <td className="num">{formatCurrency(line.final_total)}</td>
                          <td>
                            {(line.serial_number || line.serialized_unit_id) ? (
                              <span className="sales-unit-chip">{line.serial_number || line.serialized_unit_id}</span>
                            ) : '—'}
                            {(line.warranty_type || line.warranty_duration_value || line.warranty_custom_rule) && (() => {
                              const wt = String(line.warranty_type ?? '').trim().toUpperCase();
                              const ws = String(line.warranty_status ?? '').trim().toUpperCase();
                              if (wt === 'NONE' || ws === 'NONE') {
                                return <small className="muted">Warranty: No warranty</small>;
                              }
                              if (wt === 'CHECKING ONLY' || wt === 'CHECKING' || ws === 'CHECKING_ONLY') {
                                const expiryText = line.warranty_expiry_date ? ` · Expires ${line.warranty_expiry_date}` : '';
                                const checkStatus = ws && ws !== 'CHECKING_ONLY' ? ` · ${ws.replace(/_/g, ' ')}` : '';
                                return <small className="muted">Warranty: Checking only{expiryText}{checkStatus}</small>;
                              }
                              const statusText = ws
                                ? ws.replace(/_/g, ' ')
                                : '';
                              return (
                                <small className="muted">
                                  Warranty: {line.warranty_custom_rule || `${line.warranty_duration_value ?? line.warranty_days ?? ''} ${line.warranty_type ?? ''}`.trim()}
                                  {line.warranty_expiry_date ? ` · Expires ${line.warranty_expiry_date}` : ''}
                                  {statusText ? ` · ${statusText}` : ''}
                                </small>
                              );
                            })()}
                          </td>
                        </tr>
                      ))}
                      {detailLines.length === 0 && <tr><td colSpan={6} className="muted">No line items recorded</td></tr>}
                    </tbody>
                  </table>
                </div>
              ) : detailForbidden ? (
                <p className="sales-detail-forbidden" role="alert">You do not have permission to view this sale detail.</p>
              ) : (
                <p className="muted">{selectedItem.is_voided ? 'Voided sales do not expose line items for viewing.' : 'No line items recorded'}</p>
              )}

              <div className="sales-detail-totals">
                <div><span>Subtotal</span><b>Rs. {money(detailSubtotal)}</b></div>
                <div><span>Discount</span><b>Rs. {money(detailDiscountTotal)}</b></div>
                <div className="sales-detail-grand-total"><span>Total</span><b>Rs. {money(selectedDetail?.grand_total ?? selectedItem.grand_total)}</b></div>
              </div>

              <h4>Payments</h4>
              {selectedDetail && detailPaymentDisplay ? (
                <div className="sales-payment-breakdown">
                  {detailPaymentDisplay.map((row) => (
                    <div key={row.key} className={row.tone ? `sales-payment-row--${row.tone}` : undefined}>
                      <span>{row.label}</span>
                      <b>{row.value}</b>
                    </div>
                  ))}
                </div>
              ) : detailForbidden ? (
                <p className="muted">Payment details unavailable (permission required).</p>
              ) : <p className="muted">Payment breakdown unavailable.</p>}
              {selectedVoidReason && <p className="error-banner">Void reason: {selectedVoidReason}</p>}
              {selectedDetail?.return_info && <p className="muted">Return information: {selectedDetail.return_info}</p>}
            </div>
            <div className="modal-actions sales-detail-actions">
              <div className="sales-detail-actions-left">
                <label className="muted sales-paper-select">
                  Paper
                  <select value={paperSize} onChange={(e) => setPaperSize(e.target.value as PaperSize)}>
                    <option value="80mm">80mm thermal</option><option value="A4">A4</option><option value="A5">A5</option><option value="A6">A6</option>
                  </select>
                </label>
                <button type="button" className="btn-secondary btn-sm" onClick={() => selectedDetail && void printReceipt(selectedDetail)} disabled={!selectedDetail}>Reprint</button>
                {canCreateReturn && !selectedItem.is_voided && <button type="button" className="btn-secondary btn-sm" onClick={goToReturn}>Return</button>}
                {isAdmin && !selectedItem.is_voided && <button type="button" className="btn-ghost-danger btn-sm" onClick={() => void voidSale()} disabled={!selectedDetail}>Void</button>}
              </div>
              <button type="button" className="btn-ghost btn-md" onClick={closeDetail}>Close</button>
            </div>
          </div>
        </Modal>
      )}

      {isAdmin && <ApprovalRequestsPanel onError={onError} />}
    </section>
  );
}