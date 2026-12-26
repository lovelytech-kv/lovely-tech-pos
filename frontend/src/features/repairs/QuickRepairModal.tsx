import { useEffect, useRef, useState } from 'react';
import { api } from '../../api/client';
import { Icon } from '../../components/Icon';
import { Modal } from '../../ui/Modal';
import { money } from '../../services/money';
import { moneyInputProps } from '../../utils/numberInput';
import { todayLocal } from '../../utils/date';
import { notifyCashChanged } from '../../lib/cashEvents';
import { toast } from '../../ui/toast';

type QuickService = {
  service_id: string;
  name: string;
  service_type: 'SOFTWARE' | 'HARDWARE';
  default_amount?: string | number | null;
};

export function QuickRepairModal({
  onClose,
  onSaved,
  onError,
}: {
  onClose: () => void;
  onSaved: () => void;
  onError: (message: string) => void;
}) {
  const [serviceDate, setServiceDate] = useState(todayLocal());
  const [device, setDevice] = useState('');
  const [serviceQuery, setServiceQuery] = useState('');
  const [services, setServices] = useState<QuickService[]>([]);
  const [selectedService, setSelectedService] = useState<QuickService | null>(null);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [searchingServices, setSearchingServices] = useState(false);
  const [serviceType, setServiceType] = useState<'SOFTWARE' | 'HARDWARE'>('SOFTWARE');
  const [amount, setAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<'CASH' | 'CARD' | 'ONLINE'>('CASH');
  const [notes, setNotes] = useState('');
  const [addingService, setAddingService] = useState(false);
  const [saving, setSaving] = useState(false);
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const abortRef = useRef<AbortController | null>(null);

  async function loadServices(term: string) {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setSearchingServices(true);
    try {
      const qs = term.trim() ? `?q=${encodeURIComponent(term.trim())}` : '';
      const rows = await api<QuickService[]>(`/repairs/services${qs}`, { signal: controller.signal });
      if (!controller.signal.aborted) {
        setServices(Array.isArray(rows) ? rows : []);
      }
    } catch {
      if (!controller.signal.aborted) setServices([]);
    } finally {
      if (!controller.signal.aborted) setSearchingServices(false);
    }
  }

  useEffect(() => {
    const id = window.setTimeout(() => { void loadServices(serviceQuery); }, 300);
    return () => {
      window.clearTimeout(id);
      abortRef.current?.abort();
    };
  }, [serviceQuery]);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && !saving) onClose();
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose, saving]);

  function pickService(svc: QuickService) {
    setSelectedService(svc);
    setServiceQuery(svc.name);
    setServiceType(svc.service_type);
    if (!amount && svc.default_amount != null && Number(svc.default_amount) > 0) {
      setAmount(String(svc.default_amount));
    }
    setDropdownOpen(false);
  }

  async function createNewService() {
    const name = serviceQuery.trim();
    if (!name || addingService) return;
    setAddingService(true);
    try {
      const created = await api<QuickService>('/repairs/services', {
        method: 'POST',
        body: JSON.stringify({
          name,
          service_type: serviceType,
          default_amount: amount && Number(amount) > 0 ? amount : null,
        }),
      });
      setSelectedService(created);
      setServiceQuery(created.name);
      setDropdownOpen(false);
      await loadServices('');
      toast.success(`Added service: ${created.name}`);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setAddingService(false);
    }
  }

  async function save() {
    if (saving) return;
    const svcName = serviceQuery.trim();
    if (!svcName) {
      onError('Select or enter a repair/service name.');
      return;
    }
    const amtNum = Number(amount);
    if (!Number.isFinite(amtNum) || amtNum <= 0) {
      onError('Enter a valid amount greater than zero.');
      return;
    }
    setSaving(true);
    try {
      await api('/repairs/quick', {
        method: 'POST',
        body: JSON.stringify({
          service_date: serviceDate || todayLocal(),
          device: device.trim() || null,
          service_id: selectedService?.name.toLowerCase() === svcName.toLowerCase() ? selectedService.service_id : null,
          service_name: svcName,
          service_type: serviceType,
          amount: amtNum.toFixed(2),
          payment_method: paymentMethod,
          notes: notes.trim() || null,
          idempotency_key: idempotencyKey,
        }),
      });
      if (paymentMethod === 'CASH') notifyCashChanged();
      toast.success('Quick repair saved to Repair History');
      onSaved();
      onClose();
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  const exactMatch = services.some((s) => s.name.toLowerCase() === serviceQuery.trim().toLowerCase());

  return (
    <Modal
      role="dialog"
      ariaModal
      ariaLabel="Quick Repair"
      onBackdropClick={() => !saving && onClose()}
    >
      <div className="modal-card quick-repair-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header qr-modal-header">
          <div className="qr-header-identity">
            <span className="qr-header-icon" aria-hidden="true">
              <Icon name="wrench" size={20} />
            </span>
            <div>
              <span className="eyebrow">FAST SERVICE ENTRY</span>
              <h3>Quick Repair</h3>
              <p className="muted qr-header-sub">
                Record a completed walk-in service directly to Repair History and payments.
              </p>
            </div>
          </div>
          <button type="button" className="modal-close" aria-label="Close quick repair" disabled={saving} onClick={onClose}>
            <Icon name="close-x" size={18} />
          </button>
        </div>

        <div className="modal-body quick-repair-body">
          <div className="qr-grid-2">
            <label className="qr-field">
              <span>Date</span>
              <input type="date" value={serviceDate} onChange={(e) => setServiceDate(e.target.value)} />
            </label>
            <label className="qr-field">
              <span>Device (optional)</span>
              <input
                value={device}
                onChange={(e) => setDevice(e.target.value)}
                placeholder="e.g. Samsung A12 / iPhone 11"
              />
            </label>
          </div>

          <div className="qr-service-wrap">
            <label className="qr-field">
              <span>Repair / Service *</span>
              <div className="qr-search-input-wrap">
                <Icon name="search" size={15} className="qr-search-icon" />
                <input
                  value={serviceQuery}
                  onChange={(e) => {
                    setServiceQuery(e.target.value);
                    setSelectedService(null);
                    setDropdownOpen(true);
                  }}
                  onFocus={() => setDropdownOpen(true)}
                  onBlur={() => window.setTimeout(() => setDropdownOpen(false), 180)}
                  placeholder="Search or type new service (e.g. Software Flash, Tempered Fit)"
                  aria-label="Repair or service"
                  autoComplete="off"
                />
              </div>
            </label>
            {dropdownOpen && (
              <div className="rp-phone-suggest-dropdown qr-service-dropdown" role="listbox" aria-label="Quick repair services">
                {searchingServices && services.length === 0 && (
                  <div className="rp-phone-suggest-empty muted">Searching services…</div>
                )}
                {services.map((svc) => {
                  const isPicked = selectedService?.service_id === svc.service_id;
                  return (
                    <button
                      key={svc.service_id}
                      type="button"
                      className={`rp-phone-suggest-option qr-service-option${isPicked ? ' glass-selected' : ''}`}
                      role="option"
                      aria-selected={isPicked}
                      onMouseDown={(e) => { e.preventDefault(); pickService(svc); }}
                    >
                      <span className="qr-service-opt-main">
                        <b>{svc.name}</b>
                        <span className={`status-badge ${svc.service_type === 'SOFTWARE' ? 'status-info' : 'status-warning'}`}>
                          {svc.service_type}
                        </span>
                      </span>
                      <span className="qr-service-opt-price">
                        {svc.default_amount != null && Number(svc.default_amount) > 0
                          ? `Rs. ${money(svc.default_amount)}`
                          : 'Custom'}
                      </span>
                    </button>
                  );
                })}
                {serviceQuery.trim() && !exactMatch && (
                  <button
                    type="button"
                    className="rp-phone-suggest-option qr-add-service-opt"
                    disabled={addingService}
                    onMouseDown={(e) => { e.preventDefault(); void createNewService(); }}
                  >
                    <span className="qr-service-opt-main">
                      <b>+ Add &quot;{serviceQuery.trim()}&quot;</b>
                      <small className="muted">Save as {serviceType}</small>
                    </span>
                  </button>
                )}
                {!searchingServices && services.length === 0 && !serviceQuery.trim() && (
                  <div className="rp-phone-suggest-empty muted">Type a service name to search or add a new one.</div>
                )}
              </div>
            )}
          </div>

          <div className="qr-grid-3">
            <label className="qr-field">
              <span>Type</span>
              <select value={serviceType} onChange={(e) => setServiceType(e.target.value as 'SOFTWARE' | 'HARDWARE')}>
                <option value="SOFTWARE">SOFTWARE</option>
                <option value="HARDWARE">HARDWARE</option>
              </select>
            </label>
            <label className="qr-field">
              <span>Amount (Rs.) *</span>
              <input
                className="qr-amount-input"
                {...moneyInputProps(amount, setAmount)}
                placeholder="0.00"
                aria-label="Quick repair amount"
              />
            </label>
            <label className="qr-field">
              <span>Payment Method</span>
              <select value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value as 'CASH' | 'CARD' | 'ONLINE')}>
                <option value="CASH">CASH (drawer)</option>
                <option value="CARD">CARD</option>
                <option value="ONLINE">ONLINE</option>
              </select>
            </label>
          </div>

          <label className="qr-field">
            <span>Note (optional)</span>
            <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional technician or customer note" maxLength={500} />
          </label>
        </div>

        <div className="modal-actions qr-modal-footer">
          <span className="muted qr-footer-hint">
            {paymentMethod === 'CASH' ? 'Adds straight to today’s cash drawer.' : `Recorded as ${paymentMethod} payment.`}
          </span>
          <div className="button-row">
            <button type="button" className="btn-ghost btn-md" disabled={saving} onClick={onClose}>Cancel</button>
            <button type="button" className="btn-primary btn-md" disabled={saving || !serviceQuery.trim() || !amount} onClick={() => void save()}>
              {saving ? 'Saving…' : 'Save Quick Repair'}
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
