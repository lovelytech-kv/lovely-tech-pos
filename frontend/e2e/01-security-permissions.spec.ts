import { expect, test } from '@playwright/test';
import {
  ADMIN_PASSWORD,
  adminQuery,
  apiRequest,
  createCashier,
  createCatalog,
  createItem,
  ensureAdmin,
  ensureDayOpen,
  getDayStatus,
  getJson,
  login,
  postJson,
  purchaseAdmin,
  putJson,
  sellItem,
  tag,
  uuid,
} from './support';

let adminToken: string;

test.beforeEach(async ({ request }) => {
  adminToken = await ensureAdmin(request);
  await ensureDayOpen(request, adminToken);
});

test('cashier is blocked from admin-only endpoints; admin report includes cost/profit', async ({ request }) => {
  const catalog = await createCatalog(request, adminToken);
  const item = await createItem(request, adminToken, catalog);
  const supplier = await postJson(request, adminToken, '/admin/suppliers', {
    name: `E2E Supplier ${tag()}`,
  });
  await purchaseAdmin(request, adminToken, item.item_id, 2, 100, {
    supplierId: supplier.supplier_id,
  });
  const cashier = await createCashier(request, adminToken);

  const adminOnlyPaths = [
    '/purchases/history',
    '/purchases/pending-costs',
    '/backup/points',
    '/admin/audit',
    '/admin/pending-expenses',
    '/admin/roles',
    '/admin/permissions',
  ];
  for (const path of adminOnlyPaths) {
    const denied = await apiRequest(request, 'GET', path, { token: cashier.token });
    expect(denied.status(), `cashier GET ${path}`).toBe(403);
    const allowed = await apiRequest(request, 'GET', path, { token: adminToken });
    expect(allowed.status(), `admin GET ${path}`).toBe(200);
  }

  const today = (await getDayStatus(request, adminToken)).business_date;
  const cashierReport = await postJson(request, cashier.token, '/reports/sales-summary', {
    start: today,
    end: today,
  });
  for (const field of ['gross_profit', 'cost_total', 'net_profit', 'return_charge_total']) {
    expect(cashierReport[field], `cashier report ${field}`).toBeNull();
  }
  const adminReport = await postJson(request, adminToken, '/reports/sales-summary', {
    start: today,
    end: today,
  });
  expect(adminReport.cost_total).not.toBeNull();
  expect(adminReport.gross_profit).not.toBeNull();

  const deniedItem = await apiRequest(request, 'POST', '/items', {
    token: cashier.token,
    data: {
      description: `E2E Cashier Item ${tag()}`,
      category_id: catalog.categoryId,
      item_type_id: catalog.itemTypeId,
    },
  });
  expect(deniedItem.status(), 'cashier cannot create item master records').toBe(403);
});

test('per-user permission override replaces role defaults and reset restores them', async ({ request }) => {
  const cashier = await createCashier(request, adminToken, { override: ['STOCK_VIEW'] });
  const mine = await getJson<any[]>(request, cashier.token, '/permissions/mine');
  expect(mine.map((row) => row.code)).toEqual(['STOCK_VIEW']);

  const catalog = await createCatalog(request, adminToken);
  const item = await createItem(request, adminToken, catalog);
  const deniedSale = await apiRequest(request, 'POST', '/sales', {
    token: cashier.token,
    data: {
      lines: [{ item_id: item.item_id, quantity: '1', unit_price: '100' }],
      payments: [{ method: 'CASH', amount: '100' }],
      idempotency_key: uuid(),
    },
  });
  expect(deniedSale.status(), 'complete override removes SALE_CREATE from role defaults').toBe(403);

  const users = await getJson<any[]>(request, adminToken, '/admin/users');
  const current = users.find((row) => String(row.user_id) === String(cashier.userId));
  expect(current, 'created cashier in user list').toBeTruthy();
  await putJson(request, adminToken, adminQuery(`/admin/users/${cashier.userId}/permissions`), {
    version: current.version,
    override_permissions: null,
  });
  // Chunk 13a — permission edits invalidate active sessions; sign in again.
  const oldSession = await apiRequest(request, 'GET', '/permissions/mine', { token: cashier.token });
  expect(oldSession.status()).toBe(401);
  const refreshedToken = await login(request, cashier.username, cashier.password);
  const restored = await getJson<any[]>(request, refreshedToken, '/permissions/mine');
  expect(restored.map((row) => row.code)).toContain('SALE_CREATE');
});

test('returns and exchanges require RETURN_CREATE; cashier sale visibility is scoped', async ({ request }) => {
  const catalog = await createCatalog(request, adminToken);
  const item = await createItem(request, adminToken, catalog);
  await purchaseAdmin(request, adminToken, item.item_id, 4, 100);
  const adminSale = await sellItem(request, adminToken, item.item_id, 500);
  const adminLine = (await getJson(request, adminToken, `/sales/${adminSale.sale_id}`)).lines[0];

  const plainCashier = await createCashier(request, adminToken);
  const returnBody = {
    original_sale_id: adminSale.sale_id,
    lines: [{ sale_line_id: adminLine.sale_line_id, quantity: '1', condition: 'GOOD' }],
    return_charge: '0',
    idempotency_key: uuid(),
  };
  expect((await apiRequest(request, 'POST', '/returns', { token: plainCashier.token, data: returnBody })).status()).toBe(403);
  expect(
    (
      await apiRequest(request, 'POST', '/exchanges/process', {
        token: plainCashier.token,
        data: {
          original_sale_id: adminSale.sale_id,
          return_lines: [{ sale_line_id: adminLine.sale_line_id, quantity: '1', condition: 'GOOD' }],
          new_lines: [{ item_id: item.item_id, quantity: '1', unit_price: '500' }],
          reason: 'blocked exchange',
          idempotency_key: uuid(),
        },
      })
    ).status(),
  ).toBe(403);
  expect((await apiRequest(request, 'GET', '/exchanges', { token: plainCashier.token })).status()).toBe(403);
  expect(
    (
      await apiRequest(request, 'GET', '/sales/exchange-search', {
        token: plainCashier.token,
        params: { q: adminSale.invoice_no },
      })
    ).status(),
  ).toBe(403);

  const grantedCashier = await createCashier(request, adminToken, { grant: ['RETURN_CREATE'] });
  const ownSale = await sellItem(request, grantedCashier.token, item.item_id, 500);
  const searchOwn = await getJson<any[]>(request, grantedCashier.token, '/sales/exchange-search', {
    q: ownSale.invoice_no,
  });
  expect(searchOwn.some((row) => row.sale_id === ownSale.sale_id)).toBe(true);
  const searchAdminSale = await getJson<any[]>(request, grantedCashier.token, '/sales/exchange-search', {
    q: adminSale.invoice_no,
  });
  expect(searchAdminSale.some((row) => row.sale_id === adminSale.sale_id)).toBe(false);
  expect(
    (await apiRequest(request, 'GET', `/sales/${adminSale.sale_id}`, { token: grantedCashier.token })).status(),
    'cashier cannot read another cashier/admin sale',
  ).toBe(403);
  expect(
    (await apiRequest(request, 'GET', `/sales/${ownSale.sale_id}`, { token: grantedCashier.token })).status(),
  ).toBe(200);
  expect(
    (
      await apiRequest(request, 'POST', '/returns', {
        token: grantedCashier.token,
        data: {
          original_sale_id: ownSale.sale_id,
          lines: [
            {
              sale_line_id: (await getJson(request, grantedCashier.token, `/sales/${ownSale.sale_id}`)).lines[0]
                .sale_line_id,
              quantity: '1',
              condition: 'GOOD',
            },
          ],
          return_charge: '0',
          idempotency_key: uuid(),
        },
      })
    ).status(),
    'granted cashier can process a return on own sale',
  ).toBe(200);
});

test('admin reauthentication is required for protected admin mutations', async ({ request }) => {
  const missingPassword = await apiRequest(request, 'POST', '/admin/users', {
    token: adminToken,
    data: {
      username: `e2e_no_reauth_${tag()}`,
      password: 'E2eCashierPass#2026',
      display_name: 'No Reauth',
      role: 'CASHIER',
      must_change_password: false,
    },
  });
  expect(missingPassword.status(), 'user creation without admin_password').toBe(401);

  const wrongPassword = await apiRequest(request, 'POST', '/admin/users', {
    token: adminToken,
    params: { admin_password: 'definitely-wrong' },
    data: {
      username: `e2e_wrong_reauth_${tag()}`,
      password: 'E2eCashierPass#2026',
      display_name: 'Wrong Reauth',
      role: 'CASHIER',
      must_change_password: false,
    },
  });
  expect(wrongPassword.status(), 'user creation with wrong admin_password').toBe(401);
  expect(ADMIN_PASSWORD).not.toBe('definitely-wrong');
});
