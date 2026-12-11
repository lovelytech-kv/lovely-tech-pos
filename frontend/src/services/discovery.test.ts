/** Focused tests for the LAN discovery resolver. */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  resolveServer,
  getApiBaseUrl,
  isTauriEnvironment,
  hasRequiredTxtFields,
  identityMatches,
  buildBaseUrl,
  probeLocalServer,
  getMachineRole,
  getInjectedMachineRole,
  isClientOrManualMode,
  verifyManualServer,
  MANUAL_VERIFY_ERROR,
  MANUAL_OVERRIDE_KEY,
} from './discovery';

// Mock Tauri invoke
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

import { invoke } from '@tauri-apps/api/core';

const mockDiscoveredServers = [
  {
    service_name: 'Lovely Tech POS Server._lovely-tech-pos._tcp.local.',
    hostname: 'server.local.',
    addresses: ['192.168.1.100', 'fe80::1'],
    port: 8000,
    txt_records: {
      product: 'Lovely Tech POS System',
      instance_id: 'abcdef01-2345-6789-abcd-ef0123456789',
      protocol_version: '1.0.0',
      api_version: '1',
      app_version: '0.4.0',
      branch_code: 'SHOP-A',
      port: '8000',
    },
  },
];

const mockDiscoveryInfo = {
  product: 'Lovely Tech POS System',
  protocol_version: '1.0.0',
  api_version: '1',
  app_version: '0.4.0',
  instance_id: 'abcdef01-2345-6789-abcd-ef0123456789',
  branch_code: 'SHOP-A',
};

describe('discovery resolver', () => {
  let originalLocation: Location;
  let originalFetch: typeof fetch;
  let originalEnv: Record<string, string | undefined>;

  // Capture the real fetch once before any tests run
  const realFetch = globalThis.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    originalLocation = window.location;
    originalFetch = realFetch;
    originalEnv = { ...import.meta.env };
    delete (window as Window & { __LTPOS_ROLE__?: string }).__LTPOS_ROLE__;

    // Reset window location
    Object.defineProperty(window, 'location', {
      value: { protocol: 'https:', hostname: 'localhost' },
      writable: true,
      configurable: true,
    });
    // Ensure fetch is restored to real implementation before each test
    globalThis.fetch = realFetch;
  });

  afterEach(() => {
    Object.defineProperty(window, 'location', { value: originalLocation, writable: true, configurable: true });
    globalThis.fetch = realFetch;
    delete (window as Window & { __LTPOS_ROLE__?: string }).__LTPOS_ROLE__;
    Object.keys(import.meta.env).forEach(key => delete import.meta.env[key]);
    Object.assign(import.meta.env, originalEnv);
  });

  describe('isTauriEnvironment', () => {
    it('returns true for tauri: protocol', () => {
      Object.defineProperty(window, 'location', { value: { protocol: 'tauri:', hostname: 'localhost' }, writable: true, configurable: true });
      expect(isTauriEnvironment()).toBe(true);
    });

    it('returns true for tauri.localhost hostname', () => {
      Object.defineProperty(window, 'location', { value: { protocol: 'http:', hostname: 'app.tauri.localhost' }, writable: true, configurable: true });
      expect(isTauriEnvironment()).toBe(true);
    });

    it('returns false for regular http', () => {
      Object.defineProperty(window, 'location', { value: { protocol: 'http:', hostname: 'localhost' }, writable: true, configurable: true });
      expect(isTauriEnvironment()).toBe(false);
    });
  });

  describe('hasRequiredTxtFields', () => {
    it('returns true when all required fields present', () => {
      const txt = {
        product: 'Lovely Tech POS System',
        instance_id: 'abc123',
        protocol_version: '1.0.0',
        api_version: '1',
        app_version: '0.4.0',
        branch_code: 'MAIN',
      };
      expect(hasRequiredTxtFields(txt)).toBe(true);
    });

    it('returns false when instance_id missing', () => {
      const txt = { product: 'test', protocol_version: '1', api_version: '1', app_version: '1', branch_code: 'A' };
      expect(hasRequiredTxtFields(txt)).toBe(false);
    });

    it('returns false when fields empty', () => {
      const txt = {
        product: 'Lovely Tech POS System',
        instance_id: '',
        protocol_version: '1.0.0',
        api_version: '1',
        app_version: '0.4.0',
        branch_code: 'MAIN',
      };
      expect(hasRequiredTxtFields(txt)).toBe(false);
    });
  });

  describe('identityMatches', () => {
    it('returns true when all fields match', () => {
      const txt = { ...mockDiscoveredServers[0].txt_records };
      expect(identityMatches(txt, mockDiscoveryInfo)).toBe(true);
    });

    it('returns false when instance_id mismatches', () => {
      const txt = { ...mockDiscoveredServers[0].txt_records, instance_id: 'different-id' };
      expect(identityMatches(txt, mockDiscoveryInfo)).toBe(false);
    });

    it('returns false when product mismatches', () => {
      const txt = { ...mockDiscoveredServers[0].txt_records, product: 'Different Product' };
      expect(identityMatches(txt, mockDiscoveryInfo)).toBe(false);
    });

    it('returns false when branch_code mismatches', () => {
      const txt = { ...mockDiscoveredServers[0].txt_records, branch_code: 'SHOP-B' };
      expect(identityMatches(txt, mockDiscoveryInfo)).toBe(false);
    });
  });

  describe('buildBaseUrl', () => {
    it('constructs correct base URL from address and port', () => {
      expect(buildBaseUrl('192.168.1.100', 8000)).toBe('http://192.168.1.100:8000/api/v1');
      expect(buildBaseUrl('10.0.0.5', 9443)).toBe('http://10.0.0.5:9443/api/v1');
    });

    it('brackets IPv6 literals so the URL is valid', () => {
      expect(buildBaseUrl('fe80::1', 8000)).toBe('http://[fe80::1]:8000/api/v1');
      expect(() => new URL(buildBaseUrl('fe80::1', 8000))).not.toThrow();
    });
  });

  const LOCAL_API = 'http://127.0.0.1:8000/api/v1';

  /** Keep loopback closed so mDNS tests exercise the pre-Chunk-32 path. */
  function installRemoteFetch(
    handler: (url: string, init?: RequestInit) => Promise<any>,
  ) {
    const mock = vi.fn().mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith(LOCAL_API)) {
        return Promise.reject(new TypeError('connect ECONNREFUSED 127.0.0.1:8000'));
      }
      return handler(url, init);
    });
    globalThis.fetch = mock as unknown as typeof fetch;
    return mock;
  }

  describe('resolveServer', () => {
    it('throws NO_TAURI in non-Tauri environment', async () => {
      Object.defineProperty(window, 'location', { value: { protocol: 'http:', hostname: 'localhost' }, writable: true, configurable: true });
      const promise = resolveServer();
      await expect(promise).rejects.toMatchObject({ code: 'NO_TAURI', candidatesTried: 0 });
    });

    it('returns verified server when discovery succeeds and identity matches', async () => {
      Object.defineProperty(window, 'location', { value: { protocol: 'tauri:', hostname: 'localhost' }, writable: true, configurable: true });

      vi.mocked(invoke).mockResolvedValue(mockDiscoveredServers);

      installRemoteFetch(() => Promise.resolve({
        ok: true,
        json: () => Promise.resolve(mockDiscoveryInfo),
      }));

      const result = await resolveServer();

      expect(result).toEqual({
        baseUrl: 'http://192.168.1.100:8000/api/v1',
        identity: mockDiscoveryInfo,
      });
      expect(invoke).toHaveBeenCalledWith('discover_lovely_pos_servers');
    });

    it('throws NO_SERVERS when no services discovered', async () => {
      Object.defineProperty(window, 'location', { value: { protocol: 'tauri:', hostname: 'localhost' }, writable: true, configurable: true });
      vi.mocked(invoke).mockResolvedValue([]);
      installRemoteFetch(() => Promise.reject(new TypeError('unreachable')));

      const promise = resolveServer();
      await expect(promise).rejects.toMatchObject({ code: 'NO_SERVERS', candidatesTried: 0 });
    });

    it('throws INVALID_RESPONSE when discovered services lack required TXT fields', async () => {
      Object.defineProperty(window, 'location', { value: { protocol: 'tauri:', hostname: 'localhost' }, writable: true, configurable: true });
      vi.mocked(invoke).mockResolvedValue([
        { ...mockDiscoveredServers[0], txt_records: { product: 'test' } },
      ]);
      installRemoteFetch(() => Promise.reject(new TypeError('unreachable')));

      const promise = resolveServer();
      await expect(promise).rejects.toMatchObject({ code: 'INVALID_RESPONSE', candidatesTried: 1 });
    });

    it('throws IDENTITY_MISMATCH when TXT does not match /discovery/info', async () => {
      Object.defineProperty(window, 'location', { value: { protocol: 'tauri:', hostname: 'localhost' }, writable: true, configurable: true });
      vi.mocked(invoke).mockResolvedValue(mockDiscoveredServers);

      const mismatchedInfo = { ...mockDiscoveryInfo, instance_id: 'different-instance-id' };
      installRemoteFetch(() => Promise.resolve({
        ok: true,
        json: () => Promise.resolve(mismatchedInfo),
      }));

      const promise = resolveServer();
      await expect(promise).rejects.toMatchObject({ code: 'IDENTITY_MISMATCH', candidatesTried: 1 });
    });

    it('skips unreachable candidates and tries next address', async () => {
      Object.defineProperty(window, 'location', { value: { protocol: 'tauri:', hostname: 'localhost' }, writable: true, configurable: true });

      const serverWithTwoAddresses = {
        ...mockDiscoveredServers[0],
        addresses: ['192.168.1.100', '192.168.1.101'],
      };
      vi.mocked(invoke).mockResolvedValue([serverWithTwoAddresses]);

      let callCount = 0;
      installRemoteFetch(() => {
        callCount++;
        if (callCount === 1) {
          return Promise.reject(new Error('Network error'));
        }
        return Promise.resolve({ ok: true, json: () => Promise.resolve(mockDiscoveryInfo) });
      });

      const result = await resolveServer();
      expect(result.baseUrl).toBe('http://192.168.1.101:8000/api/v1');
      expect(callCount).toBe(2);
    });

    it('throws ALL_UNREACHABLE when all candidates fail HTTP', async () => {
      Object.defineProperty(window, 'location', { value: { protocol: 'tauri:', hostname: 'localhost' }, writable: true, configurable: true });
      vi.mocked(invoke).mockResolvedValue(mockDiscoveredServers);

      installRemoteFetch(() => Promise.reject(new Error('Connection refused')));

      const promise = resolveServer();
      await expect(promise).rejects.toMatchObject({ code: 'ALL_UNREACHABLE', candidatesTried: 1 });
    });

    it('prefers first verified server when multiple genuine servers exist', async () => {
      Object.defineProperty(window, 'location', { value: { protocol: 'tauri:', hostname: 'localhost' }, writable: true, configurable: true });

      const server1 = { ...mockDiscoveredServers[0], addresses: ['192.168.1.100'], txt_records: { ...mockDiscoveredServers[0].txt_records, instance_id: 'server-1' } };
      const server2 = { ...mockDiscoveredServers[0], addresses: ['192.168.1.101'], txt_records: { ...mockDiscoveredServers[0].txt_records, instance_id: 'server-2' } };
      const info1 = { ...mockDiscoveryInfo, instance_id: 'server-1' };
      const info2 = { ...mockDiscoveryInfo, instance_id: 'server-2' };

      vi.mocked(invoke).mockResolvedValue([server1, server2]);

      installRemoteFetch((url) => Promise.resolve({
        ok: true,
        json: () => Promise.resolve(url.includes('192.168.1.100') ? info1 : info2),
      }));

      const result = await resolveServer();
      expect(result.baseUrl).toBe('http://192.168.1.100:8000/api/v1');
      expect(result.identity.instance_id).toBe('server-1');
    });

    it('connects to loopback SERVER immediately without mDNS (Chunk 32)', async () => {
      Object.defineProperty(window, 'location', { value: { protocol: 'tauri:', hostname: 'localhost' }, writable: true, configurable: true });
      // Chunk 33 — the shell injects the role, so no IPC is needed here.
      (window as Window & { __LTPOS_ROLE__?: string }).__LTPOS_ROLE__ = 'SERVER';

      const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url === `${LOCAL_API}/machine/identity`) {
          return Promise.resolve({ ok: true, json: () => Promise.resolve({ machine_role: 'SERVER' }) });
        }
        if (url === `${LOCAL_API}/discovery/info`) {
          return Promise.resolve({ ok: true, json: () => Promise.resolve(mockDiscoveryInfo) });
        }
        return Promise.reject(new Error(`unexpected URL ${url}`));
      });
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      const viaProbe = await probeLocalServer();
      expect(viaProbe?.baseUrl).toBe(LOCAL_API);

      const result = await resolveServer();
      expect(result.baseUrl).toBe(LOCAL_API);
      expect(invoke).not.toHaveBeenCalled();
    });

    it('retries loopback for a SERVER that is still starting and never uses mDNS (Chunk 34)', async () => {
      Object.defineProperty(window, 'location', { value: { protocol: 'tauri:', hostname: 'localhost' }, writable: true, configurable: true });
      (window as Window & { __LTPOS_ROLE__?: string }).__LTPOS_ROLE__ = 'SERVER';

      let identityAttempts = 0;
      const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url === `${LOCAL_API}/machine/identity`) {
          identityAttempts++;
          if (identityAttempts === 1) {
            return Promise.reject(new TypeError('connect ECONNREFUSED 127.0.0.1:8000'));
          }
          return Promise.resolve({ ok: true, json: () => Promise.resolve({ machine_role: 'SERVER' }) });
        }
        if (url === `${LOCAL_API}/discovery/info`) {
          return Promise.resolve({ ok: true, json: () => Promise.resolve(mockDiscoveryInfo) });
        }
        return Promise.reject(new Error(`unexpected URL ${url}`));
      });
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      const result = await resolveServer();

      expect(result.baseUrl).toBe(LOCAL_API);
      expect(identityAttempts).toBeGreaterThanOrEqual(2);
      expect(invoke).not.toHaveBeenCalledWith('discover_lovely_pos_servers');
    });

    it('falls back to mDNS when loopback reports CLIENT (Chunk 32)', async () => {
      Object.defineProperty(window, 'location', { value: { protocol: 'tauri:', hostname: 'localhost' }, writable: true, configurable: true });
      vi.mocked(invoke).mockResolvedValue(mockDiscoveredServers);

      globalThis.fetch = vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url === `${LOCAL_API}/machine/identity`) {
          return Promise.resolve({ ok: true, json: () => Promise.resolve({ machine_role: 'CLIENT' }) });
        }
        return Promise.resolve({ ok: true, json: () => Promise.resolve(mockDiscoveryInfo) });
      }) as unknown as typeof fetch;

      const result = await resolveServer();
      expect(result.baseUrl).toBe('http://192.168.1.100:8000/api/v1');
      expect(invoke).toHaveBeenCalledWith('discover_lovely_pos_servers');
    });

    it('skips the loopback probe entirely when the shell injects CLIENT (Chunk 33)', async () => {
      Object.defineProperty(window, 'location', { value: { protocol: 'tauri:', hostname: 'localhost' }, writable: true, configurable: true });
      (window as Window & { __LTPOS_ROLE__?: string }).__LTPOS_ROLE__ = 'CLIENT';
      vi.mocked(invoke).mockResolvedValue(mockDiscoveredServers);

      const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL) => {
        const url = String(input);
        if (url.startsWith(LOCAL_API)) {
          return Promise.reject(new Error('loopback must not be probed on CLIENT'));
        }
        return Promise.resolve({ ok: true, json: () => Promise.resolve(mockDiscoveryInfo) });
      });
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      const result = await resolveServer();
      expect(result.baseUrl).toBe('http://192.168.1.100:8000/api/v1');
      expect(fetchMock.mock.calls.some(call => String(call[0]).startsWith(LOCAL_API))).toBe(false);
      expect(invoke).toHaveBeenCalledWith('discover_lovely_pos_servers');
    });

    it('probeLocalServer returns null without fetching when the injected role is CLIENT (Chunk 33)', async () => {
      (window as Window & { __LTPOS_ROLE__?: string }).__LTPOS_ROLE__ = 'CLIENT';
      const fetchMock = vi.fn();
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      expect(await probeLocalServer()).toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('machine role (Chunk 33)', () => {
    it('prefers the injected window flag and avoids IPC', async () => {
      (window as Window & { __LTPOS_ROLE__?: string }).__LTPOS_ROLE__ = 'CLIENT';
      expect(getInjectedMachineRole()).toBe('CLIENT');
      await expect(getMachineRole()).resolves.toBe('CLIENT');
      expect(invoke).not.toHaveBeenCalled();
    });

    it('falls back to the Rust command when the injected flag is missing', async () => {
      Object.defineProperty(window, 'location', { value: { protocol: 'tauri:', hostname: 'localhost' }, writable: true, configurable: true });
      vi.mocked(invoke).mockResolvedValue('SERVER');
      await expect(getMachineRole()).resolves.toBe('SERVER');
      expect(invoke).toHaveBeenCalledWith('get_machine_role');
    });

    it('returns UNKNOWN outside Tauri when the flag is missing', async () => {
      Object.defineProperty(window, 'location', { value: { protocol: 'http:', hostname: 'localhost' }, writable: true, configurable: true });
      await expect(getMachineRole()).resolves.toBe('UNKNOWN');
      expect(invoke).not.toHaveBeenCalled();
    });
  });

  describe('getApiBaseUrl', () => {
    it('returns VITE_API_BASE when set and absolute', async () => {
      vi.stubEnv('VITE_API_BASE', 'http://configured-server:8000/api/v1');
      Object.defineProperty(window, 'location', { value: { protocol: 'http:', hostname: 'localhost' }, writable: true, configurable: true });
      const base = await getApiBaseUrl();
      expect(base).toBe('http://configured-server:8000/api/v1');
    });

    it('returns relative path for non-Tauri dev', async () => {
      vi.stubEnv('VITE_API_BASE', '/api/v1');
      Object.defineProperty(window, 'location', { value: { protocol: 'http:', hostname: 'localhost' }, writable: true, configurable: true });
      const base = await getApiBaseUrl();
      expect(base).toBe('/api/v1');
    });

    it('throws when Tauri discovery fails and no manual base', async () => {
      vi.stubEnv('VITE_API_BASE', '/api/v1');
      Object.defineProperty(window, 'location', { value: { protocol: 'tauri:', hostname: 'localhost' }, writable: true, configurable: true });
      vi.mocked(invoke).mockResolvedValue([]);
      installRemoteFetch(() => Promise.reject(new TypeError('unreachable')));

      const promise = getApiBaseUrl();
      await expect(promise).rejects.toThrow('Automatic server discovery failed');
    });

    it('preserves the discovery error code so the boot screen can offer manual fallback (Chunk 41)', async () => {
      vi.stubEnv('VITE_API_BASE', '/api/v1');
      Object.defineProperty(window, 'location', { value: { protocol: 'tauri:', hostname: 'localhost' }, writable: true, configurable: true });
      vi.mocked(invoke).mockResolvedValue([]);
      installRemoteFetch(() => Promise.reject(new TypeError('unreachable')));

      await expect(getApiBaseUrl()).rejects.toMatchObject({ code: 'NO_SERVERS', candidatesTried: 0 });
    });
  });
});

describe('client/manual boot detection (Chunk 44)', () => {
  afterEach(() => {
    localStorage.clear();
    delete (window as Window & { __LTPOS_ROLE__?: string }).__LTPOS_ROLE__;
  });

  it('treats a persisted manual override as client/manual mode', () => {
    localStorage.setItem(MANUAL_OVERRIDE_KEY, 'http://192.168.1.50:8000/api/v1');
    expect(isClientOrManualMode()).toBe(true);
  });

  it('treats an injected CLIENT role as client/manual mode', () => {
    (window as Window & { __LTPOS_ROLE__?: string }).__LTPOS_ROLE__ = 'CLIENT';
    expect(isClientOrManualMode()).toBe(true);
  });

  it('treats a resolved CLIENT role as client/manual mode', () => {
    expect(isClientOrManualMode('CLIENT')).toBe(true);
  });

  it('does not treat a SERVER machine as client/manual mode', () => {
    (window as Window & { __LTPOS_ROLE__?: string }).__LTPOS_ROLE__ = 'SERVER';
    localStorage.setItem('ltpos_machine_config', JSON.stringify({
      machine_role: 'SERVER',
      client_id: null,
      server_reference: null,
      config_version: 1,
      setup_state: 'READY',
    }));
    expect(isClientOrManualMode()).toBe(false);
  });
});

describe('manual server verification timeout (Chunk 44)', () => {
  const realFetch = globalThis.fetch;

  afterEach(() => {
    vi.useRealTimers();
    globalThis.fetch = realFetch;
    localStorage.clear();
  });

  it('returns the actionable error when the identity check stalls for 5 seconds', async () => {
    vi.useFakeTimers();
    globalThis.fetch = vi.fn(() => new Promise<Response>(() => {})) as unknown as typeof fetch;

    const promise = verifyManualServer('192.168.1.50:8000');
    const assertion = expect(promise).rejects.toThrow(MANUAL_VERIFY_ERROR);
    await vi.advanceTimersByTimeAsync(5000);

    await assertion;
  });
});