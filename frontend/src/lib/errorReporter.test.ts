import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  __resetErrorReporterForTests,
  installErrorReporting,
  redactErrorText,
  reportApiError,
  reportError,
  setErrorReportEndpointProvider,
} from './errorReporter';

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 10));
}

describe('errorReporter', () => {
  beforeEach(() => {
    __resetErrorReporterForTests();
    sessionStorage.clear();
    localStorage.clear();
    setErrorReportEndpointProvider(async () => 'http://test/api/v1/system/errors');
    vi.restoreAllMocks();
  });

  it('redacts bearer tokens, password key-values and e-mails', () => {
    const text = redactErrorText(
      'login password=SuperSecret token: abc123 for asha@example.com Bearer eyJhbGciOi.secret.sig',
    );
    expect(text).not.toContain('SuperSecret');
    expect(text).not.toContain('abc123');
    expect(text).not.toContain('asha@example.com');
    expect(text).not.toContain('eyJhbGciOi.secret.sig');
    expect(text).toContain('password=[REDACTED]');
    expect(text).toContain('token=[REDACTED]');
    expect(text).toContain('[REDACTED_EMAIL]');
  });

  it('posts once and debounces a cascade within one second', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true } as Response);
    vi.stubGlobal('fetch', fetchMock);

    expect(reportError({ message: 'first', errorType: 'TypeError' })).toBe(true);
    expect(reportError({ message: 'second', errorType: 'TypeError' })).toBe(false);
    await flush();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0];
    const body = JSON.parse(String(init.body));
    expect(body.source).toBe('FRONTEND');
    expect(body.error_type).toBe('TypeError');
    expect(body.context_json.route).toBe(window.location.pathname);
  });

  it('redacts secrets before sending and never sends the token in the body', async () => {
    sessionStorage.setItem('ltpos_token', 'tok-abc-123');
    localStorage.setItem('ltpos_user', JSON.stringify({ user_id: 'user-1', role: 'ADMIN' }));
    const fetchMock = vi.fn().mockResolvedValue({ ok: true } as Response);
    vi.stubGlobal('fetch', fetchMock);

    reportError({
      message: 'boom password=hunter2',
      errorType: 'Error',
      context: { password: 'hunter2', customer: { name: 'Asha', phone: '0300' } },
    });
    await flush();

    const [, init] = fetchMock.mock.calls[0];
    expect(init.headers.Authorization).toBe('Bearer tok-abc-123');
    expect(String(init.body)).not.toContain('hunter2');
    const body = JSON.parse(String(init.body));
    expect(body.message).toContain('password=[REDACTED]');
    expect(body.context_json.password).toBe('[REDACTED]');
    expect(body.context_json.customer).toBe('[REDACTED]');
    expect(body.context_json.user_id).toBe('user-1');
  });

  it('caps a session at 50 reports', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1);
    const fetchMock = vi.fn().mockResolvedValue({ ok: true } as Response);
    vi.stubGlobal('fetch', fetchMock);

    let sent = 0;
    for (let i = 0; i < 60; i += 1) {
      vi.spyOn(Date, 'now').mockReturnValue(i * 1500 + 1);
      if (reportError({ message: `error-${i}` })) sent += 1;
    }
    await flush();
    expect(sent).toBe(50);
    expect(fetchMock).toHaveBeenCalledTimes(50);
  });

  it('silently swallows a failed POST and does not loop', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('offline'));
    vi.stubGlobal('fetch', fetchMock);

    expect(() => reportError({ message: 'offline error' })).not.toThrow();
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('reports only 5xx API responses', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true } as Response);
    vi.stubGlobal('fetch', fetchMock);

    reportApiError('/sales', 404);
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();

    reportApiError('/sales', 500);
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetchMock.mock.calls[0][1].body));
    expect(body.error_type).toBe('HttpError');
    expect(body.message).toContain('HTTP 500 on /sales');
  });

  it('captures window errors and unhandled rejections when installed', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1);
    const fetchMock = vi.fn().mockResolvedValue({ ok: true } as Response);
    vi.stubGlobal('fetch', fetchMock);
    installErrorReporting();

    const event = new Event('error') as ErrorEvent;
    Object.defineProperty(event, 'error', { value: new TypeError('window boom') });
    Object.defineProperty(event, 'message', { value: 'window boom' });
    window.dispatchEvent(event);
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    vi.spyOn(Date, 'now').mockReturnValue(5000);
    window.dispatchEvent(new Event('unhandledrejection') as PromiseRejectionEvent);
    await flush();
    // A plain Event has no `reason`; the reporter still emits a safe message.
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
