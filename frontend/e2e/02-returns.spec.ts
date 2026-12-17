import { expect, test } from '@playwright/test';
import {
  ADMIN_PASSWORD,
  CASHIER_PASSWORD,
  adminQuery,
  apiRequest,
  createCashier,
  createCatalog,
  createItem,
  ensureAdmin,
  ensureDayOpen,
  getDayStatus,
  getJson,
  getSale,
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

async function returnCashier(request: import('@playwright/test').APIRequestContext) {
  return createCashier(request, adminToken, { grant: ['RETURN_CREATE'] });
}

test('return with charge creates refund payable and refund payment moves the drawer', async ({ request }) => {
  const catalog = await createCatalog(request, adminToken);
  const item = await createItem(request, adminToken, catalog);
  await purchaseAdmin(request, adminToken, item.item_id, 5, 100);
  const cashier = await returnCashier(request);
  const sale = await sellItem(request, cashier.token, item.item_id, 1000);
  const lineId = (await getSale(request, cashier.token, sale.sale_id)).lines[0].sale_line_id;

  const expectedBeforeRefund = Number((await getDayStatus(request, adminToken)).expected_cash);
  const ret = await postJson(request, cashier.token, '/returns', {
    original_sale_id: sale.sale_id,
    lines: [{ sale_line_id: lineId, quantity: '1', condition: 'GOOD' }],
    return_charge: '200',
    reason: 'e2e return with charge',
    idempotency_key: uuid(),
  });
  expect(Number(ret.refund_total)).toBe(800);
  expect(Number(ret.return_charge)).toBe(200);

  const detail = await getJson(request, cashier.token, `/returns/${ret.return_id}`);
  expect(Number(detail.refund_total)).toBe(800);
  expect(Number(detail.paid_total)).toBe(0);
  expect(Number(detail.remaining_refund)).toBe(800);
  expect(detail.lines[0].condition).toBe('GOOD');

  const payment = await postJson(request, cashier.token, `/returns/${ret.return_id}/refund-payment`, {
    payment_method: 'CASH',
    amount: '800',
    idempotency_key: uuid(),
  });
  expect(Number(payment.amount)).toBe(800);
  const afterPayment = await getJson(request, cashier.token, `/returns/${ret.return_id}`);
  expect(Number(afterPayment.remaining_refund)).toBe(0);
  const payments = await getJson<any[]>(request, cashier.token, `/returns/${ret.return_id}/refund-payments`);
  expect(payments).toHaveLength(1);
  expect(payments[0].payment_method).toBe('CASH');
  expect(Number(payments[0].amount)).toBe(800);

  const expectedAfterRefund = Number((await getDayStatus(request, adminToken)).expected_cash);
  expect(expectedBeforeRefund - expectedAfterRefund).toBe(800);
});

test('duplicate/mixed/over-return lines are rejected and valid duplicates aggregate', async ({ request }) => {
  const catalog = await createCatalog(request, adminToken);
  const item = await createItem(request, adminToken, catalog);
  await purchaseAdmin(request, adminToken, item.item_id, 5, 100);
  const cashier = await returnCashier(request);
  const sale = await sellItem(request, cashier.token, item.item_id, 200, 2);
  const lineId = (await getSale(request, cashier.token, sale.sale_id)).lines[0].sale_line_id;
  const stockAfterSale = Number((await getJson<any[]>(request, adminToken, '/inventory/items/search', { q: item.item_code }))[0].stock);

  const postReturn = (lines: unknown[]) =>
    apiRequest(request, 'POST', '/returns', {
      token: cashier.token,
      data: {
        original_sale_id: sale.sale_id,
        lines,
        return_charge: '0',
        reason: 'e2e duplicate validation',
        idempotency_key: uuid(),
      },
    });

  const duplicateOver = await postReturn([
    { sale_line_id: lineId, quantity: '2', condition: 'GOOD' },
    { sale_line_id: lineId, quantity: '2', condition: 'GOOD' },
  ]);
  expect([400, 422]).toContain(duplicateOver.status());

  const singleOver = await postReturn([{ sale_line_id: lineId, quantity: '3', condition: 'GOOD' }]);
  expect(singleOver.status()).toBe(400);

  const mixed = await postReturn([
    { sale_line_id: lineId, quantity: '1', condition: 'GOOD' },
    { sale_line_id: lineId, quantity: '1', condition: 'DAMAGED' },
  ]);
  expect(mixed.status()).toBe(400);

  const aggregated = await postReturn([
    { sale_line_id: lineId, quantity: '1', condition: 'GOOD' },
    { sale_line_id: lineId, quantity: '1', condition: 'GOOD' },
  ]);
  // Use jsonOrThrow-style status check without failing on 4xx above.
  expect(aggregated.status()).toBe(200);
  const aggregatedBody = await aggregated.json();
  expect(Number(aggregatedBody.refund_total)).toBe(400);

  const stockAfterReturn = Number((await getJson<any[]>(request, adminToken, '/inventory/items/search', { q: item.item_code }))[0].stock);
  expect(stockAfterReturn).toBe(stockAfterSale + 2);

  const overReturnAgain = await postReturn([{ sale_line_id: lineId, quantity: '1', condition: 'GOOD' }]);
  expect(overReturnAgain.status()).toBe(400);
});

test('admin refund override requires admin role, reason, valid password, cap and is audited', async ({ request }) => {
  const catalog = await createCatalog(request, adminToken);
  const item = await createItem(request, adminToken, catalog);
  await purchaseAdmin(request, adminToken, item.item_id, 4, 100);
  const cashier = await returnCashier(request);
  const sale = await sellItem(request, cashier.token, item.item_id, 200, 2);
  const lineId = (await getSale(request, cashier.token, sale.sale_id)).lines[0].sale_line_id;

  const base = {
    original_sale_id: sale.sale_id,
    lines: [{ sale_line_id: lineId, quantity: '1', condition: 'GOOD', refund_amount: '50' }],
    return_charge: '0',
    idempotency_key: uuid(),
  };

  const cashierOverride = await apiRequest(request, 'POST', '/returns', {
    token: cashier.token,
    data: {
      ...base,
      idempotency_key: uuid(),
      reason: 'cashier override',
      admin_override: true,
      admin_password: CASHIER_PASSWORD,
    },
  });
  expect(cashierOverride.status()).toBe(403);

  const missingReason = await apiRequest(request, 'POST', '/returns', {
    token: adminToken,
    data: { ...base, idempotency_key: uuid(), admin_override: true, admin_password: ADMIN_PASSWORD },
  });
  expect(missingReason.status()).toBe(400);

  const missingPassword = await apiRequest(request, 'POST', '/returns', {
    token: adminToken,
    data: { ...base, idempotency_key: uuid(), reason: 'custom refund', admin_override: true },
  });
  expect(missingPassword.status()).toBe(401);

  const wrongPassword = await apiRequest(request, 'POST', '/returns', {
    token: adminToken,
    data: { ...base, idempotency_key: uuid(), reason: 'custom refund', admin_override: true, admin_password: 'wrong' },
  });
  expect(wrongPassword.status()).toBe(401);

  const overCap = await apiRequest(request, 'POST', '/returns', {
    token: adminToken,
    data: {
      ...base,
      idempotency_key: uuid(),
      lines: [{ sale_line_id: lineId, quantity: '1', condition: 'GOOD', refund_amount: '500' }],
      reason: 'too much',
      admin_override: true,
      admin_password: ADMIN_PASSWORD,
    },
  });
  expect(overCap.status()).toBe(400);

  const ok = await postJson(request, adminToken, '/returns', {
    ...base,
    reason: 'goodwill partial refund',
    admin_override: true,
    admin_password: ADMIN_PASSWORD,
  });
  expect(Number(ok.refund_total)).toBe(50);

  const audit = await getJson<any[]>(request, adminToken, '/admin/audit');
  const row = audit.find(
    (entry) => entry.action_type === 'RETURN_ADMIN_OVERRIDE' && String(entry.entity_id) === String(ok.return_id),
  );
  expect(row, 'RETURN_ADMIN_OVERRIDE audit row').toBeTruthy();
  expect(row.reason).toContain('goodwill');
});

test('cashier return timestamp is server-authoritative, future rejected, admin backdate gated', async ({ request }) => {
  const catalog = await createCatalog(request, adminToken);
  const item = await createItem(request, adminToken, catalog);
  await purchaseAdmin(request, adminToken, item.item_id, 6, 100);
  const cashier = await returnCashier(request);
  const sale = await sellItem(request, cashier.token, item.item_id, 200, 2);
  const lineId = (await getSale(request, cashier.token, sale.sale_id)).lines[0].sale_line_id;

  const past = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
  const future = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);

  const cashierReturn = await postJson(request, cashier.token, '/returns', {
    original_sale_id: sale.sale_id,
    lines: [{ sale_line_id: lineId, quantity: '1', condition: 'GOOD' }],
    return_charge: '0',
    return_datetime: past.toISOString(),
    idempotency_key: uuid(),
  });
  const detail = await getJson(request, cashier.token, `/returns/${cashierReturn.return_id}`);
  const stamped = Date.parse(detail.return_datetime);
  expect(Math.abs(Date.now() - stamped), 'cashier timestamp ignored; server time used').toBeLessThan(120_000);

  const futureAttempt = await apiRequest(request, 'POST', '/returns', {
    token: cashier.token,
    data: {
      original_sale_id: sale.sale_id,
      lines: [{ sale_line_id: lineId, quantity: '1', condition: 'GOOD' }],
      return_charge: '0',
      return_datetime: future.toISOString(),
      idempotency_key: uuid(),
    },
  });
  expect(futureAttempt.status()).toBe(400);

  const adminBackdate = await postJson(request, adminToken, adminQuery('/returns'), {
    original_sale_id: sale.sale_id,
    lines: [{ sale_line_id: lineId, quantity: '1', condition: 'GOOD' }],
    return_charge: '0',
    return_datetime: past.toISOString(),
    admin_override: true,
    reason: 'backdated invoice',
    idempotency_key: uuid(),
  });
  const backdated = await getJson(request, adminToken, `/returns/${adminBackdate.return_id}`);
  expect(Math.abs(Date.parse(backdated.return_datetime) - past.getTime())).toBeLessThan(5_000);
});
