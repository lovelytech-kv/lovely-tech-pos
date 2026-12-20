import { useEffect, useMemo, useState } from 'react';
import { api } from '../../api/client';
import { Icon } from '../../components/Icon';
import { notifyCashChanged } from '../../lib/cashEvents';
import { formatQty, money, moneyPositive } from '../../services/money';
import { moneyInputProps, intInputProps } from '../../utils/numberInput';
import { useMyPermissions } from '../../hooks/useMyPermissions';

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
  date?: string;
  lines: SaleLine[];
};

type ReturnInfo = {
  return_id: string;
  return_no: string;
  original_sale_id: string;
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

export function ReturnsWorkspace({ isAdmin, onError }: Props) {
  const permissions = useMyPermissions();
  const canCreateReturn = isAdmin || (permissions ?? []).includes('RETURN_CREATE');
  const [saleQuery, setSaleQuery] = useState('');
  const [sale, setSale] = useState<Sale | null>(null);
  const [lines, setLines] = useState<ReturnLineDraft[]>([]);
  const [returnCharge, setReturnCharge] = useState('0.00');
  const [reason, setReason] = useState('');
  const [returnId, setReturnId] = useState('');
  const [returnInfo, setReturnInfo] = useState<ReturnInfo | null>(null);
  const [refunds, setRefunds] = useState<RefundPayment[]>([]);
  const [refundMethod, setRefundMethod] = useState('CASH');
  const [refundAmount, setRefundAmount] = useState('');
  const [refundReference, setRefundReference] = useState('');
  const [lastResult, setLastResult] = useState<any>(null);
  const [busy, setBusy] = useState(false);
    const [refundKey, setRefundKey] = useState(() => crypto.randomUUID());
  // M10 — one key per return attempt; reused on retry, replaced after success.
  const [returnKey, setReturnKey] = useState(() => crypto.randomUUID());

  // Pre-fill from Sales History "Return" button
  useEffect(() => {
    try {
      const prefill = localStorage.getItem('ltpos_return_prefill');
      if (prefill) {
        setSaleQuery(prefill);
        localStorage.removeItem('ltpos_return_prefill');
        // E11 — arriving from Sales History should open the sale immediately.
        void findSale(prefill);
      }
    } catch {
      // ignore storage errors
    }
  }, []);

  const selectedTotal = useMemo(
    () => lines.reduce((sum, line) => {
      if (!moneyPositive(line.return_qty)) return sum;
      const ratio = Number(line.return_qty) / Math.max(Number(line.quantity), 1);
      const lineTotal = Number(line.final_total) * ratio;
      return sum + lineTotal;
    }, 0),
    [lines],
  );

  async function findSale(queryOverride?: string) {
    const query = (queryOverride ?? saleQuery).trim();
    if (!query) {
      onError('Enter the completed sale ID or invoice number.');
      return;
    }
    try {
      const result = await api<Sale>(`/sales/${encodeURIComponent(query)}`);
      setSale(result);
      setSaleQuery(result.invoice_no);
      setLines((result.lines || []).map((line) => ({ ...line, return_qty: '0', condition: 'GOOD' })));
      setLastResult(null);
    } catch (error) {
      onError((error as Error).message);
    }
  }

  function updateLine(lineId: string, patch: Partial<ReturnLineDraft>) {
    setLines((current) => current.map((line) => line.sale_line_id === lineId ? { ...line, ...patch } : line));
  }

  async function completeReturn() {
    if (busy || !sale) return;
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
      setBusy(true);
      const result = await api<any>('/returns', {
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
      setLastResult(result);
      setReturnId(result.return_id);
      setReturnKey(crypto.randomUUID());
      notifyCashChanged();
      setLines((current) => current.map((line) => ({ ...line, return_qty: '0' })));
      await loadReturn(result.return_id);
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function loadReturn(id = returnId) {
    const normalized = id.trim();
    if (!normalized) {
      onError('Enter a return ID.');
      return;
    }
    try {
      const [info, payments] = await Promise.all([
        api<ReturnInfo>(`/returns/${encodeURIComponent(normalized)}`),
        api<RefundPayment[]>(`/returns/${encodeURIComponent(normalized)}/refund-payments`),
      ]);
      setReturnId(info.return_id);
      setReturnInfo(info);
      setRefunds(payments);
    } catch (error) {
      onError((error as Error).message);
    }
  }

  async function recordRefund() {
    if (!returnInfo) {
      onError('Load a return before recording a refund.');
      return;
    }
    if (!moneyPositive(refundAmount)) {
      onError('Enter a valid refund amount.');
      return;
    }
    if (Number(refundAmount) > Number(returnInfo.remaining_refund)) {
      onError('Refund amount cannot exceed the remaining refund.');
      return;
    }
    try {
      const result = await api<any>(`/returns/${encodeURIComponent(returnInfo.return_id)}/refund-payment`, {
        method: 'POST',
        body: JSON.stringify({
          idempotency_key: refundKey,
          payment_method: refundMethod,
          amount: refundAmount,
          reference: refundReference.trim() || null,
        }),
      });
      setLastResult(result);
      setRefundAmount('');
      setRefundReference('');
      setRefundKey(crypto.randomUUID());
      notifyCashChanged();
      await loadReturn(returnInfo.return_id);
    } catch (error) {
      onError((error as Error).message);
    }
  }

  function handleSaleSearch() {
    void findSale();
  }

  if (!canCreateReturn) {
    return (
      <section className="workspace">
        <div className="glass panel">
          <div className="section-head">
            <div>
              <span className="eyebrow">AFTER-SALES</span>
              <h2>Return / Exchange</h2>
              <p className="muted">Returns and exchanges require the <b>RETURN_CREATE</b> permission. Ask an Admin to grant it, then sign in again.</p>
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
    <section className="workspace">
      <div className="split returns-split">
        <div className="glass panel">
          <div className="section-head">
            <div>
              <span className="eyebrow">AFTER-SALES</span>
              <h2>Return / Exchange</h2>
              <p className="muted">Find the original sale, select returned quantities, complete the return, then process refund or exchange.</p>
            </div>
            <button
              type="button"
              className="btn-secondary btn-sm"
              onClick={() => { setSaleQuery(''); setSale(null); setLines([]); setLastResult(null); }}
            >
              Reset form
            </button>
          </div>

          <div className="search-row">
            <input
              value={saleQuery}
              onChange={(event) => setSaleQuery(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); handleSaleSearch(); } }}
              placeholder="Completed sale ID / invoice number"
            />
            <button type="button" className="btn-primary btn-md" onClick={handleSaleSearch}>Find Sale</button>
          </div>

          {sale && (
            <>
              <div className="success-banner">
                <b>{sale.invoice_no}</b> · Sale ID {sale.sale_id} · Rs. {money(sale.grand_total)}
              </div>

              <div className="list-stack">
                {lines.map((line) => (
                  <div className="claim-row return-line" key={line.sale_line_id}>
                    <div>
                      <b>{line.item_code} · {line.description}</b>
                      <small>Sold {formatQty(line.quantity)} · Line total Rs. {money(line.final_total)}</small>
                    </div>
                    <input
                      className="qty-input"
                      {...intInputProps(line.return_qty, (v) => updateLine(line.sale_line_id, { return_qty: v }), 0)}
                      max={line.quantity}
                      aria-label={`Return quantity for ${line.item_code}`}
                    />
                    <select aria-label={`Condition for ${line.item_code}`} value={line.condition} onChange={(event) => updateLine(line.sale_line_id, { condition: event.target.value as 'GOOD' | 'DAMAGED' })}>
                      <option value="GOOD">Good</option>
                      <option value="DAMAGED">Damaged</option>
                    </select>
                  </div>
                ))}
              </div>

              <div className="status-strip">
                <div><span>Selected refund estimate</span><b>Rs. {selectedTotal.toFixed(2)}</b></div>
                <div><span>Admin override</span><b>{isAdmin ? 'Available' : 'Not available'}</b></div>
              </div>

              <div className="form-grid compact">
                <input {...moneyInputProps(returnCharge, setReturnCharge)} placeholder="Return charge" />
                <input value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Required return reason" />
              </div>
              <button className="btn-primary btn-md" disabled={busy} onClick={() => void completeReturn()}>{busy ? 'Processing return…' : 'Complete Return'}</button>
            </>
          )}

          {!sale && <div className="empty-state"><b>Start with the original sale</b><span>Use the sale ID or invoice number printed on the customer document.</span></div>}
        </div>

        <div className="glass panel">
          <div className="section-head">
            <div>
              <span className="eyebrow">REFUND</span>
              <h2>Refund payment</h2>
              <p className="muted">Refund payments are idempotent so a retry cannot create a duplicate payment.</p>
            </div>
            <button
              type="button"
              className="btn-secondary btn-sm"
              onClick={() => { setReturnId(''); setReturnInfo(null); setRefunds([]); setRefundAmount(''); setRefundReference(''); }}
            >
              Clear
            </button>
          </div>
          <div className="search-row">
            <input value={returnId} onChange={(event) => setReturnId(event.target.value)} placeholder="Return ID" />
            <button type="button" className="btn-primary btn-md" onClick={() => void loadReturn()}>Load Return</button>
          </div>

          {returnInfo ? (
            <>
              <div className="day-card">
                <span>Return</span><b>{returnInfo.return_no}</b>
                <span>Status</span><b>{returnInfo.status}</b>
                <span>Refund total</span><b>Rs. {money(returnInfo.refund_total)}</b>
                <span>Paid</span><b>Rs. {money(returnInfo.paid_total)}</b>
                <span>Remaining</span><b>Rs. {money(returnInfo.remaining_refund)}</b>
              </div>
              <div className="payment-grid">
                <select value={refundMethod} onChange={(event) => setRefundMethod(event.target.value)}>
                  <option value="CASH">Cash</option>
                  <option value="CARD">Card</option>
                  <option value="ONLINE">Online</option>
                </select>
                <input {...moneyInputProps(refundAmount, setRefundAmount)} placeholder="Refund amount" />
                <input value={refundReference} onChange={(event) => setRefundReference(event.target.value)} placeholder="Reference (optional)" />
              </div>
              <button className="btn-primary btn-md" disabled={!moneyPositive(refundAmount) || Number(refundAmount) > Number(returnInfo.remaining_refund)} onClick={() => void recordRefund()}>Record Refund Payment</button>
              <div className="list-stack">
                {refunds.map((payment) => (
                  <div className="stock-row" key={payment.payment_id}>
                    <span>{payment.payment_method} · {new Date(payment.payment_datetime).toLocaleString()}{payment.reference ? ` · ${payment.reference}` : ''}</span>
                    <b>Rs. {money(payment.amount)}</b>
                  </div>
                ))}
              </div>
            </>
          ) : <div className="empty-state"><span>Load a completed return to see refund status and payment history.</span></div>}
        </div>
      </div>

      <ExchangeWorkspacePanel onError={onError} />
    </section>
  );
}

/* ────────────────────────────────────────────────────────────────────────
 * Chunk 40 — ITEM 3: guided, atomic exchange workflow.
 *
 * The old flow asked the cashier to create a sale elsewhere and paste two
 * UUIDs. This panel walks through find-invoice → return items → replacement
 * items → review, then calls the single `/exchanges/process` endpoint which
 * creates the Return, Sale and Exchange in one transaction.
 * ──────────────────────────────────────────────────────────────────────── */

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
  return_no: string;
  invoice_no: string;
  return_value: string | number;
  new_sale_total: string | number;
  difference_amount: string | number;
  status: string;
  customer_name?: string | null;
  customer_contact?: string | null;
};

const EXCHANGE_STEPS = ['Find invoice', 'Return items', 'New items', 'Review'] as const;

function roundMoney(value: number): string {
  return money((Math.round(value * 100) / 100).toFixed(2));
}

function ExchangeWorkspacePanel({ onError }: { onError: (message: string) => void }) {
  const [open, setOpen] = useState(false);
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
  const [historyRows, setHistoryRows] = useState<ExchangeHistoryRow[]>([]);
  const [historyBusy, setHistoryBusy] = useState(false);

  async function loadHistory() {
    try {
      setHistoryBusy(true);
      setHistoryRows(await api<ExchangeHistoryRow[]>('/exchanges?limit=20'));
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setHistoryBusy(false);
    }
  }

  useEffect(() => {
    void loadHistory();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function resetFlow() {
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

  function startExchange() {
    resetFlow();
    setOpen(true);
  }

  function closeExchange() {
    if (busy) return;
    setOpen(false);
  }

  async function searchInvoices() {
    const term = invoiceQuery.trim();
    if (!term) {
      onError('Enter an invoice number, customer name or phone number.');
      return;
    }
    try {
      setInvoiceBusy(true);
      const rows = await api<ExchangeInvoiceOption[]>(`/sales/exchange-search?q=${encodeURIComponent(term)}`);
      setInvoiceResults(rows);
      if (!rows.length) onError(`No completed sale matches "${term}".`);
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setInvoiceBusy(false);
    }
  }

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
    setReturnDrafts((current) => current.map((line) => line.sale_line_id === lineId ? { ...line, ...patch } : line));
  }

  async function searchCatalog() {
    const term = catalogQuery.trim();
    if (!term) {
      onError('Enter an item code or description to search the catalogue.');
      return;
    }
    try {
      setCatalogBusy(true);
      setSerialPick(null);
      setCatalogResults(await api<ExchangeCatalogItem[]>(`/inventory/items/search?q=${encodeURIComponent(term)}&limit=20`));
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setCatalogBusy(false);
    }
  }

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
    setNewLines((current) => current.map((line) => line.key === key ? { ...line, ...patch } : line));
  }

  function removeNewLine(key: string) {
    setNewLines((current) => current.filter((line) => line.key !== key));
  }

  const selectedReturnLines = returnDrafts.filter((line) => moneyPositive(line.return_qty));
  const grossReturnValue = selectedReturnLines.reduce((sum, line) => {
    const ratio = Number(line.return_qty) / Math.max(Number(line.quantity), 1);
    return sum + Number(line.final_total) * ratio;
  }, 0);
  // Match ReturnService exactly: refund_total = gross refund − return charge.
  const returnValue = grossReturnValue - Number(returnCharge || 0);
  const newSaleValue = newLines.reduce((sum, line) => sum + Number(line.quantity || 0) * Number(line.unit_price || 0), 0);
  const netDifference = newSaleValue - returnValue;
  // Mirror the POS sale split-payment inputs: cash is capped at the remaining
  // sale balance (the rest is change), Card/Online are applied as entered.
  const exchangeCashPortion = Math.min(Number(cash || 0), Math.max(0, newSaleValue - Number(card || 0) - Number(online || 0)));
  const exchangeTotalPaid = exchangeCashPortion + Number(card || 0) + Number(online || 0);
  const exchangeChangeDue = Math.max(0, Number(cash || 0) - exchangeCashPortion);
  const exchangeRemaining = Math.max(0, newSaleValue - exchangeTotalPaid);
  const exchangeIsFullyPaid = exchangeRemaining < 0.01 || exchangeTotalPaid >= newSaleValue;
  const exchangePayments = [
    ['CASH', exchangeCashPortion > 0 ? exchangeCashPortion.toFixed(2) : ''],
    ['CARD', card],
    ['ONLINE', online],
  ].filter(([, value]) => moneyPositive(String(value))).map(([method, amount]) => ({ method, amount: String(amount) }));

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
    setStep((current) => (current > 1 ? (current - 1) as 1 | 2 | 3 : current));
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
      await loadHistory();
    } catch (error) {
      onError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="glass panel">
        <div className="section-head">
          <div>
            <span className="eyebrow">EXCHANGE</span>
            <h2>Process exchange</h2>
            <p className="muted">Return items and sell replacements in one guided flow. The return, replacement sale and exchange link are created atomically.</p>
          </div>
        </div>
        <div className="returns-exchange-cta">
          <button type="button" className="btn-primary btn-md" onClick={startExchange}>
            <Icon name="return-undo" size={16} /> Process Exchange
          </button>
        </div>

        <div className="section-head returns-history-head">
          <div>
            <h3 style={{ margin: 0 }}>Exchange history</h3>
            <p className="muted">Latest 20 exchanges for this branch.</p>
          </div>
          <button type="button" className="btn-secondary btn-sm" disabled={historyBusy} onClick={() => void loadHistory()}>
            {historyBusy ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
        {historyRows.length === 0 ? (
          <div className="empty-state"><span>No exchanges recorded yet.</span></div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>Exchange</th><th>Date</th><th>Invoice</th><th>Return</th><th>Return value</th><th>New sale</th><th>Difference</th></tr>
              </thead>
              <tbody>
                {historyRows.map((row) => (
                  <tr key={row.exchange_id}>
                    <td><b>{row.exchange_no}</b><br /><small>{row.customer_name || row.customer_contact || 'Walk-in'}</small></td>
                    <td>{new Date(row.date).toLocaleString()}</td>
                    <td>{row.invoice_no}</td>
                    <td>{row.return_no}</td>
                    <td>Rs. {money(row.return_value)}</td>
                    <td>Rs. {money(row.new_sale_total)}</td>
                    <td><b>{Number(row.difference_amount) < 0 ? 'Refund ' : 'Collect '}Rs. {money(Math.abs(Number(row.difference_amount)))}</b></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {open && (
        <div className="modal-overlay" role="dialog" aria-modal="true" onClick={closeExchange}>
          <div className="modal-card exchange-modal" onClick={(event) => event.stopPropagation()}>
            <div className="modal-header">
              <div>
                <h3>Process Exchange</h3>
                <p className="muted" style={{ margin: '4px 0 0' }}>Return value vs new sale value, with the net difference paid or refunded.</p>
              </div>
              <button type="button" className="modal-close" aria-label="Close" onClick={closeExchange}><Icon name="close-x" size={18} /></button>
            </div>
            <div className="modal-body">
              <div className="exchange-steps" aria-label="Exchange steps">
                {EXCHANGE_STEPS.map((label, index) => {
                  const number = index + 1;
                  return (
                    <span key={label} className={`exchange-step ${step === number ? 'active' : ''} ${step > number ? 'done' : ''}`}>
                      <b>{step > number ? <Icon name="check" size={13} /> : number}</b>{label}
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
                    <div><span>Return value</span><b>Rs. {money(result.return_value)}</b></div>
                    <div><span>New sale value</span><b>Rs. {money(result.new_sale_total)}</b></div>
                    <div className={Number(result.difference_amount) >= 0 ? 'positive' : 'negative'}>
                      <span>{Number(result.difference_amount) >= 0 ? 'Customer pays' : 'Refund customer'}</span>
                      <b>Rs. {money(Math.abs(Number(result.difference_amount)))}</b>
                    </div>
                  </div>
                  <div className="modal-actions">
                    <button type="button" className="btn-ghost btn-md" onClick={closeExchange}>Close</button>
                    <button type="button" onClick={startExchange}>New exchange</button>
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
                          onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void searchInvoices(); } }}
                          placeholder="Invoice no., customer name or phone"
                        />
                        <button type="button" className="btn-secondary btn-md" disabled={invoiceBusy} onClick={() => void searchInvoices()}>{invoiceBusy ? 'Searching…' : 'Search'}</button>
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
                              <small>{option.customer_name || option.customer_contact || 'Walk-in'} · {new Date(option.sale_datetime).toLocaleString()}</small>
                            </span>
                            <span><b>Rs. {money(option.grand_total)}</b><Icon name="chevron-right" size={16} /></span>
                          </button>
                        ))}
                        {invoiceResults.length === 0 && <p className="muted">Search by invoice number, customer or phone to begin.</p>}
                      </div>
                    </div>
                  )}

                  {step === 2 && sale && (
                    <div className="exchange-step-body">
                      <div className="success-banner">
                        <b>{sale.invoice_no}</b> · Original total Rs. {money(sale.grand_total)}
                      </div>
                      <label className="exchange-label">Returned items and condition</label>
                      <div className="list-stack">
                        {returnDrafts.map((line) => (
                          <div className="claim-row return-line" key={line.sale_line_id}>
                            <div>
                              <b>{line.item_code} · {line.description}</b>
                              <small>Sold {formatQty(line.quantity)} · Line total Rs. {money(line.final_total)}</small>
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
                              onChange={(event) => updateReturnLine(line.sale_line_id, { condition: event.target.value as 'GOOD' | 'DAMAGED' })}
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
                          onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void searchCatalog(); } }}
                          placeholder="Item code, description or barcode"
                        />
                        <button type="button" className="btn-secondary btn-md" disabled={catalogBusy} onClick={() => void searchCatalog()}>{catalogBusy ? 'Searching…' : 'Search'}</button>
                      </div>
                      <div className="list-stack">
                        {catalogResults.map((item) => (
                          <div className="claim-row exchange-result" key={item.item_id}>
                            <div>
                              <b>{item.item_code} · {item.description}</b>
                              <small>Stock {item.stock} · Rs. {item.sale_price == null ? 'No price' : money(item.sale_price)}{item.is_serialized ? ' · Serialized' : ''}</small>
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
                      {newLines.length === 0 ? <p className="muted">No replacement items added yet.</p> : (
                        <div className="list-stack">
                          {newLines.map((line) => (
                            <div className="exchange-new-line" key={line.key}>
                              <div>
                                <b>{line.item_code} · {line.description}</b>
                                <small>{line.serial_unit_no ? `Serial ${line.serial_unit_no}` : line.is_serialized ? 'Serialized item' : 'Stock item'}</small>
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
                            <span className="amount">Rs. {money(exchangeChangeDue.toFixed(2))}</span>
                          </div>
                        )}
                        {exchangePayments.length > 0 && (
                          <div className={`sales-paid-status ${exchangeIsFullyPaid ? 'complete' : ''}`}>
                            <span>{exchangeIsFullyPaid ? <><Icon name="success-check" size={14} /> Paid in full</> : 'Remaining'}</span>
                            <span>Rs. {money((exchangeIsFullyPaid ? exchangeTotalPaid : exchangeRemaining).toFixed(2))} / Rs. {money(newSaleValue)}</span>
                          </div>
                        )}
                      </div>
                      <div className="form-grid compact">
                        <select value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value as 'CASH' | 'CARD' | 'ONLINE')} aria-label="Settlement method">
                          <option value="CASH">Cash</option>
                          <option value="CARD">Card</option>
                          <option value="ONLINE">Online</option>
                        </select>
                        <div className="exchange-review-meta">
                          <span>{selectedReturnLines.length} returned line(s) · {newLines.length} replacement line(s)</span>
                          <small>{sale.invoice_no} · {reason.trim()}</small>
                        </div>
                      </div>
                      <p className="muted">Completing creates a completed return, a completed replacement sale and the exchange link in one database transaction. The drawer is settled for the net difference only.</p>
                    </div>
                  )}

                  <div className="modal-actions">
                    {step > 1 && <button type="button" className="btn-ghost btn-md" disabled={busy} onClick={goBack}>Back</button>}
                    <button type="button" className="btn-ghost btn-md" disabled={busy} onClick={closeExchange}>Cancel</button>
                    {step < 4
                      ? <button type="button" onClick={goNext} disabled={busy}>{step === 1 ? 'Continue' : step === 2 ? 'Next: new items' : 'Review exchange'}</button>
                      : <button type="button" onClick={() => void submitExchange()} disabled={busy}>{busy ? 'Processing exchange…' : 'Complete Exchange'}</button>}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}