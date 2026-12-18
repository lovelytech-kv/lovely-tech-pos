import { useEffect, useState } from 'react';
import { Icon } from '../../components/Icon';
import { toast } from '../../ui/toast';
import {
  DEFAULT_POS_PREFERENCES,
  fetchPosPreferences,
  readCachedPosPreferences,
  savePosPreferences,
  type DiscountMethod,
  type PaymentMethodPref,
  type PosPreferences,
} from './posPreferences';

const DISCOUNT_OPTIONS: Array<{ value: DiscountMethod; label: string; hint: string }> = [
  { value: 'RS', label: 'Rs', hint: 'Fixed rupee discount' },
  { value: 'PERCENT', label: '%', hint: 'Percentage discount' },
  { value: 'BOTH', label: 'Both', hint: 'Switch between Rs and %' },
];

const PAYMENT_OPTIONS: Array<{ value: PaymentMethodPref; label: string }> = [
  { value: 'CASH', label: 'Cash' },
  { value: 'CARD', label: 'Card' },
  { value: 'ONLINE', label: 'Online' },
];

export function PreferencesCard() {
  const [prefs, setPrefs] = useState<PosPreferences>(() => readCachedPosPreferences());
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    fetchPosPreferences()
      .then((next) => {
        if (alive) setPrefs(next);
      })
      .catch(() => {
        if (alive) setPrefs((current) => current ?? { ...DEFAULT_POS_PREFERENCES });
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  async function update(patch: Partial<PosPreferences>) {
    const previous = prefs;
    const optimistic = { ...prefs, ...patch };
    setPrefs(optimistic);
    setSaving(true);
    try {
      const saved = await savePosPreferences(patch);
      setPrefs(saved);
      toast.success('Preference saved');
    } catch (e) {
      setPrefs(previous);
      toast.error((e as Error).message || 'Could not save preference');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="settings-prefs-grid" aria-busy={loading || saving}>
      <div className="settings-card">
        <div className="settings-card-title">
          <div>
            <h3>Default discount method</h3>
            <p className="muted">Choose the discount input style selected when POS opens.</p>
          </div>
          <span className="settings-symbol"><Icon name="sliders" size={20} /></span>
        </div>
        <div className="settings-radio-row" role="radiogroup" aria-label="Default discount method">
          {DISCOUNT_OPTIONS.map((option) => (
            <label
              key={option.value}
              className={`settings-radio-option${prefs.default_discount_method === option.value ? ' selected' : ''}`}
            >
              <input
                type="radio"
                name="pos_default_discount_method"
                value={option.value}
                checked={prefs.default_discount_method === option.value}
                disabled={saving}
                onChange={() => void update({ default_discount_method: option.value })}
              />
              <span>
                <b>{option.label}</b>
                <small>{option.hint}</small>
              </span>
            </label>
          ))}
        </div>
      </div>

      <div className="settings-card">
        <div className="settings-card-title">
          <div>
            <h3>Invoice auto-print</h3>
            <p className="muted">Automatically open the receipt print dialog after completing a sale.</p>
          </div>
          <span className="settings-symbol"><Icon name="print" size={20} /></span>
        </div>
        <label className="check settings-pref-check">
          <input
            type="checkbox"
            checked={prefs.invoice_auto_print}
            disabled={saving}
            onChange={(e) => void update({ invoice_auto_print: e.target.checked })}
          />
          <span>Auto-print receipt after sale complete</span>
        </label>
      </div>

      <div className="settings-card">
        <div className="settings-card-title">
          <div>
            <h3>Default payment method</h3>
            <p className="muted">Pre-selected payment method when POS opens for a new sale.</p>
          </div>
          <span className="settings-symbol"><Icon name="cash" size={20} /></span>
        </div>
        <div className="settings-radio-row" role="radiogroup" aria-label="Default payment method">
          {PAYMENT_OPTIONS.map((option) => (
            <label
              key={option.value}
              className={`settings-radio-option${prefs.default_payment_method === option.value ? ' selected' : ''}`}
            >
              <input
                type="radio"
                name="pos_default_payment_method"
                value={option.value}
                checked={prefs.default_payment_method === option.value}
                disabled={saving}
                onChange={() => void update({ default_payment_method: option.value })}
              />
              <span>
                <b>{option.label}</b>
              </span>
            </label>
          ))}
        </div>
      </div>
    </div>
  );
}
