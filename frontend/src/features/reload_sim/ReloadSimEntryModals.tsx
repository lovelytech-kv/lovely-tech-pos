import { useMemo, useState, type FormEvent } from 'react';
import { api } from '../../api/client';
import { intInputProps, moneyInputProps } from '../../utils/numberInput';
import { toast } from '../../ui/toast';
import { Modal } from '../../ui/Modal';
import { Icon } from '../../components/Icon';
import {
  BrandPicker,
  DUPLICATE_CUSTOMER_SALE_MESSAGE,
  formatRs,
  isDuplicateCustomerSale,
  previewTotal,
  todayIso,
  type ReloadSimBrand,
} from './reloadSimShared';

type PaymentMethod = 'CASH' | 'ONLINE';

type BaseModalProps = {
  brands: ReloadSimBrand[];
  onClose: () => void;
  onSaved: () => void;
};

export function AddTopupModal({ brands, onClose, onSaved }: BaseModalProps) {
  const [brandId, setBrandId] = useState('');
  const [amount, setAmount] = useState('');
  const [source, setSource] = useState<'DRAWER' | 'OWNER'>('DRAWER');
  const [businessDate, setBusinessDate] = useState(todayIso);
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  async function submit(event?: FormEvent) {
    event?.preventDefault();
    if (saving) return;
    setError('');
    if (!brandId) {
      setError('Select a brand');
      return;
    }
    if (!amount.trim() || !(Number(amount) > 0)) {
      setError('Amount must be greater than 0');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(businessDate)) {
      setError('Enter a valid business date');
      return;
    }
    setSaving(true);
    try {
      await api('/reload-sim/topups', {
        method: 'POST',
        body: JSON.stringify({
          brand_id: brandId,
          amount,
          source,
          business_date: businessDate,
          notes: notes.trim() || null,
        }),
      });
      toast.success('Reload top-up recorded');
      onSaved();
      onClose();
    } catch (err) {
      const message = (err as Error).message || 'Could not record reload top-up';
      setError(message);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal ariaLabel="Add Topup" onBackdropClick={() => !saving && onClose()}>
      <form
        className="modal-card"
        style={{ width: 'min(520px, 100%)' }}
        onSubmit={(event) => void submit(event)}
      >
        <div className="modal-header">
          <h3>Add Topup</h3>
          <button
            type="button"
            className="modal-close"
            aria-label="Close add topup"
            disabled={saving}
            onClick={onClose}
          >
            <Icon name="close-x" size={16} />
          </button>
        </div>
        <div className="modal-body" style={{ display: 'grid', gap: 'var(--space-3)' }}>
          {error && (
            <div className="error-banner" role="alert">
              <span>{error}</span>
            </div>
          )}
          <BrandPicker
            label="Brand"
            value={brandId}
            onChange={setBrandId}
            brands={brands}
          />
          <label className="field">
            Amount (Rs.)
            <input
              {...moneyInputProps(amount, setAmount)}
              aria-label="Amount (Rs.)"
              placeholder="0.00"
            />
          </label>
          <label className="field">
            Source
            <select
              aria-label="Source"
              value={source}
              onChange={(event) =>
                setSource(event.target.value === 'OWNER' ? 'OWNER' : 'DRAWER')
              }
            >
              <option value="DRAWER">From Cash Drawer</option>
              <option value="OWNER">From Owner Personal</option>
            </select>
          </label>
          <label className="field">
            Business Date
            <input
              type="date"
              aria-label="Business Date"
              value={businessDate}
              onChange={(event) => setBusinessDate(event.target.value)}
            />
          </label>
          <label className="field">
            Notes
            <input
              aria-label="Notes"
              value={notes}
              placeholder="Optional"
              onChange={(event) => setNotes(event.target.value)}
            />
          </label>
          <p className="muted" style={{ fontSize: 'var(--text-xs)', margin: 0 }}>
            {source === 'DRAWER'
              ? "From Cash Drawer: This amount will be subtracted from today's cash drawer expected balance."
              : 'From Owner Personal: Does not affect cash drawer expected balance.'}
          </p>
        </div>
        <div className="modal-actions">
          <button type="button" className="btn-ghost" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={saving}>
            {saving ? 'Saving…' : 'Save Topup'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function AddCustomerSaleModal({ brands, onClose, onSaved }: BaseModalProps) {
  const [brandId, setBrandId] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('CASH');
  const [amount, setAmount] = useState('');
  const [businessDate, setBusinessDate] = useState(todayIso);
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  async function submit(event?: FormEvent) {
    event?.preventDefault();
    if (saving) return;
    setError('');
    if (!brandId) {
      setError('Select a brand');
      return;
    }
    if (!amount.trim() || !(Number(amount) > 0)) {
      setError('Amount must be greater than 0');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(businessDate)) {
      setError('Enter a valid business date');
      return;
    }
    setSaving(true);
    try {
      await api('/reload-sim/customer-sales', {
        method: 'POST',
        body: JSON.stringify({
          brand_id: brandId,
          payment_method: paymentMethod,
          amount,
          business_date: businessDate,
          notes: notes.trim() || null,
        }),
      });
      toast.success('Reload customer sale recorded');
      onSaved();
      onClose();
    } catch (err) {
      const message = (err as Error).message || 'Could not record reload customer sale';
      const friendly = isDuplicateCustomerSale(message)
        ? DUPLICATE_CUSTOMER_SALE_MESSAGE
        : message;
      setError(friendly);
      toast.error(friendly);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal ariaLabel="Enter Customer Sales" onBackdropClick={() => !saving && onClose()}>
      <form
        className="modal-card"
        style={{ width: 'min(520px, 100%)' }}
        onSubmit={(event) => void submit(event)}
      >
        <div className="modal-header">
          <h3>Enter Customer Sales</h3>
          <button
            type="button"
            className="modal-close"
            aria-label="Close enter customer sales"
            disabled={saving}
            onClick={onClose}
          >
            <Icon name="close-x" size={16} />
          </button>
        </div>
        <div className="modal-body" style={{ display: 'grid', gap: 'var(--space-3)' }}>
          {error && (
            <div className="error-banner" role="alert">
              <span>{error}</span>
            </div>
          )}
          <BrandPicker
            label="Brand"
            value={brandId}
            onChange={setBrandId}
            brands={brands}
          />
          <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="muted" style={{ fontSize: 'var(--text-xs)', marginBottom: 4 }}>
              Payment Method
            </legend>
            <div className="inline-control" role="radiogroup" aria-label="Payment Method">
              <label className="check">
                <input
                  type="radio"
                  name="modal-reload-payment-method"
                  value="CASH"
                  checked={paymentMethod === 'CASH'}
                  onChange={() => setPaymentMethod('CASH')}
                />
                CASH
              </label>
              <label className="check">
                <input
                  type="radio"
                  name="modal-reload-payment-method"
                  value="ONLINE"
                  checked={paymentMethod === 'ONLINE'}
                  onChange={() => setPaymentMethod('ONLINE')}
                />
                ONLINE
              </label>
            </div>
          </fieldset>
          <label className="field">
            Amount (Rs.)
            <input
              {...moneyInputProps(amount, setAmount)}
              aria-label="Amount (Rs.)"
              placeholder="0.00"
            />
          </label>
          <label className="field">
            Business Date
            <input
              type="date"
              aria-label="Business Date"
              value={businessDate}
              onChange={(event) => setBusinessDate(event.target.value)}
            />
          </label>
          <label className="field">
            Notes
            <input
              aria-label="Notes"
              value={notes}
              placeholder="Optional"
              onChange={(event) => setNotes(event.target.value)}
            />
          </label>
          <p className="muted" style={{ fontSize: 'var(--text-xs)', margin: 0 }}>
            Enter the total reload amount sold to customers for this brand and payment method. POS cash drawer includes CASH totals only.
          </p>
        </div>
        <div className="modal-actions">
          <button type="button" className="btn-ghost" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={saving}>
            {saving ? 'Saving…' : 'Save Customer Sale'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function AddSimBuyModal({ brands, onClose, onSaved }: BaseModalProps) {
  const [brandId, setBrandId] = useState('');
  const [unitBuyPrice, setUnitBuyPrice] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [drawerEffect, setDrawerEffect] = useState(true);
  const [businessDate, setBusinessDate] = useState(todayIso);
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const totalPreview = useMemo(
    () => previewTotal(unitBuyPrice, quantity),
    [unitBuyPrice, quantity],
  );

  async function submit(event?: FormEvent) {
    event?.preventDefault();
    if (saving) return;
    setError('');
    if (!brandId) {
      setError('Select a brand');
      return;
    }
    if (!unitBuyPrice.trim() || !(Number(unitBuyPrice) > 0)) {
      setError('Unit buy price must be greater than 0');
      return;
    }
    const qty = Number(quantity);
    if (!Number.isInteger(qty) || qty <= 0) {
      setError('Quantity must be a positive integer');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(businessDate)) {
      setError('Enter a valid business date');
      return;
    }
    setSaving(true);
    try {
      await api('/reload-sim/sim-buys', {
        method: 'POST',
        body: JSON.stringify({
          brand_id: brandId,
          unit_buy_price: unitBuyPrice,
          quantity: qty,
          drawer_effect: drawerEffect,
          business_date: businessDate,
          notes: notes.trim() || null,
        }),
      });
      toast.success('SIM buy recorded');
      onSaved();
      onClose();
    } catch (err) {
      const message = (err as Error).message || 'Could not record SIM buy';
      setError(message);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal ariaLabel="Add SIM Buy" onBackdropClick={() => !saving && onClose()}>
      <form
        className="modal-card"
        style={{ width: 'min(520px, 100%)' }}
        onSubmit={(event) => void submit(event)}
      >
        <div className="modal-header">
          <h3>Add SIM Buy</h3>
          <button
            type="button"
            className="modal-close"
            aria-label="Close add SIM buy"
            disabled={saving}
            onClick={onClose}
          >
            <Icon name="close-x" size={16} />
          </button>
        </div>
        <div className="modal-body" style={{ display: 'grid', gap: 'var(--space-3)' }}>
          {error && (
            <div className="error-banner" role="alert">
              <span>{error}</span>
            </div>
          )}
          <BrandPicker
            label="Brand"
            value={brandId}
            onChange={setBrandId}
            brands={brands}
          />
          <label className="field">
            Unit Buy Price (Rs.)
            <input
              {...moneyInputProps(unitBuyPrice, setUnitBuyPrice)}
              aria-label="Unit Buy Price (Rs.)"
              placeholder="0.00"
            />
          </label>
          <label className="field">
            Quantity
            <input
              {...intInputProps(quantity, setQuantity)}
              aria-label="Quantity"
            />
          </label>
          <div className="cash-total-box">
            <span>Total Cost</span>
            <strong>{formatRs(totalPreview)}</strong>
          </div>
          <label className="check">
            <input
              type="checkbox"
              checked={drawerEffect}
              onChange={(event) => setDrawerEffect(event.target.checked)}
            />
            Deduct from cash drawer
          </label>
          {drawerEffect && (
            <p className="muted" style={{ fontSize: 'var(--text-xs)', margin: 0 }}>
              This amount will be subtracted from today&apos;s cash drawer expected balance.
            </p>
          )}
          <label className="field">
            Business Date
            <input
              type="date"
              aria-label="Business Date"
              value={businessDate}
              onChange={(event) => setBusinessDate(event.target.value)}
            />
          </label>
          <label className="field">
            Notes
            <input
              aria-label="Notes"
              value={notes}
              placeholder="Optional"
              onChange={(event) => setNotes(event.target.value)}
            />
          </label>
        </div>
        <div className="modal-actions">
          <button type="button" className="btn-ghost" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={saving}>
            {saving ? 'Saving…' : 'Save SIM Buy'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function AddSimSaleModal({ brands, onClose, onSaved }: BaseModalProps) {
  const [brandId, setBrandId] = useState('');
  const [unitSalePrice, setUnitSalePrice] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('CASH');
  const [businessDate, setBusinessDate] = useState(todayIso);
  const [notes, setNotes] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const totalPreview = useMemo(
    () => previewTotal(unitSalePrice, quantity),
    [unitSalePrice, quantity],
  );

  async function submit(event?: FormEvent) {
    event?.preventDefault();
    if (saving) return;
    setError('');
    if (!brandId) {
      setError('Select a brand');
      return;
    }
    if (!unitSalePrice.trim() || !(Number(unitSalePrice) > 0)) {
      setError('Unit sale price must be greater than 0');
      return;
    }
    const qty = Number(quantity);
    if (!Number.isInteger(qty) || qty <= 0) {
      setError('Quantity must be a positive integer');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(businessDate)) {
      setError('Enter a valid business date');
      return;
    }
    setSaving(true);
    try {
      await api('/reload-sim/sim-sales', {
        method: 'POST',
        body: JSON.stringify({
          brand_id: brandId,
          unit_sale_price: unitSalePrice,
          quantity: qty,
          payment_method: paymentMethod,
          business_date: businessDate,
          notes: notes.trim() || null,
        }),
      });
      toast.success('SIM sale recorded');
      onSaved();
      onClose();
    } catch (err) {
      const message = (err as Error).message || 'Could not record SIM sale';
      setError(message);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal ariaLabel="Add SIM Sale" onBackdropClick={() => !saving && onClose()}>
      <form
        className="modal-card"
        style={{ width: 'min(520px, 100%)' }}
        onSubmit={(event) => void submit(event)}
      >
        <div className="modal-header">
          <h3>Add SIM Sale</h3>
          <button
            type="button"
            className="modal-close"
            aria-label="Close add SIM sale"
            disabled={saving}
            onClick={onClose}
          >
            <Icon name="close-x" size={16} />
          </button>
        </div>
        <div className="modal-body" style={{ display: 'grid', gap: 'var(--space-3)' }}>
          {error && (
            <div className="error-banner" role="alert">
              <span>{error}</span>
            </div>
          )}
          <BrandPicker
            label="Brand"
            value={brandId}
            onChange={setBrandId}
            brands={brands}
          />
          <label className="field">
            Unit Sale Price (Rs.)
            <input
              {...moneyInputProps(unitSalePrice, setUnitSalePrice)}
              aria-label="Unit Sale Price (Rs.)"
              placeholder="0.00"
            />
          </label>
          <label className="field">
            Quantity
            <input
              {...intInputProps(quantity, setQuantity)}
              aria-label="Quantity"
            />
          </label>
          <div className="cash-total-box">
            <span>Total Amount</span>
            <strong>{formatRs(totalPreview)}</strong>
          </div>
          <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="muted" style={{ fontSize: 'var(--text-xs)', marginBottom: 4 }}>
              Payment Method
            </legend>
            <div className="inline-control" role="radiogroup" aria-label="Payment Method">
              <label className="check">
                <input
                  type="radio"
                  name="modal-sim-payment-method"
                  value="CASH"
                  checked={paymentMethod === 'CASH'}
                  onChange={() => setPaymentMethod('CASH')}
                />
                CASH
              </label>
              <label className="check">
                <input
                  type="radio"
                  name="modal-sim-payment-method"
                  value="ONLINE"
                  checked={paymentMethod === 'ONLINE'}
                  onChange={() => setPaymentMethod('ONLINE')}
                />
                ONLINE
              </label>
            </div>
          </fieldset>
          <p className="muted" style={{ fontSize: 'var(--text-xs)', margin: 0 }}>
            {paymentMethod === 'CASH'
              ? 'CASH sale: included in cash drawer expected balance.'
              : 'ONLINE sale: not included in cash drawer.'}
          </p>
          <label className="field">
            Business Date
            <input
              type="date"
              aria-label="Business Date"
              value={businessDate}
              onChange={(event) => setBusinessDate(event.target.value)}
            />
          </label>
          <label className="field">
            Notes
            <input
              aria-label="Notes"
              value={notes}
              placeholder="Optional"
              onChange={(event) => setNotes(event.target.value)}
            />
          </label>
        </div>
        <div className="modal-actions">
          <button type="button" className="btn-ghost" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button type="submit" className="btn-primary" disabled={saving}>
            {saving ? 'Saving…' : 'Save SIM Sale'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
