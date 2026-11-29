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
