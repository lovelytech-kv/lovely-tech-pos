/**
 * Structured frontend logger.
 *
 * - Production builds only emit warn/error (debug/info are dropped).
 * - Tokens, passwords and customer PII are redacted before anything is printed.
 * - Every entry carries an ISO timestamp and an optional context object.
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type LogContext = Record<string, unknown>;

const IS_PRODUCTION = Boolean(import.meta.env.PROD);
const REDACTED = '[REDACTED]';

const SENSITIVE_KEY = /(authorization|password|passwd|secret|token|api[_-]?key|credential|session|customer|phone|contact|address|email|nic|whatsapp|note)/i;

function sanitize(value: unknown, key?: string, depth = 0): unknown {
  if (depth > 6) return '[TRUNCATED]';
  if (key && SENSITIVE_KEY.test(key)) return REDACTED;
  if (value instanceof Error) {
    return { name: value.name, message: value.message };
  }
  if (Array.isArray(value)) return value.map((item) => sanitize(item, undefined, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = sanitize(v, k, depth + 1);
    }
    return out;
  }
  if (typeof value === 'string') {
    return value.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, `Bearer ${REDACTED}`);
  }
  return value;
}

function emit(level: LogLevel, message: string, context?: LogContext): void {
  if (IS_PRODUCTION && (level === 'debug' || level === 'info')) return;
  const entry = {
    timestamp: new Date().toISOString(),
    level,
    message,
    ...(context ? { context: sanitize(context) } : {}),
  };
  const sink = level === 'error' ? console.error : level === 'warn' ? console.warn : console.info;
  sink(`[ltpos] ${JSON.stringify(entry)}`);
}

export const logger = {
  debug: (message: string, context?: LogContext) => emit('debug', message, context),
  info: (message: string, context?: LogContext) => emit('info', message, context),
  warn: (message: string, context?: LogContext) => emit('warn', message, context),
  error: (message: string, context?: LogContext) => emit('error', message, context),
};

/** Reused by the crash reporter so both sinks redact the same way. */
export function sanitizeLogContext(value: unknown): unknown {
  return sanitize(value);
}

export default logger;
