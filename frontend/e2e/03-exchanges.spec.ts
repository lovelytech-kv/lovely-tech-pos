import { expect, test } from '@playwright/test';
import {
  apiRequest,
  createCashier,
  createCatalog,
  createItem,
  ensureAdmin,
  ensureDayOpen,
  getJson,
  getSale,
  getStock,
  postJson,
  purchaseAdmin,
  sellItem,
  uuid,
} from './support';

let adminToken: string;

test.beforeEach(async ({ request }) => {
  adminToken = await ensureAdmin(request);
  await ensureDayOpen(request, adminToken);
});

async function setupSale(request: import('@playwright/test').APIRequestContext) {
  const catalog = await createCatalog(request, adminToken);
  const item = await createItem(request, adminToken, catalog);
  await purchaseAdmin(request, adminToken, item.item_id, 10, 100);
  const cashier = await createCashier(request, adminToken, { grant: ['RETURN_CREATE'] });
  const sale = await sellItem(request, cashier.token, item.item_id, 1000);
  const lineId = (await getSale(request, cashier.token, sale.sale_id)).lines[0].sale_line_id;
  return { item, cashier, sale, lineId };
}

test('exchange process atomically creates return + replacement sale + link and blocks double link', async ({ request }) => {
  const { item, cashier, sale, lineId } = await setupSale(request);
  const stockBeforeExchange = await getStock(request, adminToken, item);

  const result = await postJson(request, cashier.token, '/exchanges/process', {
    original_sale_id: sale.sale_id,
    return_lines: [{ sale_line_id: lineId, quantity: '1', condition: 'GOOD' }],
    new_lines: [{ item_id: item.item_id, quantity: '1', unit_price: '1500', discount: '0' }],
    payment_method: 'CASH',
    reason: 'e2e atomic exchange',
    idempotency_key: uuid(),
  });
  expect(result.exchange_id).toBeTruthy();
  expect(result.return_id).toBeTruthy();
  expect(result.sale_id).toBeTruthy();
  expect(Number(result.return_value)).toBe(1000);
  expect(Number(result.new_sale_total)).toBe(1500);
  expect(Number(result.difference_amount)).toBe(500);

  const replacementSale = await getSale(request, adminToken, result.sale_id);
  expect(replacementSale.lines).toHaveLength(1);
  expect(Number(replacementSale.lines[0].final_total)).toBe(1500);
  const ret = await getJson(request, cashier.token, `/returns/${result.return_id}`);
  expect(String(ret.original_sale_id)).toBe(String(sale.sale_id));
  expect(Number(ret.refund_total)).toBe(1000);
  expect(await getStock(request, adminToken, item)).toBe(stockBeforeExchange);

  const anotherSale = await sellItem(request, adminToken, item.item_id, 1500);
  const doubleLink = await apiRequest(request, 'POST', '/returns/exchange', {
    token: adminToken,
    data: { return_id: result.return_id, replacement_sale_id: anotherSale.sale_id },
  });
  expect(doubleLink.status(), 'return already linked to a replacement sale').toBe(400);

  const exchanges = await getJson<any[]>(request, adminToken, '/exchanges');
  expect(exchanges.some((entry) => String(entry.exchange_id) === String(result.exchange_id))).toBe(true);
});

test('split-payment exchange creates both payment rows and failed split rolls back atomically', async ({ request }) => {
  const { item, cashier, sale, lineId } = await setupSale(request);
  const stockAfterSale = await getStock(request, adminToken, item);

  const split = await postJson(request, cashier.token, '/exchanges/process', {
    original_sale_id: sale.sale_id,
    return_lines: [{ sale_line_id: lineId, quantity: '1', condition: 'GOOD' }],
    new_lines: [{ item_id: item.item_id, quantity: '1', unit_price: '1500', discount: '0' }],
    payment_method: 'CASH',
    payments: [
      { method: 'CASH', amount: '500' },
      { method: 'CARD', amount: '1000' },
    ],
    reason: 'e2e split exchange',
    idempotency_key: uuid(),
  });
  expect(Number(split.difference_amount)).toBe(500);
  expect(Number(split.new_sale_total)).toBe(1500);
  expect(Number(split.return_value)).toBe(1000);
  expect(await getStock(request, adminToken, item)).toBe(stockAfterSale);

  // Second sale for the failed-split rollback check.
  const saleB = await sellItem(request, cashier.token, item.item_id, 1000);
  const lineB = (await getSale(request, cashier.token, saleB.sale_id)).lines[0].sale_line_id;
  const stockAfterSaleB = await getStock(request, adminToken, item);
  const failed = await apiRequest(request, 'POST', '/exchanges/process', {
    token: cashier.token,
    data: {
      original_sale_id: saleB.sale_id,
      return_lines: [{ sale_line_id: lineB, quantity: '1', condition: 'GOOD' }],
      new_lines: [{ item_id: item.item_id, quantity: '1', unit_price: '1500', discount: '0' }],
      payment_method: 'CASH',
      payments: [
        { method: 'CASH', amount: '500' },
        { method: 'CARD', amount: '100' },
      ],
      reason: 'e2e failed split exchange',
      idempotency_key: uuid(),
    },
  });
  expect(failed.status(), 'split total does not cover replacement sale').toBe(400);
  expect(await getStock(request, adminToken, item), 'failed exchange must not change stock').toBe(stockAfterSaleB);

  // Nothing from the failed exchange was left behind: the original line is still fully returnable.
  const normalReturn = await apiRequest(request, 'POST', '/returns', {
    token: cashier.token,
    data: {
      original_sale_id: saleB.sale_id,
      lines: [{ sale_line_id: lineB, quantity: '1', condition: 'GOOD' }],
      return_charge: '0',
      reason: 'proves rollback',
      idempotency_key: uuid(),
    },
  });
  expect(normalReturn.status()).toBe(200);
  expect(await getStock(request, adminToken, item)).toBe(stockAfterSaleB + 1);
});

test('exchange idempotency replays/conflicts and timestamps stay server authoritative', async ({ request }) => {
  const { item, cashier, sale, lineId } = await setupSale(request);
  const key = uuid();
  const body = {
    original_sale_id: sale.sale_id,
    return_lines: [{ sale_line_id: lineId, quantity: '1', condition: 'GOOD' }],
    new_lines: [{ item_id: item.item_id, quantity: '1', unit_price: '1500', discount: '0' }],
    payment_method: 'CASH',
    reason: 'e2e idempotent exchange',
    idempotency_key: key,
  };
  const past = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
  const future = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString();

  const futureAttempt = await apiRequest(request, 'POST', '/exchanges/process', {
    token: cashier.token,
    data: { ...body, idempotency_key: uuid(), exchange_datetime: future },
  });
  expect(futureAttempt.status()).toBe(400);

  const first = await postJson(request, cashier.token, '/exchanges/process', {
    ...body,
    exchange_datetime: past,
    sale_datetime: past,
  });
  const replacement = await getSale(request, adminToken, first.sale_id);
  expect(Math.abs(Date.now() - Date.parse(replacement.sale_datetime))).toBeLessThan(120_000);

  const replay = await postJson(request, cashier.token, '/exchanges/process', {
    ...body,
    exchange_datetime: past,
    sale_datetime: past,
  });
  expect(String(replay.exchange_id)).toBe(String(first.exchange_id));
  expect(String(replay.return_id)).toBe(String(first.return_id));
  expect(String(replay.sale_id)).toBe(String(first.sale_id));

  const conflict = await apiRequest(request, 'POST', '/exchanges/process', {
    token: cashier.token,
    data: {
      ...body,
      reason: 'different exchange payload',
      new_lines: [{ item_id: item.item_id, quantity: '1', unit_price: '1600', discount: '0' }],
    },
  });
  expect(conflict.status()).toBe(409);
  expect((await conflict.text()).toLowerCase()).toContain('different exchange');
});
