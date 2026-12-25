/**
 * Shared Sri Lanka phone normalization and display formatting helpers.
 *
 * - Storage: raw contact_no + contact_no_normalized (+9477...) in DB.
 * - Matching / search / duplicate detection: normalized (+9477...).
 * - Display everywhere in UI and print: local readable "077 029 0008" (3-3-4 groups).
 * - Unrecognized / foreign / short numbers: shown raw as entered.
 */

const STRIP_RE = /[\s\-().]+/g;

export function normalizePhone(raw?: string | null): string {
  if (raw == null) return '';
  const s = String(raw).trim().replace(STRIP_RE, '');
  if (!s) return '';
  if (s.startsWith('+94')) {
    const digits = s.slice(3);
    if (digits.startsWith('0') && /^\d+$/.test(digits.slice(1))) {
      return `+94${digits.slice(1)}`;
    }
    return s;
  }
  if (s.startsWith('0094') && /^\d+$/.test(s.slice(4))) {
    let digits = s.slice(4);
    if (digits.startsWith('0') && digits.length === 10) digits = digits.slice(1);
    return `+94${digits}`;
  }
  if (s.startsWith('94') && s.length >= 11 && /^\d+$/.test(s.slice(2))) {
    return `+${s}`;
  }
  if (s.startsWith('0') && s.length >= 9 && /^\d+$/.test(s.slice(1))) {
    return `+94${s.slice(1)}`;
  }
  if (s.length === 9 && /^\d+$/.test(s)) {
    return `+94${s}`;
  }
  return s;
}

export function formatPhoneDisplay(raw?: string | null, normalized?: string | null): string {
  const rawClean = raw != null ? String(raw).trim() : '';
  const source = rawClean || (normalized != null ? String(normalized).trim() : '');
  if (!source) return '';
  const norm = normalizePhone(normalized || source);
  if (norm.startsWith('+94')) {
    const tail = norm.slice(3);
    if (tail.length === 9 && /^\d{9}$/.test(tail)) {
      const local = `0${tail}`;
      return `${local.slice(0, 3)} ${local.slice(3, 6)} ${local.slice(6)}`;
    }
  }
  return rawClean || source;
}
