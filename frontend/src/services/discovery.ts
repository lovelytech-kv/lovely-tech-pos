/** Lovely Tech POS LAN server discovery resolver.

This module implements the client-side discovery + HTTP identity verification flow:
1. Probe the loopback backend (`127.0.0.1:8000`) first; a SERVER there is used
   immediately without mDNS.
2. Otherwise invoke Tauri command `discover_lovely_pos_servers` to find
   mDNS-advertised servers.
3. For each candidate, call GET /discovery/info to verify identity.
4. Return a verified base URL or throw a descriptive error.
*/

import { invoke } from '@tauri-apps/api/core';

const DISCOVERY_HTTP_TIMEOUT_MS = Number(import.meta.env.VITE_DISCOVERY_TIMEOUT_MS ?? 5000);
// Chunk 41 — identity verification must never hang the CLIENT startup screen.
// Every HTTP verification and the whole candidate loop share this hard deadline.
export const VERIFY_IDENTITY_TIMEOUT_MS = Number(import.meta.env.VITE_VERIFY_IDENTITY_TIMEOUT_MS ?? 5000);
const LOCAL_PROBE_TIMEOUT_MS = Number(import.meta.env.VITE_LOCAL_PROBE_TIMEOUT_MS ?? 1500);
// Chunk 34 — the bundled backend may still be running Alembic migrations when
// the webview loads. On a SERVER we keep probing loopback for up to 30s.
const SERVER_START_TIMEOUT_MS = Number(import.meta.env.VITE_SERVER_START_TIMEOUT_MS ?? 30000);
const SERVER_RETRY_INTERVAL_MS = Number(import.meta.env.VITE_SERVER_RETRY_INTERVAL_MS ?? 2000);
const REQUIRED_TXT_FIELDS = ['product', 'instance_id', 'protocol_version', 'api_version', 'app_version', 'branch_code'] as const;

/** Chunk 4.5 — layered discovery cache + pinned shop identity keys. */
export const LAST_SERVER_URL_KEY = 'ltpos_last_server_url';
export const PINNED_SHOP_UUID_KEY = 'ltpos_pinned_shop_uuid';
export const DISCOVERY_CANDIDATES_EVENT = 'ltpos-discovery-candidates';
const LAN_DISCOVERY_TIMEOUT_MS = Number(import.meta.env.VITE_LAN_DISCOVERY_TIMEOUT_MS ?? 3000);

export type DiscoverySource = 'udp' | 'subnet' | 'mdns';

/** Shape returned by the Tauri `discover_lan_servers` command. */
export interface LanDiscoveredServer {
  host: string;
  port: number;
  shop_uuid?: string | null;
  instance_id?: string;
  app_version?: string;
  api_version?: string;
  source: DiscoverySource | string;
}

export interface DiscoveryCandidate {
  host: string;
  port: number;
  baseUrl: string;
  source: DiscoverySource;
  shop_uuid?: string | null;
  instance_id?: string;
  txt_records?: Record<string, string>;
}

let _lastDiscoveredCandidates: DiscoveryCandidate[] = [];

export function getLastDiscoveredCandidates(): DiscoveryCandidate[] {
  return _lastDiscoveredCandidates.map(candidate => ({ ...candidate }));
}

function publishDiscoveredCandidates(candidates: DiscoveryCandidate[]): void {
  _lastDiscoveredCandidates = dedupeCandidates(candidates);
  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(
        new CustomEvent(DISCOVERY_CANDIDATES_EVENT, {
          detail: getLastDiscoveredCandidates(),
        }),
      );
    } catch {
      // CustomEvent may be unavailable in a test stub; the cache still updates.
    }
  }
}

function normalizeDiscoverySource(source: unknown): DiscoverySource {
  const normalized = String(source ?? '').trim().toLowerCase();
  if (normalized === 'udp' || normalized === 'subnet' || normalized === 'mdns') return normalized;
  return 'mdns';
}

function dedupeCandidates(candidates: DiscoveryCandidate[]): DiscoveryCandidate[] {
  const seen = new Set<string>();
  const out: DiscoveryCandidate[] = [];
  for (const candidate of candidates) {
    const key = `${candidate.source}|${candidate.host}|${candidate.port}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(candidate);
  }
  return out;
}

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // storage unavailable (private mode / tests)
  }
}

function removeStorage(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // storage unavailable
  }
}

export function getLastKnownServerUrl(): string | null {
  const value = readStorage(LAST_SERVER_URL_KEY)?.trim();
  return value || null;
}

export function setLastKnownServerUrl(baseUrl: string): void {
  const clean = baseUrl.trim().replace(/\/$/, '');
  if (clean) writeStorage(LAST_SERVER_URL_KEY, clean);
}

export function clearLastKnownServerUrl(): void {
  removeStorage(LAST_SERVER_URL_KEY);
}

export function getPinnedShopUuid(): string | null {
  const value = readStorage(PINNED_SHOP_UUID_KEY)?.trim();
  return value || null;
}

/** Persist the shop UUID from the first successful verified join. */
export function setPinnedShopUuid(shopUuid: string | null | undefined): void {
  const clean = typeof shopUuid === 'string' ? shopUuid.trim() : '';
  if (!clean) return;
  if (!getPinnedShopUuid()) writeStorage(PINNED_SHOP_UUID_KEY, clean);
}

export function clearPinnedShopUuid(): void {
  removeStorage(PINNED_SHOP_UUID_KEY);
}

export function persistVerifiedServer(baseUrl: string, identity: DiscoveryInfo): void {
  setPinnedShopUuid(identity.shop_uuid);
  setLastKnownServerUrl(baseUrl);
}

/**
 * Local backend first (Chunk 32).
 *
 * On the SERVER machine the FastAPI backend is spawned by the desktop shell
 * and listens on loopback. Waiting for mDNS to re-discover the same machine is
 * slow and can fail entirely on a shop with no multicast. Probe loopback
 * before any network discovery: a 200 + role=SERVER is immediately usable.
 */
export function getLocalServerApiBaseUrl(): string {
  const configured = import.meta.env.VITE_LOCAL_API_BASE;
  if (configured && !configured.startsWith('/')) {
    return configured.replace(/\/$/, '');
  }
  return 'http://127.0.0.1:8000/api/v1';
}

/** This PC's role as chosen in the installer (Chunk 33). */
export type MachineRole = 'SERVER' | 'CLIENT' | 'UNKNOWN';

/**
 * Role injected by the Tauri shell through `window.__LTPOS_ROLE__`.
 *
 * The shell writes this on every page-load event. Reading it synchronously
 * lets discovery skip the loopback probe on a CLIENT without any IPC.
 */
export function getInjectedMachineRole(): MachineRole {
  if (typeof window === 'undefined') return 'UNKNOWN';
  const raw = (window as Window & { __LTPOS_ROLE__?: unknown }).__LTPOS_ROLE__;
  if (typeof raw !== 'string') return 'UNKNOWN';
  const normalized = raw.trim().toUpperCase();
  if (normalized === 'SERVER' || normalized === 'CLIENT') return normalized;
  return 'UNKNOWN';
}

/**
 * Role for this PC.
 *
 * Prefers the injected window flag. If the page loaded before the injection
 * landed, asks the Rust `get_machine_role` command. Returns UNKNOWN outside
 * Tauri or when neither source is available, in which case callers keep the
 * legacy localhost-first behaviour (and the 1.5s timeout still bounds it).
 */
export async function getMachineRole(): Promise<MachineRole> {
  const injected = getInjectedMachineRole();
  if (injected !== 'UNKNOWN') return injected;
  if (!isTauriEnvironment()) return 'UNKNOWN';
  try {
    const role = await invoke<string>('get_machine_role');
    const normalized = String(role ?? '').trim().toUpperCase();
    if (normalized === 'SERVER' || normalized === 'CLIENT') return normalized;
  } catch {
    // Older shells without the command: fall back to probing loopback.
  }
  return 'UNKNOWN';
}

async function fetchLocalMachineRole(baseUrl: string, timeoutMs: number): Promise<any | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${baseUrl}/machine/identity`, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!res.ok) return null;
    try {
      return await res.json();
    } catch {
      return null;
    }
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Return the local backend as a resolved SERVER, or null when loopback is
 * closed / not a SERVER. A local CLIENT identity must never short-circuit LAN
 * discovery: that would make every client talk to its own empty database.
 */
export async function probeLocalServer(): Promise<ResolvedServer | null> {
  // Chunk 33 — a CLIENT must never treat its own loopback as the SERVER.
  if (getInjectedMachineRole() === 'CLIENT') return null;
  const baseUrl = getLocalServerApiBaseUrl();
  const data = await fetchLocalMachineRole(baseUrl, LOCAL_PROBE_TIMEOUT_MS);
  if (!data) return null;
  const role = String(data.machine_role ?? data.role ?? '').toUpperCase();
  if (role !== 'SERVER') return null;

  // `/machine/identity` confirms the role; discovery info supplies the
  // product identity callers/tests expect. Older builds may not advertise it,
  // so fall back to the fields we just received.
  let identity: DiscoveryInfo | null = null;
  try {
    identity = await fetchDiscoveryInfo(baseUrl, LOCAL_PROBE_TIMEOUT_MS);
  } catch {
    identity = null;
  }
  if (!identity) {
    identity = {
      product: String(data.product ?? 'Lovely Tech POS System'),
      protocol_version: String(data.protocol_version ?? ''),
      api_version: String(data.api_version ?? ''),
      app_version: String(data.app_version ?? ''),
      instance_id: String(data.instance_id ?? 'localhost'),
      branch_code: String(data.branch_code ?? ''),
    };
  }
  return { baseUrl, identity };
}

/**
 * Chunk 14 — probe an already-running local backend on launch (Tauri context only).
 *
 * Returns `false` immediately in browser mode or when `VITE_API_BASE` overrides
 * the API URL. Returns `true` when `GET http://127.0.0.1:8000/api/v1/health`
 * responds with HTTP 200 within `timeoutMs`.
 */
export async function probeExistingLocalBackend(timeoutMs = 500): Promise<boolean> {
  const apiBase = import.meta.env.VITE_API_BASE;
  if (apiBase && !apiBase.startsWith('/')) return false;
  if (!isTauriEnvironment()) return false;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(0, timeoutMs));
  try {
    const res = await fetch(`${getLocalServerApiBaseUrl()}/health`, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Chunk 14 — reconnect to an already-running SERVER backend before spawning.
 * Skipped in browser mode, when `VITE_API_BASE` is set, and on CLIENT laptops.
 */
export async function ensureLocalBackendRunning(
  role?: MachineRole,
  timeoutMs = 500,
): Promise<'already-running' | 'spawned' | 'skipped'> {
  const apiBase = import.meta.env.VITE_API_BASE;
  if (apiBase && !apiBase.startsWith('/')) return 'skipped';
  if (!isTauriEnvironment()) return 'skipped';

  const resolvedRole = role ?? (await getMachineRole());
  if (resolvedRole === 'CLIENT') return 'skipped';

  const running = await probeExistingLocalBackend(timeoutMs);
  if (running) return 'already-running';

  try {
    await invoke('start_backend');
    return 'spawned';
  } catch {
    return 'skipped';
  }
}

export interface DiscoveredServer {
  service_name: string;
  hostname: string;
  addresses: string[];
  port: number;
  txt_records: Record<string, string>;
}

export interface DiscoveryInfo {
  product: string;
  protocol_version: string;
  api_version: string;
  app_version: string;
  instance_id: string;
  branch_code: string;
  shop_uuid?: string;
  shop_name?: string;
  port?: number;
}

export interface ResolvedServer {
  baseUrl: string;
  identity: DiscoveryInfo;
}

export interface DiscoveryError extends Error {
  code: 'NO_SERVERS' | 'ALL_UNREACHABLE' | 'IDENTITY_MISMATCH' | 'TIMEOUT' | 'NO_TAURI' | 'INVALID_RESPONSE';
  candidatesTried: number;
}

export function isTauriEnvironment(): boolean {
  return typeof window !== 'undefined' &&
    (window.location.protocol === 'tauri:' || window.location.hostname.endsWith('tauri.localhost'));
}

/**
 * Chunk 41 — hard deadline for one discovery step.
 *
 * AbortController alone is not enough: a stalled mDNS bridge or a fetch
 * implementation that ignores `abort()` would leave the CLIENT stuck forever
 * on "Verifying identity…". Racing the promise guarantees the caller settles
 * within the deadline and can show the manual-connection fallback.
 */
function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  message: string,
  code: DiscoveryError['code'] = 'TIMEOUT',
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const error = new Error(message) as DiscoveryError;
      error.code = code;
      error.candidatesTried = 0;
      reject(error);
    }, Math.max(0, timeoutMs));
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function getDiscoveryEndpoint(baseUrl: string): string {
  const url = new URL(baseUrl);
  url.pathname = '/discovery/info';
  return url.toString();
}

export function buildBaseUrl(address: string, port: number): string {
  // IPv6 literals must be bracketed in a URL authority (http://[fe80::1]:8000).
  const host = address.includes(':') && !address.startsWith('[') ? `[${address}]` : address;
  return `http://${host}:${port}/api/v1`;
}

export function identityMatches(txt: Record<string, string>, info: DiscoveryInfo): boolean {
  if (txt.shop_uuid && info.shop_uuid && txt.shop_uuid !== info.shop_uuid) return false;
  return (
    txt.product === info.product &&
    txt.instance_id === info.instance_id &&
    txt.protocol_version === info.protocol_version &&
    txt.api_version === info.api_version &&
    txt.app_version === info.app_version &&
    txt.branch_code === info.branch_code
  );
}

export function hasRequiredTxtFields(txt: Record<string, string>): boolean {
  return REQUIRED_TXT_FIELDS.every(field => field in txt && txt[field] !== '');
}

async function fetchDiscoveryInfo(baseUrl: string, timeoutMs: number): Promise<DiscoveryInfo> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // Race the HTTP request against a hard deadline. `controller.abort()`
    // cancels the socket; the raced rejection guarantees the caller returns
    // even if the runtime/plugin ignores the abort signal.
    const request = fetch(getDiscoveryEndpoint(baseUrl), {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error('Server identity verification timed out.'));
      }, Math.max(0, timeoutMs));
    });
    const res = await Promise.race([request, deadline]);
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const data = await res.json();
    const info: DiscoveryInfo = {
      product: data.product,
      protocol_version: data.protocol_version,
      api_version: data.api_version,
      app_version: data.app_version,
      instance_id: data.instance_id,
      branch_code: data.branch_code,
    };
    if (typeof data.shop_uuid === 'string' && data.shop_uuid.trim()) {
      info.shop_uuid = data.shop_uuid.trim();
    }
    if (typeof data.shop_name === 'string' && data.shop_name.trim()) {
      info.shop_name = data.shop_name.trim();
    }
    if (typeof data.port === 'number' && Number.isFinite(data.port)) {
      info.port = data.port;
    }
    return info;
  } finally {
    clearTimeout(timer);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Chunk 34 — wait for the bundled SERVER backend to become reachable.
 *
 * A fresh install starts the PyInstaller backend and the webview at the same
 * time; the backend may still be upgrading the schema. Probe immediately, then
 * retry every 2s for up to 30s. mDNS is never used on a SERVER.
 */
export async function waitForLocalServer(): Promise<ResolvedServer | null> {
  const deadline = Date.now() + Math.max(0, SERVER_START_TIMEOUT_MS);
  for (;;) {
    const local = await probeLocalServer();
    if (local) return local;

    const remaining = deadline - Date.now();
    if (remaining <= 0) return null;

    await sleep(Math.min(SERVER_RETRY_INTERVAL_MS, remaining));
  }
}

function validPort(value: unknown, fallback: number | null = null): number | null {
  const port = typeof value === 'number' ? value : parseInt(String(value ?? ''), 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return fallback;
  return port;
}

function isLanDiscoveredServer(value: unknown): value is LanDiscoveredServer {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  // Legacy mDNS command results have txt_records/addresses and no host/source.
  if ('txt_records' in record || 'addresses' in record) return false;
  return typeof record.host === 'string' && record.host.trim() !== '' && typeof record.source === 'string';
}

function candidateShopMismatch(info: DiscoveryInfo, pinnedShopUuid: string | null): boolean {
  if (!pinnedShopUuid) return false;
  if (!info.shop_uuid) return true;
  return info.shop_uuid !== pinnedShopUuid;
}

function shopMismatchError(baseUrl: string): Error {
  return new Error(
    `Identity mismatch for ${baseUrl}: server belongs to a different shop than the pinned shop UUID`,
  );
}

export async function resolveServer(): Promise<ResolvedServer> {
  if (!isTauriEnvironment()) {
    const error = new Error('Discovery resolver only runs in Tauri environment') as DiscoveryError;
    error.code = 'NO_TAURI';
    error.candidatesTried = 0;
    throw error;
  }

  // Chunk 34 — a SERVER bypasses mDNS entirely and waits for its own loopback
  // backend. CLIENT skips the loopback probe and goes straight to the layered
  // cascade (then, in the UI, the Admin manual address). UNKNOWN keeps the
  // historical loopback-first behaviour for older shells.
  const role = await getMachineRole();
  if (role === 'SERVER') {
    const local = await waitForLocalServer();
    if (local) return local;

    const error = new Error(
      `The local POS server did not start within ${Math.round(SERVER_START_TIMEOUT_MS / 1000)} seconds.`,
    ) as DiscoveryError;
    error.code = 'TIMEOUT';
    error.candidatesTried = 1;
    throw error;
  }
  if (role !== 'CLIENT') {
    const local = await probeLocalServer();
    if (local) return local;
  }

  let lastError: Error | null = null;
  let lastErrorWasIdentityMismatch = false;
  let candidatesTried = 0;

  // Layer 1 — cached last-known server URL. Only trusted when we also have a
  // pinned shop UUID; otherwise a stale cache could silently switch shops.
  const pinnedAtStart = getPinnedShopUuid();
  const cachedUrl = getLastKnownServerUrl();
  if (pinnedAtStart && cachedUrl) {
    candidatesTried += 1;
    try {
      const info = await fetchDiscoveryInfo(cachedUrl, DISCOVERY_HTTP_TIMEOUT_MS);
      if (!hasAllIdentityFields(info) || candidateShopMismatch(info, pinnedAtStart)) {
        lastError = shopMismatchError(cachedUrl);
        lastErrorWasIdentityMismatch = true;
        clearLastKnownServerUrl();
      } else {
        return { baseUrl: cachedUrl, identity: info };
      }
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      lastErrorWasIdentityMismatch = false;
      clearLastKnownServerUrl();
    }
  }

  // Layer 2 — Tauri layered discovery (UDP + /24 subnet sweep).
  const lanCandidates: DiscoveryCandidate[] = [];
  try {
    const raw = await withTimeout(
      invoke<unknown>('discover_lan_servers', { timeoutMs: LAN_DISCOVERY_TIMEOUT_MS }),
      Math.max(500, LAN_DISCOVERY_TIMEOUT_MS + 500),
      'Layered LAN discovery timed out.',
    );
    if (Array.isArray(raw)) {
      for (const item of raw) {
        if (!isLanDiscoveredServer(item)) continue;
        const port = validPort(item.port);
        if (!port) continue;
        const host = item.host.trim();
        lanCandidates.push({
          host,
          port,
          baseUrl: buildBaseUrl(host, port),
          source: normalizeDiscoverySource(item.source),
          shop_uuid: typeof item.shop_uuid === 'string' ? item.shop_uuid : null,
          instance_id: typeof item.instance_id === 'string' ? item.instance_id : undefined,
        });
      }
    }
  } catch (err) {
    // Older shells may not expose discover_lan_servers; continue to mDNS.
    if (!lastError) lastError = err instanceof Error ? err : new Error(String(err));
  }
  publishDiscoveredCandidates(lanCandidates);

  const verifyDeadline = Date.now() + VERIFY_IDENTITY_TIMEOUT_MS;
  for (const candidate of lanCandidates) {
    const remaining = verifyDeadline - Date.now();
    if (remaining <= 0) {
      if (!lastError) lastError = new Error('Server identity verification timed out.');
      lastErrorWasIdentityMismatch = false;
      break;
    }
    candidatesTried += 1;
    try {
      const info = await fetchDiscoveryInfo(
        candidate.baseUrl,
        Math.min(DISCOVERY_HTTP_TIMEOUT_MS, remaining),
      );
      if (!hasAllIdentityFields(info)) {
        lastError = new Error(
          `Identity mismatch for ${candidate.baseUrl}: required identity fields are missing`,
        );
        lastErrorWasIdentityMismatch = true;
        continue;
      }
      if (candidateShopMismatch(info, getPinnedShopUuid())) {
        lastError = shopMismatchError(candidate.baseUrl);
        lastErrorWasIdentityMismatch = true;
        continue;
      }
      persistVerifiedServer(candidate.baseUrl, info);
      return { baseUrl: candidate.baseUrl, identity: info };
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      lastErrorWasIdentityMismatch = false;
    }
  }

  // Layer 3 — existing mDNS discovery.
  let discovered: DiscoveredServer[];
  try {
    discovered = await withTimeout(
      invoke<DiscoveredServer[]>('discover_lovely_pos_servers'),
      VERIFY_IDENTITY_TIMEOUT_MS,
      'LAN discovery timed out. You can connect to the server manually.',
    );
  } catch (err) {
    const error = new Error(`mDNS discovery failed: ${err}`) as DiscoveryError;
    error.code = 'TIMEOUT';
    error.candidatesTried = candidatesTried;
    throw error;
  }
  if (!Array.isArray(discovered)) discovered = [];

  const mdnsCandidates: DiscoveryCandidate[] = [];
  for (const server of discovered) {
    const port = validPort(server?.port) ?? 8000;
    const addresses = Array.isArray(server?.addresses) ? server.addresses : [];
    for (const address of addresses) {
      mdnsCandidates.push({
        host: address,
        port,
        baseUrl: buildBaseUrl(address, port),
        source: 'mdns',
        txt_records: server.txt_records,
      });
    }
  }
  publishDiscoveredCandidates([...lanCandidates, ...mdnsCandidates]);

  if (discovered.length === 0) {
    if (lastError) {
      const error = new Error(
        `None of ${candidatesTried} discovered server(s) could be verified. Last error: ${lastError.message}`,
      ) as DiscoveryError;
      error.code = lastErrorWasIdentityMismatch ? 'IDENTITY_MISMATCH' : 'ALL_UNREACHABLE';
      error.candidatesTried = candidatesTried;
      throw error;
    }
    const error = new Error('No Lovely Tech POS servers found on the LAN') as DiscoveryError;
    error.code = 'NO_SERVERS';
    error.candidatesTried = 0;
    throw error;
  }

  const candidates = discovered.filter(s => hasRequiredTxtFields(s.txt_records));
  if (candidates.length === 0) {
    const error = new Error('Discovered services missing required identity fields') as DiscoveryError;
    error.code = 'INVALID_RESPONSE';
    error.candidatesTried = discovered.length;
    throw error;
  }

  let verified: ResolvedServer | null = null;

  for (const server of candidates) {
    // Try IPv4 first: it is the common LAN case and avoids slow IPv6 link-local timeouts.
    const addresses = [...server.addresses].sort((a, b) => Number(a.includes(':')) - Number(b.includes(':')));
    for (const address of addresses) {
      const remaining = verifyDeadline - Date.now();
      if (remaining <= 0) {
        lastError = new Error('Server identity verification timed out.');
        lastErrorWasIdentityMismatch = false;
        break;
      }
      const baseUrl = buildBaseUrl(address, server.port);
      try {
        const info = await fetchDiscoveryInfo(baseUrl, Math.min(DISCOVERY_HTTP_TIMEOUT_MS, remaining));
        if (!identityMatches(server.txt_records, info)) {
          lastError = new Error(`Identity mismatch for ${baseUrl}: advertised TXT does not match /discovery/info`);
          lastErrorWasIdentityMismatch = true;
          continue;
        }
        if (candidateShopMismatch(info, getPinnedShopUuid())) {
          lastError = shopMismatchError(baseUrl);
          lastErrorWasIdentityMismatch = true;
          continue;
        }
        persistVerifiedServer(baseUrl, info);
        verified = { baseUrl, identity: info };
        break;
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        lastErrorWasIdentityMismatch = false;
      }
    }
    if (verified) break;
  }

  if (!verified) {
    const totalTried = candidatesTried + candidates.length;
    const error = new Error(
      `None of ${candidates.length} discovered server(s) could be verified. ` +
      `Last error: ${lastError?.message ?? 'unknown'}`
    ) as DiscoveryError;
    error.code = lastErrorWasIdentityMismatch ? 'IDENTITY_MISMATCH' : 'ALL_UNREACHABLE';
    error.candidatesTried = totalTried;
    throw error;
  }

  return verified;
}

export async function getApiBaseUrl(): Promise<string> {
  const apiBase = import.meta.env.VITE_API_BASE;
  if (apiBase && !apiBase.startsWith('/')) {
    return apiBase.replace(/\/$/, '');
  }

  if (!isTauriEnvironment()) {
    return '/api/v1';
  }

  try {
    const resolved = await resolveServer();
    return resolved.baseUrl;
  } catch (err) {
    const error = err as DiscoveryError;
    if (error.code === 'NO_TAURI') throw err;
    console.warn('Automatic LAN discovery failed, falling back to manual configuration:', error.message);
    // Chunk 41 — preserve the resolver's error code so the boot screen can
    // distinguish an identity mismatch / timeout from "no servers at all"
    // and open the manual connection form immediately.
    const wrapped = new Error(
      'Automatic server discovery failed. ' +
      'Please ensure the POS server is running on the same LAN, ' +
      'or configure VITE_API_BASE manually during build.'
    ) as DiscoveryError;
    wrapped.code = error.code ?? 'ALL_UNREACHABLE';
    wrapped.candidatesTried = error.candidatesTried ?? 0;
    throw wrapped;
  }
}

/** localStorage key for the Admin manual server override. */
export const MANUAL_OVERRIDE_KEY = 'ltpos_manual_api_base';

/** Returns the persisted manual server override, or null when none is set. */
export function getManualOverride(): string | null {
  try {
    return localStorage.getItem(MANUAL_OVERRIDE_KEY);
  } catch {
    return null;
  }
}

/** Persists a verified manual server base URL. */
export function setManualOverride(baseUrl: string): void {
  localStorage.setItem(MANUAL_OVERRIDE_KEY, baseUrl);
}

/** Removes the persisted manual server override. */
export function clearManualOverride(): void {
  localStorage.removeItem(MANUAL_OVERRIDE_KEY);
}

/** Chunk 44 — user-facing error when a manual server cannot be verified in time. */
export const MANUAL_VERIFY_ERROR = 'Could not verify server identity. Please check the IP and try again.';

/** Chunk 44 — manual identity verification must settle within this hard deadline. */
export const MANUAL_VERIFY_TIMEOUT_MS = Number(import.meta.env.VITE_MANUAL_VERIFY_TIMEOUT_MS ?? 5000);

/**
 * True when this app is acting as a CLIENT or the Admin has persisted a manual
 * server address.
 *
 * Chunk 44 — such a boot must never run the server `/setup/status` gate (a
 * not-yet-initialized server would force the Setup Wizard onto a cashier
 * laptop) nor the CLIENT "Setup in progress" gate. They go straight to Login.
 * The role comes from the shell injection / IPC resolution, never from a stale
 * localStorage hint, so a machine re-installed as SERVER still runs setup.
 */
export function isClientOrManualMode(role: MachineRole | null = null): boolean {
  if (getManualOverride() !== null) return true;
  if (getInjectedMachineRole() === 'CLIENT') return true;
  return role === 'CLIENT';
}

const REQUIRED_IDENTITY_FIELDS = [
  'product', 'instance_id', 'protocol_version', 'api_version', 'app_version', 'branch_code',
] as const;

function hasAllIdentityFields(info: Partial<DiscoveryInfo>): info is DiscoveryInfo {
  return REQUIRED_IDENTITY_FIELDS.every(field => typeof info[field] === 'string' && (info[field] as string) !== '');
}

/**
 * Verifies a manually entered server candidate.
 *
 * Accepts either a full URL (http://host:port) or a host[:port] string.
 * The candidate is verified through GET /discovery/info and must expose the
 * same required identity fields used by automatic discovery. A reachable
 * HTTP endpoint that does not identify itself as a Lovely Tech POS server is
 * rejected - we do not accept arbitrary port 8000 responses merely because
 * HTTP answered.
 */
export async function verifyManualServer(input: string): Promise<ResolvedServer> {
  const trimmed = input.trim();
  if (!trimmed) throw new Error('Enter a server address or host:port.');

  let baseUrl: string;
  try {
    if (/^https?:\/\//i.test(trimmed)) {
      const u = new URL(trimmed);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') {
        throw new Error('Only http and https server URLs are allowed.');
      }
      // Keep only origin + /api/v1; ignore any path the user supplied.
      baseUrl = `${u.origin}/api/v1`;
    } else {
      const parts = trimmed.split(':');
      const host = parts[0]?.trim();
      const portRaw = parts.length > 1 ? parts[1].trim() : '';
      if (!host) throw new Error('Enter a valid host or host:port.');
      const port = portRaw ? parseInt(portRaw, 10) : 8000;
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error('Port must be a number between 1 and 65535.');
      }
      baseUrl = `http://${host}:${port}/api/v1`;
    }
  } catch (err) {
    if (err instanceof Error && (err.message.startsWith('Only') || err.message.startsWith('Enter') || err.message.startsWith('Port'))) {
      throw err;
    }
    throw new Error('Enter a valid server URL (http://host:8000) or host:port (192.168.1.50:8000).');
  }

  // Chunk 44 — the identity check has its own hard 5s deadline. A manual IP
  // that silently stalls must return to the manual form with a clear error
  // instead of leaving the operator on "Verifying identity…" forever.
  let info: DiscoveryInfo;
  try {
    info = await withTimeout(
      fetchDiscoveryInfo(baseUrl, Math.min(DISCOVERY_HTTP_TIMEOUT_MS, MANUAL_VERIFY_TIMEOUT_MS)),
      MANUAL_VERIFY_TIMEOUT_MS,
      MANUAL_VERIFY_ERROR,
    );
  } catch (err) {
    const verifyError = err as Partial<DiscoveryError>;
    if (verifyError.code === 'TIMEOUT' || /timed out/i.test(String((err as Error)?.message ?? ''))) {
      throw new Error(MANUAL_VERIFY_ERROR);
    }
    throw err;
  }
  if (!hasAllIdentityFields(info)) {
    throw new Error(
      `Manual server at ${baseUrl} is not a Lovely Tech POS server: ` +
      'the required identity fields (product, instance_id, protocol_version, api_version, app_version, branch_code) are missing.'
    );
  }
  const pinnedShopUuid = getPinnedShopUuid();
  if (pinnedShopUuid && (!info.shop_uuid || info.shop_uuid !== pinnedShopUuid)) {
    throw new Error(
      `Manual server at ${baseUrl} belongs to a different shop or did not report a shop UUID. ` +
      'The connection was rejected to keep this PC bound to its pinned shop.'
    );
  }
  persistVerifiedServer(baseUrl, info);

  return { baseUrl, identity: info };
}
// ============ Chunk 14c — Backend HTTP discovery ============

export interface DiscoveredServerFromBackend {
  name: string;
  ip: string;
  port: number;
  shop_uuid: string | null;
  shop_name: string | null;
  version: string | null;
  instance_id: string | null;
}

/**
 * Scan the LAN via the backend Python zeroconf service.
 * Works in browser dev mode (no Tauri required).
 */
export async function discoverServersFromBackend(timeoutMs = 10000): Promise<DiscoveredServerFromBackend[]> {
  const { api } = await import('../api/client');
  const result = await api<{ servers: DiscoveredServerFromBackend[] }>('/machine/discover-servers', {
    method: 'POST',
    timeoutMs,
  });
  return result.servers || [];
}

/**
 * Discover servers, filter to those matching the local shop's UUID.
 * Returns the first match, or null if none found.
 */
export async function findMatchingServer(
  localShopUuid: string | null,
  timeoutMs = 10000,
): Promise<DiscoveredServerFromBackend | null> {
  const servers = await discoverServersFromBackend(timeoutMs);
  if (servers.length === 0) return null;
  if (!localShopUuid) return servers[0];  // no filter available
  return servers.find(s => s.shop_uuid === localShopUuid) || null;
}
