/** Chunk 4.5 — layered discovery cascade, shop pinning and cache tests. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  resolveServer,
  verifyManualServer,
  getPinnedShopUuid,
  getLastKnownServerUrl,
  LAST_SERVER_URL_KEY,
  PINNED_SHOP_UUID_KEY,
  clearPinnedShopUuid,
} from './discovery';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

import { invoke } from '@tauri-apps/api/core';

const baseInfo = {
  product: 'Lovely Tech POS System',
  protocol_version: '1.0.0',
  api_version: '1',
  app_version: '1.0.0',
  instance_id: 'inst-1',
  branch_code: 'MAIN',
  shop_name: 'Shop',
};

const shopAInfo = { ...baseInfo, shop_uuid: 'shop-aaa' };
const shopBInfo = { ...baseInfo, shop_uuid: 'shop-bbb' };

const legacyMdnsServer = {
  service_name: 'Lovely Tech POS Server._lovely-tech-pos._tcp.local.',
  hostname: 'server.local.',
  addresses: ['192.168.1.60'],
  port: 8000,
  txt_records: {
    product: 'Lovely Tech POS System',
    instance_id: 'inst-1',
    protocol_version: '1.0.0',
    api_version: '1',
    app_version: '1.0.0',
    branch_code: 'MAIN',
    shop_uuid: 'shop-aaa',
    port: '8000',
  },
};

function tauriLocation() {
  Object.defineProperty(window, 'location', {
    value: { protocol: 'tauri:', hostname: 'localhost' },
    writable: true,
    configurable: true,
  });
}

function installFetch(responder: (url: string) => Promise<any> | any) {
  const mock = vi.fn(async (input: RequestInfo | URL) => responder(String(input)));
  globalThis.fetch = mock as unknown as typeof fetch;
  return mock;
}

function infoResponse(info: Record<string, unknown>) {
  return { ok: true, status: 200, json: async () => info };
}

describe('layered discovery cascade (Chunk 4.5)', () => {
  const realFetch = globalThis.fetch;
  const originalLocation = window.location;

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    tauriLocation();
    (window as Window & { __LTPOS_ROLE__?: string }).__LTPOS_ROLE__ = 'CLIENT';
  });

  afterEach(() => {
    localStorage.clear();
    globalThis.fetch = realFetch;
    Object.defineProperty(window, 'location', { value: originalLocation, writable: true, configurable: true });
    delete (window as Window & { __LTPOS_ROLE__?: string }).__LTPOS_ROLE__;
  });

  it('tries the cached last-known server first when shop is pinned', async () => {
    localStorage.setItem(PINNED_SHOP_UUID_KEY, 'shop-aaa');
    localStorage.setItem(LAST_SERVER_URL_KEY, 'http://192.168.1.9:8000/api/v1');
    installFetch(url => {
      if (url === 'http://192.168.1.9:8000/discovery/info') return infoResponse(shopAInfo);
      throw new Error(`unexpected ${url}`);
    });

    const resolved = await resolveServer();
    expect(resolved.baseUrl).toBe('http://192.168.1.9:8000/api/v1');
    expect(resolved.identity.shop_uuid).toBe('shop-aaa');
    expect(invoke).not.toHaveBeenCalled();
  });

  it('clears a cached URL that points at a different shop and continues cascade', async () => {
    localStorage.setItem(PINNED_SHOP_UUID_KEY, 'shop-aaa');
    localStorage.setItem(LAST_SERVER_URL_KEY, 'http://192.168.1.9:8000/api/v1');
    vi.mocked(invoke).mockImplementation(async (command: string) => {
      if (command === 'discover_lan_servers') {
        return [{
          host: '192.168.1.20',
          port: 8000,
          shop_uuid: 'shop-aaa',
          instance_id: 'inst-1',
          app_version: '1.0.0',
          api_version: '1',
          source: 'udp',
        }];
      }
      throw new Error(`unexpected command ${command}`);
    });
    installFetch(url => {
      if (url === 'http://192.168.1.9:8000/discovery/info') return infoResponse(shopBInfo);
      if (url === 'http://192.168.1.20:8000/discovery/info') return infoResponse(shopAInfo);
      throw new Error(`unexpected ${url}`);
    });

    const resolved = await resolveServer();
    expect(resolved.baseUrl).toBe('http://192.168.1.20:8000/api/v1');
    expect(getLastKnownServerUrl()).toBe('http://192.168.1.20:8000/api/v1');
    expect(getPinnedShopUuid()).toBe('shop-aaa');
    expect(invoke).toHaveBeenCalledWith('discover_lan_servers', { timeoutMs: expect.any(Number) });
  });

  it('falls back to existing mDNS when Tauri layered discovery fails', async () => {
    vi.mocked(invoke).mockImplementation(async (command: string) => {
      if (command === 'discover_lan_servers') throw new Error('command unavailable');
      if (command === 'discover_lovely_pos_servers') return [legacyMdnsServer];
      return [];
    });
    installFetch(url => {
      if (url === 'http://192.168.1.60:8000/discovery/info') return infoResponse(shopAInfo);
      throw new Error(`unexpected ${url}`);
    });

    const resolved = await resolveServer();
    expect(resolved.baseUrl).toBe('http://192.168.1.60:8000/api/v1');
    expect(invoke).toHaveBeenCalledWith('discover_lan_servers', { timeoutMs: expect.any(Number) });
    expect(invoke).toHaveBeenCalledWith('discover_lovely_pos_servers');
    expect(getPinnedShopUuid()).toBe('shop-aaa');
  });

  it('rejects a candidate whose shop_uuid differs from the pinned shop', async () => {
    localStorage.setItem(PINNED_SHOP_UUID_KEY, 'shop-aaa');
    vi.mocked(invoke).mockImplementation(async (command: string) => {
      if (command === 'discover_lan_servers') {
        return [{
          host: '192.168.1.10',
          port: 8000,
          shop_uuid: 'shop-bbb',
          instance_id: 'inst-b',
          app_version: '1.0.0',
          api_version: '1',
          source: 'udp',
        }];
      }
      if (command === 'discover_lovely_pos_servers') return [];
      return [];
    });
    installFetch(() => infoResponse(shopBInfo));

    await expect(resolveServer()).rejects.toMatchObject({ code: 'IDENTITY_MISMATCH' });
    expect(getPinnedShopUuid()).toBe('shop-aaa');
    expect(getLastKnownServerUrl()).toBeNull();
  });

  it('accepts the matching candidate and updates the cached URL', async () => {
    localStorage.setItem(PINNED_SHOP_UUID_KEY, 'shop-aaa');
    vi.mocked(invoke).mockImplementation(async (command: string) => {
      if (command === 'discover_lan_servers') {
        return [
          {
            host: '192.168.1.30',
            port: 8000,
            shop_uuid: 'shop-bbb',
            instance_id: 'inst-b',
            app_version: '1.0.0',
            api_version: '1',
            source: 'udp',
          },
          {
            host: '192.168.1.31',
            port: 8000,
            shop_uuid: 'shop-aaa',
            instance_id: 'inst-1',
            app_version: '1.0.0',
            api_version: '1',
            source: 'subnet',
          },
        ];
      }
      return [];
    });
    installFetch(url => {
      if (url.includes('192.168.1.30')) return infoResponse(shopBInfo);
      if (url.includes('192.168.1.31')) return infoResponse(shopAInfo);
      throw new Error(`unexpected ${url}`);
    });

    const resolved = await resolveServer();
    expect(resolved.baseUrl).toBe('http://192.168.1.31:8000/api/v1');
    expect(getLastKnownServerUrl()).toBe('http://192.168.1.31:8000/api/v1');
    expect(getPinnedShopUuid()).toBe('shop-aaa');
  });

  it('pins shop_uuid on the first successful join', async () => {
    vi.mocked(invoke).mockImplementation(async (command: string) => {
      if (command === 'discover_lan_servers') {
        return [{
          host: '192.168.1.40',
          port: 8000,
          shop_uuid: 'shop-aaa',
          instance_id: 'inst-1',
          app_version: '1.0.0',
          api_version: '1',
          source: 'udp',
        }];
      }
      return [];
    });
    installFetch(() => infoResponse(shopAInfo));

    const resolved = await resolveServer();
    expect(resolved.baseUrl).toBe('http://192.168.1.40:8000/api/v1');
    expect(localStorage.getItem(PINNED_SHOP_UUID_KEY)).toBe('shop-aaa');
    expect(localStorage.getItem(LAST_SERVER_URL_KEY)).toBe('http://192.168.1.40:8000/api/v1');
  });

  it('keeps manual IP verification working and pins its shop_uuid', async () => {
    installFetch(() => infoResponse(shopAInfo));
    const resolved = await verifyManualServer('192.168.1.50:8000');
    expect(resolved.baseUrl).toBe('http://192.168.1.50:8000/api/v1');
    expect(resolved.identity.shop_uuid).toBe('shop-aaa');
    expect(getPinnedShopUuid()).toBe('shop-aaa');
  });

  it('manual IP verification rejects a different shop once pinned', async () => {
    localStorage.setItem(PINNED_SHOP_UUID_KEY, 'shop-aaa');
    installFetch(() => infoResponse(shopBInfo));
    await expect(verifyManualServer('192.168.1.51:8000')).rejects.toThrow(/different shop/i);
    clearPinnedShopUuid();
  });
});
