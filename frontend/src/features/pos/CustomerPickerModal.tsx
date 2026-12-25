import { useEffect, useRef, useState } from 'react';
import { api } from '../../api/client';
import { Icon } from '../../components/Icon';
import { Modal } from '../../ui/Modal';
import { formatPhoneDisplay, normalizePhone } from '../../utils/phone';

export type PickerCustomer = {
  customer_id: string;
  name: string | null;
  contact_no: string | null;
  contact_no_normalized?: string | null;
};

type Props = {
  selectedCustomerId?: string | null;
  initialView?: 'search' | 'new';
  onSelect: (customer: PickerCustomer | null) => void;
  onClose: () => void;
};

const digitsOnly = (value: string | null | undefined): string => (value || '').replace(/\D/g, '');

function customerLabel(customer: PickerCustomer): string {
  return customer.name?.trim() || formatPhoneDisplay(customer.contact_no, customer.contact_no_normalized) || customer.contact_no?.trim() || 'Unnamed customer';
}

export function CustomerPickerModal({
  selectedCustomerId = null,
  initialView = 'search',
  onSelect,
  onClose,
}: Props) {
  const [view, setView] = useState<'search' | 'new'>(initialView);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<PickerCustomer[]>([]);
  const [pendingId, setPendingId] = useState<string | null>(selectedCustomerId ?? null);
  const [pendingCustomer, setPendingCustomer] = useState<PickerCustomer | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [retryToken, setRetryToken] = useState(0);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [notes, setNotes] = useState('');
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  const [duplicateCount, setDuplicateCount] = useState(0);
  const [checkingPhone, setCheckingPhone] = useState(false);

  const searchRef = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const phoneRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const savingRef = useRef(saving);
  const dirtyRef = useRef(false);
  const requestCloseRef = useRef<() => void>(() => undefined);

  const dirty = view === 'new' && (phone.trim().length > 0 || name.trim().length > 0 || notes.trim().length > 0);

  function requestClose() {
    if (savingRef.current) return;
    if (dirtyRef.current && !window.confirm('Discard the new customer details?')) return;
    onClose();
  }

  useEffect(() => {
    savingRef.current = saving;
  }, [saving]);

  useEffect(() => {
    dirtyRef.current = dirty;
  }, [dirty]);

  useEffect(() => {
    requestCloseRef.current = requestClose;
  }, [onClose, dirty, saving]);

  // ESC closes the picker, but a dirty quick-add form must be confirmed first (G3).
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      requestCloseRef.current();
    };
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  }, []);

  useEffect(() => {
    if (view === 'search') searchRef.current?.focus();
    else nameRef.current?.focus();
  }, [view]);

  useEffect(() => {
    return () => abortRef.current?.abort();
  }, []);

  // Debounced search (300ms). Empty query shows the most recently created customers.
  useEffect(() => {
    if (view !== 'search') return;
    const term = query.trim();
    const delay = term ? 300 : 0;
    const timer = window.setTimeout(async () => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setSearching(true);
      setSearchError('');
      try {
        const path = term
          ? `/customers?q=${encodeURIComponent(term)}&limit=15`
          : '/customers?limit=10';
        const rows = await api<PickerCustomer[]>(path, { signal: controller.signal });
        if (!controller.signal.aborted) {
          setResults(rows);
          if (pendingId) {
            const match = rows.find((row) => row.customer_id === pendingId);
            if (match) setPendingCustomer(match);
          }
        }
      } catch (e) {
        if (controller.signal.aborted) return;
        setSearchError((e as Error).message || 'Customer search failed. Please retry.');
      } finally {
        if (!controller.signal.aborted) setSearching(false);
      }
    }, delay);
    return () => window.clearTimeout(timer);
  }, [query, view, retryToken]);

  // Duplicate phone warning (allowed, but the cashier must see it). Uses normalized Sri Lanka phone.
  useEffect(() => {
    if (view !== 'new') return;
    const raw = phone.trim();
    const normTarget = normalizePhone(raw);
    const target = digitsOnly(raw);
    if (target.length < 3) {
      setDuplicateCount(0);
      setCheckingPhone(false);
      return;
    }
    let cancelled = false;
    setCheckingPhone(true);
    const timer = window.setTimeout(async () => {
      try {
        const rows = await api<PickerCustomer[]>(`/customers?q=${encodeURIComponent(raw)}&limit=50`);
        if (!cancelled) {
          setDuplicateCount(rows.filter((row) => {
            const rowNorm = row.contact_no_normalized || normalizePhone(row.contact_no);
            return (normTarget && rowNorm && rowNorm === normTarget) || digitsOnly(row.contact_no) === target;
          }).length);
        }
      } catch {
        if (!cancelled) setDuplicateCount(0);
      } finally {
        if (!cancelled) setCheckingPhone(false);
      }
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [phone, view]);

  function openNewCustomer() {
    setFormError('');
    setView('new');
  }

  function handleNewCancel() {
    if (savingRef.current) return;
    if (dirtyRef.current && !window.confirm('Discard the new customer details?')) return;
    if (initialView === 'new') {
      onClose();
      return;
    }
    setName('');
    setPhone('');
    setNotes('');
    setFormError('');
    setDuplicateCount(0);
    setView('search');
  }

  function confirmSelection() {
    if (pendingId === null) {
      onSelect(null);
      onClose();
      return;
    }
    const chosen = pendingCustomer ?? results.find((row) => row.customer_id === pendingId) ?? null;
    onSelect(chosen);
    onClose();
  }

  async function save() {
    if (saving) return;
    const trimmedName = name.trim();
    const trimmedPhone = phone.trim();
    const trimmedNotes = notes.trim();
    if (!trimmedName) {
      setFormError('Customer name is required.');
      nameRef.current?.focus();
      return;
    }
    if (!trimmedPhone) {
      setFormError('Phone number is required.');
      phoneRef.current?.focus();
      return;
    }
    setSaving(true);
    setFormError('');
    try {
      const created = await api<PickerCustomer>('/customers', {
        method: 'POST',
        body: JSON.stringify({
          name: trimmedName,
          contact_no: trimmedPhone,
          notes: trimmedNotes || null,
        }),
      });
      onSelect(created);
      onClose();
    } catch (e) {
      setFormError((e as Error).message || 'Could not create the customer. Please retry.');
    } finally {
      setSaving(false);
    }
  }

  const canConfirmSelect = pendingId === null || !!pendingCustomer || results.some((r) => r.customer_id === pendingId);

  return (
    <Modal
      role="dialog"
      ariaModal
      ariaLabel={view === 'search' ? 'Select Customer' : 'New Customer'}
      onBackdropClick={requestClose}
    >
      <div className="modal-card customer-picker-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3 id="customer-picker-title">{view === 'search' ? 'Select Customer' : 'New Customer'}</h3>
          <button type="button" className="modal-close" onClick={requestClose} aria-label="Close" disabled={saving}>
            <Icon name="close-x" size={16} />
          </button>
        </div>

        <div className="modal-body customer-picker-body">
          {view === 'search' ? (
            <>
              <div className="customer-picker-search-wrap">
                <Icon name="search" size={16} className="customer-picker-search-icon" />
                <input
                  id="customer-picker-search"
                  ref={searchRef}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search name or phone..."
                  aria-label="Search name or phone"
                  autoComplete="off"
                  aria-describedby={searchError ? 'customer-picker-search-error' : undefined}
                />
              </div>

              {searching && (
                <div className="customer-picker-loading">
                  <span className="spinner" /> Searching customers…
                </div>
              )}

              {searchError && (
                <div id="customer-picker-search-error" role="alert" className="customer-picker-error">
                  <span className="field-error">{searchError}</span>
                  <button type="button" className="btn-ghost btn-sm" onClick={() => setRetryToken((value) => value + 1)}>
                    Retry search
                  </button>
                </div>
              )}

              {!searchError && (
                <div className="customer-picker-list" role="radiogroup" aria-label="Customers">
                  <label
                    className={`customer-picker-option${pendingId === null ? ' is-selected' : ''}`}
                    onDoubleClick={() => { onSelect(null); onClose(); }}
                  >
                    <input
                      type="radio"
                      name="pos-customer-choice"
                      checked={pendingId === null}
                      onChange={() => {
                        setPendingId(null);
                        setPendingCustomer(null);
                      }}
                    />
                    <span className="customer-picker-option-main">
                      <b>Walk-in Customer</b>
                      <small className="customer-picker-default-tag">(default)</small>
                    </span>
                  </label>

                  {!searching && results.map((customer) => {
                    const selected = pendingId === customer.customer_id;
                    return (
                      <label
                        key={customer.customer_id}
                        className={`customer-picker-option${selected ? ' is-selected' : ''}`}
                        onDoubleClick={() => { onSelect(customer); onClose(); }}
                      >
                        <input
                          type="radio"
                          name="pos-customer-choice"
                          checked={selected}
                          onChange={() => {
                            setPendingId(customer.customer_id);
                            setPendingCustomer(customer);
                          }}
                        />
                        <span className="customer-picker-option-main">
                          <b>{customerLabel(customer)}</b>
                          <small>{formatPhoneDisplay(customer.contact_no, customer.contact_no_normalized) || 'No phone number'}</small>
                        </span>
                      </label>
                    );
                  })}

                  {!searching && results.length === 0 && (
                    <div className="customer-picker-empty muted">
                      {query.trim() ? 'No matching customers found.' : 'No saved customers yet.'}
                    </div>
                  )}
                </div>
              )}

              <div className="modal-actions customer-picker-footer">
                <button type="button" className="btn-secondary btn-md" onClick={openNewCustomer}>
                  + New Customer
                </button>
                <div className="customer-picker-footer-right">
                  <button type="button" className="btn-ghost btn-md" onClick={requestClose}>Cancel</button>
                  <button
                    type="button"
                    className="btn-primary btn-md"
                    disabled={!canConfirmSelect}
                    onClick={confirmSelection}
                  >
                    Select
                  </button>
                </div>
              </div>
            </>
          ) : (
            <form
              className="customer-picker-form"
              onSubmit={(e) => {
                e.preventDefault();
                void save();
              }}
            >
              <div className="field">
                <label htmlFor="customer-picker-name">Name *</label>
                <input
                  id="customer-picker-name"
                  ref={nameRef}
                  value={name}
                  onChange={(e) => { setName(e.target.value); setFormError(''); }}
                  placeholder="Customer name"
                  autoComplete="off"
                  required
                />
              </div>

              <div className="field">
                <label htmlFor="customer-picker-phone">Phone *</label>
                <input
                  id="customer-picker-phone"
                  ref={phoneRef}
                  type="tel"
                  value={phone}
                  onChange={(e) => { setPhone(e.target.value); setFormError(''); }}
                  onBlur={() => {
                    const fmt = formatPhoneDisplay(phone);
                    if (fmt && fmt !== phone) setPhone(fmt);
                  }}
                  placeholder="07X XXX XXXX"
                  autoComplete="off"
                  required
                />
                {checkingPhone && (
                  <small className="muted customer-picker-checking">
                    <span className="spinner" /> Checking for duplicate phone…
                  </small>
                )}
                {!checkingPhone && duplicateCount > 0 && (
                  <small className="customer-picker-dup-warn">
                    {duplicateCount} {duplicateCount === 1 ? 'customer has' : 'customers have'} this phone number. Saving is allowed, but check it is not a duplicate.
                  </small>
                )}
              </div>

              <div className="field">
                <label htmlFor="customer-picker-notes">Notes</label>
                <input
                  id="customer-picker-notes"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Optional notes"
                  autoComplete="off"
                />
              </div>

              {formError && <p className="field-error" role="alert">{formError}</p>}

              <div className="modal-actions">
                <button type="button" className="btn-ghost btn-md" onClick={handleNewCancel} disabled={saving}>
                  Cancel
                </button>
                <button type="submit" className="btn-primary btn-md" disabled={saving}>
                  {saving ? 'Saving…' : 'Save & Select'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </Modal>
  );
}
