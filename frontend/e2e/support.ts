import { randomUUID } from 'node:crypto';
import { expect, type APIRequestContext, type APIResponse } from '@playwright/test';

export const API_URL = (
  process.env.E2E_API_URL ?? `http://127.0.0.1:${process.env.E2E_API_PORT ?? 8010}`
).replace(/\/$/, '');
export const API_PREFIX = '/api/v1';

export const ADMIN_USERNAME = 'e2e_admin';
export const ADMIN_PASSWORD = 'E2eAdminPass#2026';
export const ADMIN_DISPLAY_NAME = 'E2E Admin';
export const E2E_SHOP_NAME = 'Lovely Tech E2E';
export const CASHIER_PASSWORD = 'E2eCashierPass#2026';

export type TestUser = {
  userId: string;
  username: string;
  password: string;
  token: string;
  displayName: string;
};

type RequestOptions = {
  token?: string;
  data?: unknown;
  params?: Record<string, string | number | boolean | undefined>;
};

function apiUrl(path: string): string {
  return `${API_URL}${API_PREFIX}${path}`;
}

function authHeaders(token?: string): Record<string, string> {
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export async function apiRequest(
  request: APIRequestContext,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH',
  path: string,
  options: RequestOptions = {},
): Promise<APIResponse> {
  return request.fetch(apiUrl(path), {
    method,
    headers: authHeaders(options.token),
    data: options.data,
    params: options.params,
  });
}

export async function responseJson<T = any>(res: APIResponse, label: string): Promise<T> {
  const text = await res.text();
  expect(res.ok(), `${label}: HTTP ${res.status()} ${text}`).toBe(true);
  return text ? (JSON.parse(text) as T) : (null as T);
}

export async function getJson<T = any>(
  request: APIRequestContext,
  token: string | undefined,
  path: string,
  params?: RequestOptions['params'],
): Promise<T> {
  return responseJson<T>(await apiRequest(request, 'GET', path, { token, params }), `GET ${path}`);
}

export async function postJson<T = any>(
  request: APIRequestContext,
  token: string | undefined,
  path: string,
  data?: unknown,
): Promise<T> {
  return responseJson<T>(await apiRequest(request, 'POST', path, { token, data }), `POST ${path}`);
}

export async function putJson<T = any>(
  request: APIRequestContext,
  token: string | undefined,
  path: string,
  data?: unknown,
): Promise<T> {
  return responseJson<T>(await apiRequest(request, 'PUT', path, { token, data }), `PUT ${path}`);
}

export function adminQuery(path: string): string {
  const separator = path.includes('?') ? '&' : '?';
  return `${path}${separator}admin_password=${encodeURIComponent(ADMIN_PASSWORD)}`;
}

export function uuid(): string {
  return randomUUID();
}

export function tag(): string {
  return randomUUID().replace(/-/g, '').slice(0, 8);
}

export async function login(
  request: APIRequestContext,
  username: string,
  password: string,
): Promise<string> {
  const body = await postJson(request, undefined, '/auth/login', { username, password });
  expect(body.access_token, `login token for ${username}`).toBeTruthy();
  return body.access_token as string;
}

/**
 * Bootstrap the isolated E2E database idempotently. On a fresh database
 * POST /setup/initialize creates branch + ADMIN/CASHIER roles + the fixed admin.
 */
export async function ensureAdmin(request: APIRequestContext): Promise<string> {
  const status = await getJson(request, undefined, '/setup/status');
  const initialized = Boolean(status.is_initialized ?? status.initialized);
  if (!initialized) {
    const res = await apiRequest(request, 'POST', '/setup/initialize', {
      data: {
        shop: { name: E2E_SHOP_NAME },
        admin: {
          username: ADMIN_USERNAME,
          password: ADMIN_PASSWORD,
          display_name: ADMIN_DISPLAY_NAME,
        },
      },
    });
    if (res.status() !== 200) {
      const text = await res.text();
      throw new Error(`E2E bootstrap failed: POST /setup/initialize returned ${res.status()} ${text}`);
    }
  }
  try {
    return await login(request, ADMIN_USERNAME, ADMIN_PASSWORD);
  } catch (err) {
    throw new Error(
      `E2E admin login failed. The database may contain an old bootstrap; run ` +
        `\`python scripts/e2e_prepare_db.py --reset\` and retry. Cause: ${String(err)}`,
    );
  }
}

export async function createCatalog(
  request: APIRequestContext,
  adminToken: string,
): Promise<{ categoryId: string; itemTypeId: string; tag: string }> {
  const suffix = tag();
  const category = await postJson(request, adminToken, '/items/categories', {
    name: `E2E Category ${suffix}`,
  });
  const itemType = await postJson(request, adminToken, '/items/item-types', {
    code: `E2E${suffix}`.toUpperCase(),
    name: `E2E Type ${suffix}`,
    is_serialized: false,
    category_id: category.id,
  });
  return { categoryId: category.id, itemTypeId: itemType.id, tag: suffix };
}

export async function createItem(
  request: APIRequestContext,
  adminToken: string,
  catalog: { categoryId: string; itemTypeId: string },
  overrides: Record<string, unknown> = {},
): Promise<any> {
  const suffix = tag();
  const body: Record<string, unknown> = {
    description: `E2E Item ${suffix}`,
    category_id: catalog.categoryId,
    item_type_id: catalog.itemTypeId,
    ...overrides,
  };
  return postJson(request, adminToken, '/items', body);
}

export async function createCashier(
  request: APIRequestContext,
  adminToken: string,
  options: { grant?: string[]; override?: string[]; displayName?: string } = {},
): Promise<TestUser> {
  const suffix = tag();
  const username = `e2e_cashier_${suffix}`;
  const displayName = options.displayName ?? `E2E Cashier ${suffix}`;
  const created = await postJson(
    request,
    adminToken,
    adminQuery('/admin/users'),
    {
      username,
      password: CASHIER_PASSWORD,
      display_name: displayName,
      role: 'CASHIER',
      must_change_password: false,
      discount_limit_percent: 0,
    },
  );

  let override = options.override;
  if (!override && options.grant && options.grant.length > 0) {
    const roles = await getJson<any[]>(request, adminToken, '/admin/roles');
    const cashierRole = roles.find((role) => String(role.code).toUpperCase() === 'CASHIER');
    if (!cashierRole) throw new Error('CASHIER role not found');
    override = Array.from(new Set([...cashierRole.permissions, ...options.grant])).sort();
  }
  if (override) {
    await putJson(request, adminToken, adminQuery(`/admin/users/${created.user_id}/permissions`), {
      version: created.version,
      override_permissions: override,
    });
  }
  const token = await login(request, username, CASHIER_PASSWORD);
  return {
    userId: created.user_id,
    username,
    password: CASHIER_PASSWORD,
    token,
    displayName,
  };
}

export async function getDayStatus(request: APIRequestContext, token: string): Promise<any> {
  return getJson(request, token, '/day/status');
}

/** Make sure today's business day is OPEN (handles fresh/ShiftEnded/Closed states). */
export async function ensureDayOpen(
  request: APIRequestContext,
  adminToken: string,
): Promise<any> {
  let status = await getDayStatus(request, adminToken);
  const businessDate = status.business_date as string;
  if (status.status === 'NOT_STARTED') {
    // A closed day is hidden from /day/status; reopen it first if it exists,
    // otherwise start a fresh business day.
    const reopen = await apiRequest(request, 'POST', adminQuery('/day/reopen'), {
      token: adminToken,
      data: { start: businessDate, end: businessDate },
    });
    if (reopen.status() !== 200) {
      await postJson(request, adminToken, '/day/start', {
        business_date: businessDate,
        opening_cash: '1000',
        denominations: { '1000': 1 },
      });
    }
  } else if (status.status === 'SHIFT_ENDED') {
    await postJson(request, adminToken, '/day/continue', {
      start: businessDate,
      end: businessDate,
    });
  } else if (status.status === 'CLOSED') {
    await postJson(request, adminToken, adminQuery('/day/reopen'), {
      start: businessDate,
      end: businessDate,
    });
    await postJson(request, adminToken, '/day/continue', {
      start: businessDate,
      end: businessDate,
    });
  }
  status = await getDayStatus(request, adminToken);
  expect(status.status, 'business day should be OPEN').toBe('OPEN');
  return status;
}

export async function purchaseAdmin(
  request: APIRequestContext,
  adminToken: string,
  itemId: string,
  qty: number,
  unitCost: number,
  options: {
    purchaseDate?: string;
    serialNumbers?: string[];
    supplierId?: string;
    referenceNo?: string;
  } = {},
): Promise<{ purchaseId: string; lineId: string; version: number; referenceNo: string }> {
  const referenceNo = options.referenceNo ?? `E2E-PO-${tag()}`;
  const purchaseDate =
    options.purchaseDate ?? (await getDayStatus(request, adminToken)).business_date;
  const line: Record<string, unknown> = {
    item_id: itemId,
    quantity: String(qty),
    unit_cost: String(unitCost),
  };
  if (options.serialNumbers) line.serial_numbers = options.serialNumbers;
  const body: Record<string, unknown> = {
    purchase_date: purchaseDate,
    reference_no: referenceNo,
    idempotency_key: uuid(),
    lines: [line],
  };
  if (options.supplierId) body.supplier_id = options.supplierId;
  const created = await postJson(request, adminToken, '/purchases', body);
  const detail = await getJson(request, adminToken, `/purchases/${created.purchase_id}`);
  return {
    purchaseId: created.purchase_id,
    lineId: detail.lines[0].purchase_line_id,
    version: detail.lines[0].version,
    referenceNo,
  };
}

export async function sellItem(
  request: APIRequestContext,
  token: string,
  itemId: string,
  unitPrice: number | string,
  qty: number | string = 1,
  extra: Record<string, unknown> = {},
): Promise<any> {
  const total = (Number(unitPrice) * Number(qty)).toFixed(2);
  return createSale(request, token, {
    lines: [{ item_id: itemId, quantity: String(qty), unit_price: String(unitPrice) }],
    payments: [{ method: 'CASH', amount: total }],
    ...extra,
  });
}

export async function createSale(
  request: APIRequestContext,
  token: string,
  body: Record<string, unknown>,
): Promise<any> {
  return postJson(request, token, '/sales', {
    document_type: 'NO_PRINT',
    idempotency_key: uuid(),
    ...body,
  });
}

export async function getSale(
  request: APIRequestContext,
  token: string,
  saleId: string,
): Promise<any> {
  return getJson(request, token, `/sales/${saleId}`);
}

export async function getStock(
  request: APIRequestContext,
  token: string,
  item: { item_id: string; item_code: string },
): Promise<number> {
  const rows = await getJson<any[]>(request, token, '/inventory/items/search', {
    q: item.item_code,
  });
  const row = rows.find((entry) => String(entry.item_id) === String(item.item_id));
  if (!row) throw new Error(`Item ${item.item_code} not found in inventory search`);
  return Number(row.stock ?? 0);
}

export async function getClaim(
  request: APIRequestContext,
  token: string,
  claimId: string,
): Promise<any> {
  const rows = await getJson<any[]>(request, token, '/warranty/claims');
  const row = rows.find((entry) => String(entry.claim_id) === String(claimId));
  if (!row) throw new Error(`Warranty claim ${claimId} not found`);
  return row;
}

export async function getRepair(
  request: APIRequestContext,
  token: string,
  repairId: string,
): Promise<any> {
  return getJson(request, token, `/repairs/${repairId}`);
}

export async function createRepair(
  request: APIRequestContext,
  token: string,
  extra: Record<string, unknown> = {},
): Promise<any> {
  return postJson(request, token, '/repairs', {
    device_brand: 'E2E Brand',
    model: 'E2E Model',
    customer_name: 'E2E Customer',
    contact_no: '0771234567',
    reported_fault: 'E2E fault',
    estimated_amount: '5000',
    idempotency_key: uuid(),
    ...extra,
  });
}

export async function reportsCostToday(
  request: APIRequestContext,
  adminToken: string,
): Promise<number> {
  const today = (await getDayStatus(request, adminToken)).business_date as string;
  const summary = await postJson(request, adminToken, '/reports/sales-summary', {
    start: today,
    end: today,
  });
  return Number(summary.cost_total ?? 0);
}

/** Log into the web UI as the given user and wait for the sidebar. */
export async function uiLogin(
  page: import('@playwright/test').Page,
  username: string,
  password: string,
): Promise<void> {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Login' })).toBeVisible();
  await page.getByPlaceholder('Enter username').fill(username);
  await page.getByPlaceholder('Enter password').fill(password);
  await page.getByRole('button', { name: 'Login' }).click();
  await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible({
    timeout: 20_000,
  });
}
