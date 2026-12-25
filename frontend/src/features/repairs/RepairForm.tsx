import { useEffect, useRef, useState } from 'react';
import { api } from '../../api/client';
import { moneyInputProps } from '../../utils/numberInput';
import { formatPhoneDisplay, normalizePhone } from '../../utils/phone';

export type RepairFormValues = {
  device_brand: string;
  model: string;
  device_imei: string;
  repair_invoice_ref: string;
  customer_id: string | null;
  customer_name: string;
  contact_no: string;
  given_accessories: string;
  reported_fault: string;
  special_note: string;
  estimated_amount: string;
  advance_payment: string;
  advance_method: 'CASH' | 'CARD' | 'ONLINE';
};

type CustomerOption = {
  customer_id: string;
  name: string | null;
  contact_no: string | null;
  contact_no_normalized?: string | null;
};

type Props = { onCreated?: (result: any) => void; onError?: (message: string) => void };

const initial: RepairFormValues = {
  device_brand: '',
  model: '',
  device_imei: '',
  repair_invoice_ref: '',
  customer_id: null,
  customer_name: '',
  contact_no: '',
  given_accessories: '',
  reported_fault: '',
  special_note: '',
  estimated_amount: '',
  advance_payment: '',
  advance_method: 'CASH',
};

export function RepairForm({ onCreated, onError }: Props) {
  const [form, setForm] = useState<RepairFormValues>(initial);
  const [busy, setBusy] = useState(false);
  const [creatingCustomer, setCreatingCustomer] = useState(false);
  const [result, setResult] = useState<any>(null);
  const [advanceKey, setAdvanceKey] = useState(() => crypto.randomUUID());
  const [repairKey, setRepairKey] = useState(() => crypto.randomUUID());
  const [pendingAdvance, setPendingAdvance] = useState<{ repair_id: string; repair_no: string; amount: string; method: RepairFormValues['advance_method'] } | null>(null);

  // Customer phone auto-suggest
  const [suggestions, setSuggestions] = useState<CustomerOption[]>([]);
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [suggestLoading, setSuggestLoading] = useState(false);
  const [selectedCustomer, setSelectedCustomer] = useState<CustomerOption | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const set = <K extends keyof RepairFormValues>(key: K, value: RepairFormValues[K]) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  // Debounced 300ms phone lookup against /customers (matches normalized phone)
  useEffect(() => {
    const raw = form.contact_no.trim();
    if (selectedCustomer && normalizePhone(raw) === normalizePhone(selectedCustomer.contact_no)) {
      setSuggestions([]);
      setSuggestOpen(false);
      return;
    }
    const digits = raw.replace(/\D/g, '');
    if (digits.length < 3) {
      abortRef.current?.abort();
      setSuggestions([]);
      setSuggestOpen(false);
      return;
    }
    const timer = window.setTimeout(async () => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setSuggestLoading(true);
      try {
        const rows = await api<CustomerOption[]>(
          `/customers?q=${encodeURIComponent(raw)}&limit=8`,
          { signal: controller.signal },
        );
        if (!controller.signal.aborted) {
          setSuggestions(Array.isArray(rows) ? rows : []);
          setSuggestOpen(true);
        }
      } catch {
        if (!controller.signal.aborted) {
          setSuggestions([]);
        }
      } finally {
        if (!controller.signal.aborted) setSuggestLoading(false);
      }
    }, 300);
    return () => {
      window.clearTimeout(timer);
      abortRef.current?.abort();
    };
  }, [form.contact_no, selectedCustomer]);

  function handleSelectCustomer(cust: CustomerOption) {
    setSelectedCustomer(cust);
    setForm((prev) => ({
      ...prev,
      customer_id: cust.customer_id,
      customer_name: cust.name || prev.customer_name,
      contact_no: formatPhoneDisplay(cust.contact_no, cust.contact_no_normalized) || cust.contact_no || prev.contact_no,
    }));
    setSuggestions([]);
    setSuggestOpen(false);
  }

  function clearLinkedCustomer() {
    setSelectedCustomer(null);
    setForm((prev) => ({ ...prev, customer_id: null }));
  }

  function handlePhoneChange(val: string) {
    setForm((prev) => ({
      ...prev,
      contact_no: val,
      customer_id: selectedCustomer && normalizePhone(val) === normalizePhone(selectedCustomer.contact_no)
        ? prev.customer_id
        : null,
    }));
    if (selectedCustomer && normalizePhone(val) !== normalizePhone(selectedCustomer.contact_no)) {
      setSelectedCustomer(null);
    }
  }

  function handlePhoneBlur() {
    const formatted = formatPhoneDisplay(form.contact_no);
    if (formatted && formatted !== form.contact_no) {
      set('contact_no', formatted);
    }
    window.setTimeout(() => setSuggestOpen(false), 180);
  }

  async function createAndLinkCustomer() {
    const name = form.customer_name.trim();
    const phone = form.contact_no.trim();
    if (!name && !phone) {
      onError?.('Enter a customer name or phone number to create a customer.');
      return;
    }
    setCreatingCustomer(true);
    try {
      const created = await api<CustomerOption>('/customers', {
        method: 'POST',
        body: JSON.stringify({
          name: name || null,
          contact_no: phone || null,
        }),
      });
      handleSelectCustomer(created);
    } catch (e) {
      onError?.((e as Error).message);
    } finally {
      setCreatingCustomer(false);
    }
  }

  async function submit() {
    if (busy) return;
    if (!form.device_brand.trim() && !form.model.trim()) return onError?.('Enter the device brand or model.');
    if (!form.reported_fault.trim()) return onError?.('Reported Fault is required.');
    const advance = pendingAdvance ? Number(pendingAdvance.amount) : Number(form.advance_payment || 0);
    if (!Number.isFinite(advance) || advance < 0) return onError?.('Advance payment must be zero or a valid amount.');
    if (advance > 0 && advanceKey.length < 8) setAdvanceKey(crypto.randomUUID());
    setBusy(true);
    try {
      let created: { repair_id: string; repair_no: string } | null = pendingAdvance;
      if (!created) {
        const createdRepair = await api('/repairs', {
          method: 'POST',
          body: JSON.stringify({
            idempotency_key: repairKey,
            device_brand: form.device_brand.trim() || null,
            model: form.model.trim() || null,
            device_imei: form.device_imei.trim() || null,
            repair_invoice_ref: form.repair_invoice_ref.trim() || null,
            customer_id: form.customer_id || null,
            customer_name: form.customer_name.trim() || null,
            contact_no: form.contact_no.trim() || null,
            given_accessories: form.given_accessories.trim() || null,
            reported_fault: form.reported_fault.trim(),
            special_note: form.special_note.trim() || null,
            estimated_amount: form.estimated_amount || null,
          }),
        });
        created = { repair_id: createdRepair.repair_id, repair_no: createdRepair.repair_no };
        if (advance > 0) setPendingAdvance({ ...created, amount: form.advance_payment, method: form.advance_method });
      }

      let advanceResult: any = null;
      if (advance > 0 && created) {
        const paymentAmount = pendingAdvance?.amount ?? form.advance_payment;
        const paymentMethod = pendingAdvance?.method ?? form.advance_method;
        advanceResult = await api(`/repairs/${created.repair_id}/payment`, {
          method: 'POST',
          body: JSON.stringify({
            method: paymentMethod,
            amount: paymentAmount,
            payment_type: 'RECEIPT',
            idempotency_key: advanceKey,
          }),
        });
      }
      setResult({
        ...created,
        repair_invoice_ref: form.repair_invoice_ref.trim(),
        device_imei: form.device_imei.trim(),
        advance_payment: pendingAdvance?.amount ?? form.advance_payment,
        advance_proof_no: advanceResult?.proof_no,
      });
      setPendingAdvance(null);
      setSelectedCustomer(null);
      setSuggestions([]);
      setSuggestOpen(false);
      setForm(initial);
      setAdvanceKey(crypto.randomUUID());
      setRepairKey(crypto.randomUUID());
      onCreated?.(created);
    } catch (e) {
      onError?.((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="glass panel repair-form-card">
      <div className="section-head">
        <div>
          <h2>{pendingAdvance ? 'Complete Repair Advance Payment' : 'New Repair Job'}</h2>
          <p className="muted">
            {pendingAdvance
              ? `Repair ${pendingAdvance.repair_no} was created. Retry the advance payment safely without creating another repair.`
              : 'Record intake details before accepting the device. Warranty is selected at handover.'}
          </p>
        </div>
      </div>
      <div className="form-grid repair-form-grid" aria-disabled={Boolean(pendingAdvance)}>
        <div className="repair-form-section-title span-3">Device &amp; customer</div>
        <label>
          Device Brand
          <input
            disabled={Boolean(pendingAdvance)}
            value={form.device_brand}
            onChange={(e) => set('device_brand', e.target.value)}
            placeholder="Samsung"
          />
        </label>
        <label>
          Model
          <input
            disabled={Boolean(pendingAdvance)}
            value={form.model}
            onChange={(e) => set('model', e.target.value)}
            placeholder="A12"
          />
        </label>
        <label>
          IMEI / Serial (optional)
          <input
            disabled={Boolean(pendingAdvance)}
            value={form.device_imei}
            onChange={(e) => set('device_imei', e.target.value)}
            placeholder="IMEI / serial"
          />
        </label>

        <div className="rp-phone-suggest-wrap">
          <label>
            Contact No.
            <input
              type="tel"
              disabled={Boolean(pendingAdvance)}
              value={form.contact_no}
              onChange={(e) => handlePhoneChange(e.target.value)}
              onFocus={() => { if (suggestions.length > 0) setSuggestOpen(true); }}
              onBlur={handlePhoneBlur}
              placeholder="077 029 0008 (optional)"
              autoComplete="off"
            />
          </label>
          {selectedCustomer && (
            <div className="rp-linked-customer-chip">
              <span>Linked: <b>{selectedCustomer.name || formatPhoneDisplay(selectedCustomer.contact_no, selectedCustomer.contact_no_normalized)}</b></span>
              <button type="button" className="btn-ghost btn-xs" onClick={clearLinkedCustomer}>Unlink</button>
            </div>
          )}
          {!selectedCustomer && (form.contact_no.trim() || form.customer_name.trim()) && !pendingAdvance && (
            <div className="rp-linked-customer-actions">
              <button
                type="button"
                className="btn-ghost btn-xs"
                disabled={creatingCustomer}
                onClick={() => void createAndLinkCustomer()}
              >
                {creatingCustomer ? 'Creating…' : '+ Create new customer'}
              </button>
            </div>
          )}
          {suggestOpen && (
            <div className="rp-phone-suggest-dropdown" role="listbox" aria-label="Matching customers">
              {suggestLoading && <div className="rp-phone-suggest-empty muted">Searching…</div>}
              {!suggestLoading && suggestions.length === 0 && (
                <div className="rp-phone-suggest-empty muted">
                  No existing customer matches this phone.
                  <button
                    type="button"
                    className="btn-secondary btn-xs"
                    disabled={creatingCustomer}
                    onMouseDown={(e) => { e.preventDefault(); void createAndLinkCustomer(); }}
                  >
                    + Create new customer
                  </button>
                </div>
              )}
              {!suggestLoading && suggestions.map((cust) => (
                <button
                  key={cust.customer_id}
                  type="button"
                  className="rp-phone-suggest-option"
                  role="option"
                  aria-selected={selectedCustomer?.customer_id === cust.customer_id}
                  onMouseDown={(e) => { e.preventDefault(); handleSelectCustomer(cust); }}
                >
                  <b>{cust.name || 'Unnamed customer'}</b>
                  <small>{formatPhoneDisplay(cust.contact_no, cust.contact_no_normalized) || 'No phone'}</small>
                </button>
              ))}
            </div>
          )}
        </div>

        <label>
          Customer Name
          <input
            disabled={Boolean(pendingAdvance)}
            value={form.customer_name}
            onChange={(e) => set('customer_name', e.target.value)}
            placeholder="Optional"
          />
        </label>

        <label>
          Manual Invoice Ref (optional)
          <input
            disabled={Boolean(pendingAdvance)}
            value={form.repair_invoice_ref}
            onChange={(e) => set('repair_invoice_ref', e.target.value)}
            placeholder="e.g. INV-1042"
          />
        </label>

        <div className="repair-form-section-title span-3">Fault, estimate &amp; advance</div>
        <label className="span-2">
          Reported Fault
          <textarea
            disabled={Boolean(pendingAdvance)}
            value={form.reported_fault}
            onChange={(e) => set('reported_fault', e.target.value)}
            placeholder="Customer reported fault"
          />
        </label>
        <div className="repair-form-stack">
          <label>
            Estimate (Rs)
            <input
              disabled={Boolean(pendingAdvance)}
              {...moneyInputProps(form.estimated_amount, (v) => set('estimated_amount', v))}
            />
          </label>
          <label>
            Given Accessories
            <input
              disabled={Boolean(pendingAdvance)}
              value={form.given_accessories}
              onChange={(e) => set('given_accessories', e.target.value)}
              placeholder="Charger, SIM tray..."
            />
          </label>
        </div>
        <label>
          Advance Payment (Rs)
          <input
            disabled={Boolean(pendingAdvance)}
            {...moneyInputProps(pendingAdvance?.amount ?? form.advance_payment, (v) => set('advance_payment', v))}
          />
        </label>
        <label>
          Advance Method
          <select
            disabled={Boolean(pendingAdvance)}
            value={pendingAdvance?.method ?? form.advance_method}
            onChange={(e) => set('advance_method', e.target.value as RepairFormValues['advance_method'])}
          >
            <option value="CASH">Cash</option>
            <option value="CARD">Card</option>
            <option value="ONLINE">Online</option>
          </select>
        </label>
        <label className="span-3">
          Special Note
          <textarea
            disabled={Boolean(pendingAdvance)}
            value={form.special_note}
            onChange={(e) => set('special_note', e.target.value)}
            placeholder="Special instructions / notes"
          />
        </label>
      </div>
      <div className="form-actions repair-form-actions">
        <button type="button" className="btn-primary btn-md" disabled={busy} onClick={submit}>
          {busy ? 'Processing…' : pendingAdvance ? 'Retry Advance Payment' : 'Create Repair Job'}
        </button>
        <button
          type="button"
          className="btn-secondary btn-md"
          disabled={busy}
          onClick={() => {
            if (!pendingAdvance) {
              setForm(initial);
              setSelectedCustomer(null);
              setSuggestions([]);
              setSuggestOpen(false);
              setResult(null);
            }
          }}
        >
          Clear
        </button>
      </div>
      {result && (
        <div className="success-banner">
          Repair created: <b>{result.repair_no}</b>
          {result.repair_invoice_ref ? ` · Invoice ${result.repair_invoice_ref}` : ''}
          {result.advance_payment ? ` · Advance Rs. ${result.advance_payment} · ${result.advance_proof_no || 'Payment recorded'}` : ''}
        </div>
      )}
    </section>
  );
}
