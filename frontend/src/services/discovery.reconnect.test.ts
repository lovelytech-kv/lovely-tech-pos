import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ensureLocalBackendRunning,
  probeExistingLocalBackend,
} from './discovery';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

import { invoke } from '@tauri-apps/api/core';

const invokeMock = vi.mocked(invoke);

describe('Chunk 14 — frontend backend probe and reconnection', () => {
  const realFetch = globalThis.fetch;
  let originalLocation: Location;
  let originalEnv: Record<string, string | undefined>;

  beforeEach(() => {
    vi.clearAllMocks();
    originalLocation = window.location;
    originalEnv = { ...import.meta.env };
    delete (window as Window & { __LTPOS_ROLE__?: string }).__LTPOS_ROLE__;
    vi.stubEnv('VITE_API_BASE', '');
    Object.defineProperty(window, 'location', {
      value: { protocol: 'tauri:', hostname: 'localhost' },
      writable: true,
      configurable: true,
    });
    invokeMock.mockResolvedValue(12345);
  });

  afterEach(() => {
    Object.defineProperty(window, 'location', {
      value: originalLocation,
      writable: true,
      configurable: true,
    });
    globalThis.fetch = realFetch;
    delete (window as Window & { __LTPOS_ROLE__?: string }).__LTPOS_ROLE__;
    vi.unstubAllEnvs();
    Object.assign(import.meta.env, originalEnv);
  });

  it('connects without spawning when backend /health responds 200 in Tauri context', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await ensureLocalBackendRunning('SERVER', 500);

    expect(result).toBe('already-running');
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:8000/api/v1/health',
      expect.objectContaining({ method: 'GET', cache: 'no-store' }),
    );
    expect(invokeMock).not.toHaveBeenCalledWith('start_backend');
  });

  it('invokes start_backend when probe fails on SERVER in Tauri context', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('connection refused'));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await ensureLocalBackendRunning('SERVER', 500);

    expect(result).toBe('spawned');
    expect(invokeMock).toHaveBeenCalledWith('start_backend');
  });

  it('invokes start_backend when probe returns non-OK status on SERVER', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 404 });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    expect(await probeExistingLocalBackend(500)).toBe(false);
    expect(await ensureLocalBackendRunning('SERVER', 500)).toBe('spawned');
    expect(invokeMock).toHaveBeenCalledWith('start_backend');
  });

  it('skips probing and spawning on CLIENT role', async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await ensureLocalBackendRunning('CLIENT', 500);

    expect(result).toBe('skipped');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it('skips probe in browser mode', async () => {
    Object.defineProperty(window, 'location', {
      value: { protocol: 'http:', hostname: 'localhost' },
      writable: true,
      configurable: true,
    });
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    expect(await probeExistingLocalBackend(500)).toBe(false);
    expect(await ensureLocalBackendRunning('SERVER', 500)).toBe('skipped');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it('skips probe when explicit VITE_API_BASE override is set', async () => {
    vi.stubEnv('VITE_API_BASE', 'http://192.168.1.50:8000/api/v1');
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    expect(await probeExistingLocalBackend(500)).toBe(false);
    expect(await ensureLocalBackendRunning('SERVER', 500)).toBe('skipped');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(invokeMock).not.toHaveBeenCalled();
  });
});
