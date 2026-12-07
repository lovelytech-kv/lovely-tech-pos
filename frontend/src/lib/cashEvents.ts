/**
 * Fired after any action that can change the cash drawer (sale, refund,
 * reload, cash-in, exchange).  The header listens for this event and refreshes
 * the live Expected Cash badge immediately instead of waiting for the poll.
 */
export const CASH_CHANGED_EVENT = 'ltpos:cash-changed';

export function notifyCashChanged(): void {
  try {
    window.dispatchEvent(new Event(CASH_CHANGED_EVENT));
  } catch {
    // window is unavailable in non-browser tests; the polling fallback still works.
  }
}
