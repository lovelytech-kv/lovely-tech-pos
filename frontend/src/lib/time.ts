/**
 * Server-authoritative business time.
 *
 * The POS server is the source of truth for business dates.  At startup we
 * fetch /system/time and keep the offset between the server clock and this
 * machine.  If the fetch fails we fall back to the local clock (and retry every
 * five minutes); the app must never be blocked by a clock check.
 */
import { api } from '../api/client';
import { logger } from './logger';

export type TimeStatus = {
  /** Server epoch minus local epoch, in milliseconds. */
  offsetMs: number;
  /** True after at least one successful sync. */
  synced: boolean;
  lastSyncAt: number | null;
  error: string | null;
};

type SystemTimeResponse = {
  server_time_utc: string;
  server_time_local: string;
  utc_offset_seconds: number;
  ntp?: { last_sync_utc: string | null; offset_ms: number | null; status: string | null };
};

const RETRY_INTERVAL_MS = 5 * 60 * 1000;
const DEFAULT_DRIFT_WARN_SECONDS = 300;

export const CLOCK_DRIFT_WARN_MS =
  Math.max(0, Number(import.meta.env.VITE_CLOCK_DRIFT_WARN_SECONDS ?? DEFAULT_DRIFT_WARN_SECONDS)) * 1000;

let _offsetMs = 0;
let _status: TimeStatus = { offsetMs: 0, synced: false, lastSyncAt: null, error: null };
let _started = false;
let _timer: number | null = null;
let _failureLogged = false;
const _listeners = new Set<(status: TimeStatus) => void>();

function emit(): void {
  for (const listener of _listeners) {
    try {
      listener(_status);
    } catch {
      // A broken subscriber must not break time updates.
    }
  }
}

export function getTimeStatus(): TimeStatus {
  return { ..._status };
}

export function subscribeTimeStatus(listener: (status: TimeStatus) => void): () => void {
  _listeners.add(listener);
  listener(_status);
  return () => {
    _listeners.delete(listener);
  };
}

export function getServerOffsetMs(): number {
  return _offsetMs;
}

/** Current server time, adjusted by the last measured offset. */
export function nowServer(): Date {
  return new Date(Date.now() + _offsetMs);
}

export async function syncServerTime(): Promise<boolean> {
  try {
    const data = await api<SystemTimeResponse>('/system/time', {
      timeoutMs: 5000,
      skipAuthLogout: true,
    });
    const serverNow = Date.parse(data.server_time_utc);
    if (!Number.isFinite(serverNow)) {
      throw new Error('Server time reply was not a valid ISO timestamp');
    }
    _offsetMs = serverNow - Date.now();
    _status = { offsetMs: _offsetMs, synced: true, lastSyncAt: Date.now(), error: null };
    _failureLogged = false;
    emit();
    if (Math.abs(_offsetMs) > CLOCK_DRIFT_WARN_MS) {
      logger.warn('server clock drift detected', { offsetMs: Math.round(_offsetMs) });
    }
    return true;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // Keep a previously measured offset: a transient network blip should not
    // silently move business dates back to a known-wrong local clock.
    _status = { ..._status, error: message };
    if (!_failureLogged) {
      _failureLogged = true;
      logger.warn('server time unavailable; using local clock until retry', { error: message });
    }
    emit();
    return false;
  }
}

/** Call once at app startup. Safe to call more than once. */
export function startTimeSync(): void {
  if (_started) return;
  _started = true;
  void syncServerTime();
  _timer = window.setInterval(() => {
    void syncServerTime();
  }, RETRY_INTERVAL_MS);
}

export function stopTimeSync(): void {
  if (_timer !== null) {
    window.clearInterval(_timer);
    _timer = null;
  }
  _started = false;
}
