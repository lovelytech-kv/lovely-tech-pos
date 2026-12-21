/**
 * Automatic crash/error reporting (Chunk 20).
 *
 * Design rules:
 *  - capture window errors, unhandled promise rejections, React boundary
 *    crashes and API 5xx responses (never 4xx);
 *  - at most one event per second and at most 50 per browser session, so a
 *    cascading failure cannot flood the shop server;
 *  - a failed report is silent (console.warn only) and is never re-reported;
 *  - messages/stacks/context are redacted before they leave the browser:
 *    bearer tokens, password/token key-value pairs, e-mails, and sensitive
 *    context keys (customer/phone/address/...) never reach the database.
 *
 * The endpoint is registered by `api/client.ts` (CLIENT machines must report
 * to the remote server, not their own laptop). Until then a relative
 * `/api/v1/system/errors` is used.
 */
import { logger, sanitizeLogContext } from './logger';

export type ErrorSeverity = 'ERROR' | 'FATAL' | 'WARN';

export type ErrorCapture = {
  severity?: ErrorSeverity;
  error?: unknown;
  message?: string;
  errorType?: string;
  stack?: string | null;
  context?: Record<string, unknown>;
};

const MAX_PER_SESSION = 50;
const MIN_INTERVAL_MS = 1000;
const MAX_MESSAGE = 5000;
const MAX_STACK = 20000;
const SESSION_COUNT_KEY = 'ltpos_error_report_count';
const REDACTED = '[REDACTED]';

const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const SECRET_KV_RE = /\b(password|passwd|pwd|secret|token|api[_-]?key|authorization|credential)\s*[:=]\s*("[^"]*"|'[^']*'|[^\s,;&]+)/gi;

let endpointProvider: () => Promise<string> = async () => '/api/v1/system/errors';
let lastSentAt = Number.NEGATIVE_INFINITY;
let installed = false;
let capWarned = false;

export function setErrorReportEndpointProvider(provider: () => Promise<string>): void {
  endpointProvider = provider;
}

export function redactErrorText(value: string): string {
  return value
    .replace(BEARER_RE, `Bearer ${REDACTED}`)
    .replace(SECRET_KV_RE, (_match, key: string) => `${key}=${REDACTED}`)
    .replace(EMAIL_RE, '[REDACTED_EMAIL]');
}

function sessionCount(): number {
  try {
    return Number(sessionStorage.getItem(SESSION_COUNT_KEY) || '0') || 0;
  } catch {
    return 0;
  }
}

function bumpSessionCount(): number {
  const next = sessionCount() + 1;
  try {
    sessionStorage.setItem(SESSION_COUNT_KEY, String(next));
  } catch {
    // storage unavailable: the in-memory `lastSentAt` debounce still applies
  }
  return next;
}

function currentUserId(): string | null {
  try {
    const raw = localStorage.getItem('ltpos_user');
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { user_id?: unknown };
    return typeof parsed?.user_id === 'string' ? parsed.user_id : null;
  } catch {
    return null;
  }
}

function buildContext(extra?: Record<string, unknown>): Record<string, unknown> {
  const env = import.meta.env as Record<string, unknown>;
  return {
    route: typeof window !== 'undefined' ? window.location.pathname : null,
    build_sha: (typeof env.VITE_BUILD_SHA === 'string' && env.VITE_BUILD_SHA.trim())
      ? env.VITE_BUILD_SHA.trim()
      : 'dev',
    browser_ua: typeof navigator !== 'undefined' ? navigator.userAgent : null,
    user_id: currentUserId(),
    ...(extra ? (sanitizeLogContext(extra) as Record<string, unknown>) : {}),
  };
}

function normalizeError(error: unknown): { message: string; name: string; stack: string | null } {
  if (error instanceof Error) {
    return {
      message: error.message || error.name,
      name: error.name || 'Error',
      stack: typeof error.stack === 'string' ? error.stack : null,
    };
  }
  if (typeof error === 'string') return { message: error, name: 'Error', stack: null };
  try {
    return { message: JSON.stringify(error), name: 'Error', stack: null };
  } catch {
    return { message: String(error), name: 'Error', stack: null };
  }
}

/**
 * Report one error. Returns true only when a report was actually sent.
 * Never throws and never awaits the network from a caller's critical path.
 */
export function reportError(capture: ErrorCapture): boolean {
  if (typeof window === 'undefined') return false;
  if (sessionCount() >= MAX_PER_SESSION) {
    if (!capWarned) {
      capWarned = true;
      logger.warn('error reporting cap reached for this session; further reports dropped');
    }
    return false;
  }
  const now = Date.now();
  if (now - lastSentAt < MIN_INTERVAL_MS) return false;
  lastSentAt = now;
  bumpSessionCount();

  const normalized = capture.error !== undefined ? normalizeError(capture.error) : null;
  const rawMessage = capture.message || normalized?.message || 'Unknown frontend error';
  const rawStack = capture.stack ?? normalized?.stack ?? null;
  const payload = {
    source: 'FRONTEND' as const,
    severity: capture.severity ?? 'ERROR',
    error_type: (capture.errorType || normalized?.name || 'Error').slice(0, 128),
    message: redactErrorText(rawMessage).slice(0, MAX_MESSAGE),
    stack_trace: rawStack ? redactErrorText(rawStack).slice(0, MAX_STACK) : null,
    context_json: buildContext(capture.context),
  };

  void (async () => {
    try {
      const endpoint = await endpointProvider();
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 4000);
      try {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        try {
          const token = sessionStorage.getItem('ltpos_token');
          if (token) headers.Authorization = `Bearer ${token}`;
        } catch {
          // no token available
        }
        await fetch(endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
          signal: controller.signal,
          keepalive: true,
        });
      } finally {
        window.clearTimeout(timer);
      }
    } catch {
      // Backend unreachable or rejected: deliberately silent. Never retry from
      // here, otherwise a cascading failure would become a request loop.
      logger.warn('error report could not be sent');
    }
  })();
  return true;
}

/** Called by the API client for HTTP 5xx only. 4xx is a user/input problem. */
export function reportApiError(path: string, status: number, detail?: string): void {
  if (status < 500) return;
  if (path.startsWith('/system/errors')) return;
  const suffix = detail ? ` — ${detail.slice(0, 500)}` : '';
  reportError({
    severity: 'ERROR',
    errorType: 'HttpError',
    message: `HTTP ${status} on ${path}${suffix}`,
    context: { route: typeof window !== 'undefined' ? window.location.pathname : null, api_path: path, status },
  });
}

function fromRejection(reason: unknown): void {
  reportError({
    severity: 'ERROR',
    error: reason,
    errorType: reason instanceof Error ? reason.name : 'UnhandledRejection',
    message: reason instanceof Error ? undefined : `Unhandled promise rejection: ${String(reason)}`,
  });
}

/**
 * Install global capture once. Uses addEventListener so it never overwrites a
 * handler installed by the desktop shell.
 */
export function installErrorReporting(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;

  window.addEventListener('error', (event: ErrorEvent) => {
    // Resource load failures (img/script) have no Error object; they are not
    // code crashes and carry no useful stack.
    if (!event.error && !event.message) return;
    reportError({
      severity: 'ERROR',
      error: event.error,
      errorType: event.error instanceof Error ? event.error.name : 'WindowError',
      message: event.error ? undefined : event.message,
    });
  });

  window.addEventListener('unhandledrejection', (event: PromiseRejectionEvent) => {
    fromRejection(event.reason);
  });
}

/** Test-only reset (also clears the per-session cap). */
export function __resetErrorReporterForTests(): void {
  lastSentAt = Number.NEGATIVE_INFINITY;
  capWarned = false;
  installed = false;
  try {
    sessionStorage.removeItem(SESSION_COUNT_KEY);
  } catch {
    // ignore
  }
}
