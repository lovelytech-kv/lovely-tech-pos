/**
 * Business-date helpers.
 *
 * M11 — `new Date().toISOString().slice(0, 10)` returns the UTC date, which is
 * one day behind for Sri Lanka (UTC+5:30) between 00:00 and 05:29 local.
 * Business date fields must use the shop's local calendar date.
 *
 * Phase 16 - the default clock is the POS server clock (nowServer()), not this
 * machine's clock. The function name and signature stay unchanged because the
 * M11 rollout imports it in seven places.
 */
import { nowServer } from '../lib/time';

export function todayLocal(now: Date = nowServer()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/**
 * Format an ISO datetime string into shop-local display form without raw ISO/microseconds:
 * "2026-12-19T17:40:05.885028+05:30" -> "19 Dec 2026, 5:40 PM".
 */
export function formatDateTimeLocal(value: string | Date | null | undefined): string {
  if (!value) return '—';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  const day = date.getDate();
  const month = SHORT_MONTHS[date.getMonth()];
  const year = date.getFullYear();
  const hours24 = date.getHours();
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const suffix = hours24 >= 12 ? 'PM' : 'AM';
  const hours12 = hours24 % 12 || 12;
  return `${day} ${month} ${year}, ${hours12}:${minutes} ${suffix}`;
}

/**
 * Format an ISO date (YYYY-MM-DD) or datetime into "19 Dec 2026".
 */
export function formatDateLocal(value: string | Date | null | undefined): string {
  if (!value) return '—';
  const date = value instanceof Date
    ? value
    : /^\d{4}-\d{2}-\d{2}$/.test(value.trim())
      ? new Date(`${value.trim()}T00:00:00`)
      : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return `${date.getDate()} ${SHORT_MONTHS[date.getMonth()]} ${date.getFullYear()}`;
}
