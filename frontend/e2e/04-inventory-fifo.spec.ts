import { expect, test } from '@playwright/test';
import {
  adminQuery,
  apiRequest,
  createCashier,
  createCatalog,
  createItem,
  ensureAdmin,
  ensureDayOpen,
  getDayStatus,
  getJson,
  getStock,
  postJson,
  purchaseAdmin,
  reportsCostToday,
  sellItem,
  tag,
} from './support';

let adminToken: string;

test.beforeEach(async ({ request }) => {
  adminToken = await ensureAdmin(request);
  await ensureDayOpen(request, adminToken);
});

function dateOffset(isoDate: string, days: number): string {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

test('multi-lot FIFO cost is exact and hidden from cashier responses', async ({ request }) => {
  const catalog = await createCatalog(request, adminToken);
  const item = await createItem(request, adminToken, catalog);
  await purchaseAdmin(request, adminToken, item.item_id, 10, 100);
  await purchaseAdmin(request, adminToken, item.item_id, 10, 120);

  const adminSale = await sellItem(request, adminToken, item.item_id, 200, 12);
  expect(Number(adminSale.total_cost), '10 @100 + 2 @120 = 1240').toBe(1240);

  const cashier = await createCashier(request, adminToken);
  const cashierSale = await sellItem(request, cashier.token, item.item_id, 200, 1);
  expect(cashierSale.total_cost).toBeNull();

  const search = await apiRequest(request, 'GET', '/inventory/items/search', {
    token: cashier.token,
    params: { q: item.item_code },
  });
  expect(search.status()).toBe(200);
  const searchText = (await search.text()).toLowerCase();
  expect(searchText).not.toMatch(/cost|supplier|profit/);
});

test('cashier purchase list/detail hide supplier and cost; admin sees both', async ({ request }) => {
  const catalog = await createCatalog(request, adminToken);
  const item = await createItem(request, adminToken, catalog);
  const supplier = await postJson(request, adminToken, '/admin/suppliers', {
    name: `E2E Supplier ${tag()}`,
  });
  const purchase = await purchaseAdmin(request, adminToken, item.item_id, 1, 100, {
    supplierId: supplier.supplier_id,
  });
  const cashier = await createCashier(request, adminToken);

  const cashierDetail = await getJson(request, cashier.token, `/purchases/${purchase.purchaseId}`);
  expect(cashierDetail.supplier_id).toBeNull();
  expect(cashierDetail.supplier_name).toBeNull();
  expect(cashierDetail.total_cost).toBeNull();
  expect(cashierDetail.lines[0].unit_cost).toBeNull();
  expect(cashierDetail.lines[0].line_total).toBeNull();

  const cashierList = await getJson<any[]>(request, cashier.token, '/purchases', {
    q: purchase.referenceNo,
  });
  const cashierRow = cashierList.find((row) => String(row.purchase_id) === String(purchase.purchaseId));
  expect(cashierRow, 'purchase in cashier list').toBeTruthy();
  expect(cashierRow.supplier_id).toBeNull();
  expect(cashierRow.supplier_name).toBeNull();
  expect(cashierRow.total_cost).toBeNull();

  const adminDetail = await getJson(request, adminToken, `/purchases/${purchase.purchaseId}`);
  expect(String(adminDetail.supplier_id)).toBe(String(supplier.supplier_id));
  expect(adminDetail.supplier_name).toBe(supplier.name);
  expect(Number(adminDetail.total_cost)).toBe(100);
  expect(Number(adminDetail.lines[0].unit_cost)).toBe(100);

  const historyDenied = await apiRequest(request, 'GET', '/purchases/history', { token: cashier.token });
  expect(historyDenied.status()).toBe(403);
});

test('purchase cost correction recalculates sale cost in reports', async ({ request }) => {
  const catalog = await createCatalog(request, adminToken);
  const item = await createItem(request, adminToken, catalog);
  const purchase = await purchaseAdmin(request, adminToken, item.item_id, 5, 100);
  const sale = await sellItem(request, adminToken, item.item_id, 300, 2);
  expect(Number(sale.total_cost)).toBe(200);
  const costBefore = await reportsCostToday(request, adminToken);

  const history = await getJson<any[]>(request, adminToken, '/purchases/history');
  const line = history.find((row) => String(row.purchase_line_id) === String(purchase.lineId));
  expect(line, 'purchase line in admin history').toBeTruthy();
  const corrected = await postJson(request, adminToken, adminQuery('/purchases/correct-cost'), {
    purchase_line_id: purchase.lineId,
    version: line.version,
    unit_cost: '150',
    reason: 'supplier invoice correction',
  });
  expect(Number(corrected.new_cost)).toBe(150);
  expect(corrected.status).toBe('RECALCULATED');

  const costAfter = await reportsCostToday(request, adminToken);
  expect(costAfter - costBefore, '2 units x (150 - 100)').toBe(100);
  // GET /sales/{id} is a document view; the recalculated cost is reported from the ledger.
  void sale;
});

test('purchase date correction replays FIFO and updates the existing sale cost', async ({ request }) => {
  const today = (await getDayStatus(request, adminToken)).business_date;
  const catalog = await createCatalog(request, adminToken);
  const item = await createItem(request, adminToken, catalog);
  const lotA = await purchaseAdmin(request, adminToken, item.item_id, 1, 100, {
    purchaseDate: dateOffset(today, -3),
  });
  await purchaseAdmin(request, adminToken, item.item_id, 1, 300, {
    purchaseDate: dateOffset(today, -2),
  });
  const sale = await sellItem(request, adminToken, item.item_id, 500, 1);
  expect(Number(sale.total_cost)).toBe(100);
  const costBefore = await reportsCostToday(request, adminToken);

  const corrected = await postJson(request, adminToken, adminQuery('/purchases/correct-date'), {
    purchase_line_id: lotA.lineId,
    version: lotA.version,
    line_date: dateOffset(today, -1),
    reason: 'invoice date correction',
  });
  expect(corrected.status).toBe('CORRECTED');
  expect(corrected.new_date).toBe(dateOffset(today, -1));

  const costAfter = await reportsCostToday(request, adminToken);
  expect(costAfter - costBefore, 'existing sale replays onto the older 300 lot').toBe(200);
});

test('negative stock sale is flagged and reconciled by a later purchase', async ({ request }) => {
  const catalog = await createCatalog(request, adminToken);
  const item = await createItem(request, adminToken, catalog);
  const sale = await sellItem(request, adminToken, item.item_id, 500, 2);
  expect(sale.negative_stock).toBe(true);
  const costBefore = await reportsCostToday(request, adminToken);

  await purchaseAdmin(request, adminToken, item.item_id, 5, 120);
  const costAfter = await reportsCostToday(request, adminToken);
  expect(costAfter - costBefore, '2 x 120 backfilled onto the earlier sale').toBe(240);
  expect(await getStock(request, adminToken, item)).toBe(3);
});
