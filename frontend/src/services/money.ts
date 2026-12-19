const SCALE = 100n;
const QTY_SCALE = 1000n;

function scaled(value: string | number | null | undefined, scale: bigint): bigint {
  const raw = String(value ?? '').trim();
  if (!raw) return 0n;
  const sign = raw.startsWith('-') ? -1n : 1n;
  const unsigned = raw.replace(/^[+-]/, '');
  if (!/^\d+(\.\d+)?$/.test(unsigned)) throw new Error(`Invalid monetary value: ${value}`);
  const [whole, fraction = ''] = unsigned.split('.');
  const digits = fraction.padEnd(scale === SCALE ? 2 : 3, '0').slice(0, scale === SCALE ? 2 : 3);
  return sign * (BigInt(whole) * scale + BigInt(digits || '0'));
}

function formatScaled(value: bigint, scale: bigint, decimals: number): string {
  const sign = value < 0n ? '-' : '';
  const abs = value < 0n ? -value : value;
  const whole = abs / scale;
  const fraction = String(abs % scale).padStart(decimals, '0');
  return `${sign}${whole}.${fraction}`;
}

export function money(value: string | number | null | undefined): string {
  return formatScaled(scaled(value, SCALE), SCALE, 2);
}

export function moneyAdd(...values: Array<string | number | null | undefined>): string {
  return formatScaled(values.reduce((sum, value) => sum + scaled(value, SCALE), 0n), SCALE, 2);
}

export function moneySub(a: string | number | null | undefined, b: string | number | null | undefined): string {
  return formatScaled(scaled(a, SCALE) - scaled(b, SCALE), SCALE, 2);
}

/** Price has 2 decimals and quantity has up to 3 decimals; result is rounded to 2 decimals. */
export function moneyTimesQty(price: string | number, quantity: string | number): string {
  const p = scaled(price, SCALE);
  const q = scaled(quantity, QTY_SCALE);
  const product = p * q;
  const divisor = QTY_SCALE; // price is in cents (x100), quantity in thousandths (x1000) -> result in cents
  const rounded = product >= 0n ? (product + divisor / 2n) / divisor : (product - divisor / 2n) / divisor;
  return formatScaled(rounded, SCALE, 2);
}

export function moneyPositive(value: string | number | null | undefined): boolean {
  return scaled(value, SCALE) > 0n;
}

export function moneyEqual(a: string | number, b: string | number): boolean {
  return scaled(a, SCALE) === scaled(b, SCALE);
}

/**
 * Format a quantity from DB numeric(18,3), stripping trailing zeros:
 * 10.000 -> "10", 2.500 -> "2.5", 0.000 -> "0", 1.250 -> "1.25".
 */
export function formatQty(value: string | number | null | undefined): string {
  const raw = String(value ?? '').trim();
  if (!raw) return '0';
  try {
    const q = scaled(raw, QTY_SCALE);
    const formatted = formatScaled(q, QTY_SCALE, 3);
    return formatted.replace(/\.?0+$/, '') || '0';
  } catch {
    const num = Number(raw);
    if (!Number.isFinite(num)) return raw;
    return num.toFixed(3).replace(/\.?0+$/, '') || '0';
  }
}

/**
 * Format a monetary value with thousands separators and 2 decimal places:
 * 2400 -> "Rs. 2,400.00", "12345.5" -> "Rs. 12,345.50".
 */
export function formatCurrency(value: string | number | null | undefined, prefix = 'Rs. '): string {
  const fixed = money(value);
  const [whole, frac] = fixed.split('.');
  const sign = whole.startsWith('-') ? '-' : '';
  const digits = sign ? whole.slice(1) : whole;
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${prefix}${sign}${grouped}.${frac}`;
}
