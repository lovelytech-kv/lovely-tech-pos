import { api } from '../../api/client';

export type DiscountMethod = 'RS' | 'PERCENT' | 'BOTH';
export type PaymentMethodPref = 'CASH' | 'CARD' | 'ONLINE';

export interface PosPreferences {
  default_discount_method: DiscountMethod;
  invoice_auto_print: boolean;
  default_payment_method: PaymentMethodPref;
}

export const DEFAULT_POS_PREFERENCES: PosPreferences = {
  default_discount_method: 'RS',
  invoice_auto_print: true,
  default_payment_method: 'CASH',
};

const CACHE_KEY = 'ltpos_pos_prefs';
export const POS_PREFS_UPDATED_EVENT = 'ltpos:pos-prefs-updated';

function normalize(raw: unknown): PosPreferences {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const discount = src.default_discount_method;
  const payment = src.default_payment_method;
  const autoPrint = src.invoice_auto_print;
  return {
    default_discount_method:
      discount === 'RS' || discount === 'PERCENT' || discount === 'BOTH'
        ? discount
        : DEFAULT_POS_PREFERENCES.default_discount_method,
    invoice_auto_print:
      typeof autoPrint === 'boolean'
        ? autoPrint
        : DEFAULT_POS_PREFERENCES.invoice_auto_print,
    default_payment_method:
      payment === 'CASH' || payment === 'CARD' || payment === 'ONLINE'
        ? payment
        : DEFAULT_POS_PREFERENCES.default_payment_method,
  };
}

export function readCachedPosPreferences(): PosPreferences {
  if (typeof window === 'undefined') return { ...DEFAULT_POS_PREFERENCES };
  try {
    const raw = window.localStorage.getItem(CACHE_KEY);
    if (!raw) return { ...DEFAULT_POS_PREFERENCES };
    return normalize(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_POS_PREFERENCES };
  }
}

function writeCachedPosPreferences(prefs: PosPreferences, notify = false): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(CACHE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
  if (notify) {
    try {
      window.dispatchEvent(new CustomEvent<PosPreferences>(POS_PREFS_UPDATED_EVENT, { detail: prefs }));
    } catch {
      // ignore event dispatch errors in restricted envs
    }
  }
}

export function subscribePosPreferences(listener: (prefs: PosPreferences) => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const onCustom = (event: Event) => {
    const custom = event as CustomEvent<PosPreferences>;
    listener(custom.detail ? normalize(custom.detail) : readCachedPosPreferences());
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key === CACHE_KEY) {
      listener(readCachedPosPreferences());
    }
  };
  window.addEventListener(POS_PREFS_UPDATED_EVENT, onCustom);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(POS_PREFS_UPDATED_EVENT, onCustom);
    window.removeEventListener('storage', onStorage);
  };
}

export async function fetchPosPreferences(): Promise<PosPreferences> {
  const data = await api<Partial<PosPreferences>>('/preferences/pos');
  const next = normalize(data);
  writeCachedPosPreferences(next, false);
  return next;
}

export async function savePosPreferences(
  patch: Partial<PosPreferences>,
): Promise<PosPreferences> {
  const data = await api<Partial<PosPreferences>>('/preferences/pos', {
    method: 'PUT',
    body: JSON.stringify(patch),
  });
  const next = normalize(data);
  writeCachedPosPreferences(next, true);
  return next;
}
