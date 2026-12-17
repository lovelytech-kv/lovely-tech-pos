import { expect, test } from '@playwright/test';
import {
  ADMIN_PASSWORD,
  adminQuery,
  apiRequest,
  createCashier,
  createCatalog,
  createItem,
  createRepair,
  ensureAdmin,
  ensureDayOpen,
  getJson,
  getRepair,
  getStock,
  postJson,
  purchaseAdmin,
  uuid,
} from './support';

let adminToken: string;

test.beforeEach(async ({ request }) => {
  adminToken = await ensureAdmin(request);
  await ensureDayOpen(request, adminToken);
});

async function repairPartItem(request: import('@playwright/test').APIRequestContext) {
  const catalog = await createCatalog(request, adminToken);
  const item = await createItem(request, adminToken, catalog, {
    item_kind: 'REPAIR',
    tracking_method: 'QUANTITY_FIFO',
  });
  return item;
}

test('cashier repair detail hides fifo_cost; outstanding blocks cashier delivery; admin can deliver', async ({ request }) => {
  const item = await repairPartItem(request);
  await purchaseAdmin(request, adminToken, item.item_id, 5, 1500);
  const cashier = await createCashier(request, adminToken);
  const created = await createRepair(request, cashier.token);
  const repairId = created.repair_id;

  const missingVersion = await apiRequest(request, 'POST', `/repairs/${repairId}/status`, {
    token: cashier.token,
    data: { status: 'CHECKING' },
  });
  expect(missingVersion.status()).toBe(409);

  const partAdded = await postJson(request, cashier.token, `/repairs/${repairId}/part`, {
    item_id: item.item_id,
    quantity: '1',
    charge_amount: '4000',
  });
  expect(partAdded.fifo_cost).toBeNull();

  const cashierDetail = await getRepair(request, cashier.token, repairId);
  expect(cashierDetail.parts).toHaveLength(1);
  expect(cashierDetail.parts[0].fifo_cost).toBeNull();
  const adminDetail = await getRepair(request, adminToken, repairId);
  expect(Number(adminDetail.parts[0].fifo_cost)).toBe(1500);

  await postJson(request, cashier.token, `/repairs/${repairId}/finalize`, {
    version: adminDetail.version,
    final_amount: '5000',
    labour_amount: '1000',
  });
  for (const [method, amount] of [
    ['CASH', '2000'],
    ['CARD', '1000'],
  ] as const) {
    await postJson(request, cashier.token, `/repairs/${repairId}/payment`, {
      method,
      amount,
      idempotency_key: uuid(),
    });
  }

  for (const status of ['CHECKING', 'REPAIRING', 'READY']) {
    const current = await getRepair(request, cashier.token, repairId);
    if (current.status === status) continue;
    await postJson(request, cashier.token, `/repairs/${repairId}/status`, {
      status,
      version: current.version,
    });
  }
  const ready = await getRepair(request, cashier.token, repairId);
  expect(ready.status).toBe('READY');

  const cashierDeliver = await apiRequest(
    request,
    'POST',
    `/repairs/${repairId}/deliver?version=${ready.version}`,
    { token: cashier.token, data: {} },
  );
  expect(cashierDeliver.status(), 'outstanding balance blocks cashier delivery').toBe(400);

  const adminDeliver = await postJson(
    request,
    adminToken,
    `/repairs/${repairId}/deliver?version=${ready.version}`,
    {},
  );
  expect(adminDeliver.status).toBe('DELIVERED');

  const delivered = await getRepair(request, adminToken, repairId);
  const stockBefore = await getStock(request, adminToken, item);
  const addAfterDelivered = await apiRequest(request, 'POST', `/repairs/${repairId}/part`, {
    token: adminToken,
    data: { item_id: item.item_id, quantity: '1', charge_amount: '1000' },
  });
  expect([400, 409]).toContain(addAfterDelivered.status());
  const finalizeAfterDelivered = await apiRequest(request, 'POST', `/repairs/${repairId}/finalize`, {
    token: adminToken,
    data: { version: delivered.version, final_amount: '5500', labour_amount: '1000' },
  });
  expect([400, 409]).toContain(finalizeAfterDelivered.status());
  const removeAfterDelivered = await apiRequest(
    request,
    'POST',
    `/repairs/${repairId}/part/${delivered.parts[0].id}/remove`,
    {
      token: adminToken,
      data: { condition: 'GOOD', reason: 'should be blocked' },
    },
  );
  expect([400, 409]).toContain(removeAfterDelivered.status());
  expect(await getStock(request, adminToken, item)).toBe(stockBefore);
});

test('repair part removal: GOOD restores FIFO stock, DAMAGED never returns and damage review needs reauth', async ({ request }) => {
  const item = await repairPartItem(request);
  await purchaseAdmin(request, adminToken, item.item_id, 5, 800);
  const cashier = await createCashier(request, adminToken);
  const created = await createRepair(request, cashier.token);
  const repairId = created.repair_id;

  await postJson(request, cashier.token, `/repairs/${repairId}/part`, {
    item_id: item.item_id,
    quantity: '1',
    charge_amount: '1500',
  });
  await postJson(request, cashier.token, `/repairs/${repairId}/part`, {
    item_id: item.item_id,
    quantity: '1',
    charge_amount: '1500',
  });
  expect(await getStock(request, adminToken, item)).toBe(3);
  const detail = await getRepair(request, cashier.token, repairId);
  expect(detail.parts).toHaveLength(2);
  expect(detail.parts[0].fifo_cost).toBeNull();
  const goodPartId = detail.parts[0].id;
  const damagedPartId = detail.parts[1].id;

  const removedGood = await postJson(
    request,
    cashier.token,
    `/repairs/${repairId}/part/${goodPartId}/remove`,
    { condition: 'GOOD', reason: 'wrong part' },
  );
  expect(removedGood.status).toBe('RETURNED');
  expect(await getStock(request, adminToken, item)).toBe(4);

  const removedDamaged = await postJson(
    request,
    cashier.token,
    `/repairs/${repairId}/part/${damagedPartId}/remove`,
    { condition: 'DAMAGED', reason: 'burnt during removal' },
  );
  expect(removedDamaged.status).toBe('DAMAGED_REVIEW');
  expect(await getStock(request, adminToken, item), 'damaged part never returns to sellable stock').toBe(4);

  const noPermission = await apiRequest(
    request,
    'POST',
    `/repairs/${repairId}/part/${damagedPartId}/damage-review`,
    {
      token: cashier.token,
      data: { approve: true, version: 1 },
    },
  );
  expect(noPermission.status()).toBe(403);

  const noReauth = await apiRequest(
    request,
    'POST',
    `/repairs/${repairId}/part/${damagedPartId}/damage-review`,
    {
      token: adminToken,
      data: { approve: true, version: 1 },
    },
  );
  expect(noReauth.status()).toBe(401);

  const missingVersion = await apiRequest(
    request,
    'POST',
    adminQuery(`/repairs/${repairId}/part/${damagedPartId}/damage-review`),
    {
      token: adminToken,
      data: { approve: true },
    },
  );
  expect(missingVersion.status()).toBe(400);

  const approved = await postJson(
    request,
    adminToken,
    adminQuery(`/repairs/${repairId}/part/${damagedPartId}/damage-review`),
    { approve: true, version: 1 },
  );
  expect(approved.review_status).toBe('APPROVED');
  expect(approved.status).toBe('DAMAGED');
  expect(await getStock(request, adminToken, item)).toBe(4);
});

test('cancel returns unused parts, blocks new payment/finalize, and admin can reverse an advance', async ({ request }) => {
  const item = await repairPartItem(request);
  await purchaseAdmin(request, adminToken, item.item_id, 3, 500);
  const cashier = await createCashier(request, adminToken);
  const created = await createRepair(request, cashier.token);
  const repairId = created.repair_id;

  await postJson(request, cashier.token, `/repairs/${repairId}/part`, {
    item_id: item.item_id,
    quantity: '1',
    charge_amount: '900',
  });
  expect(await getStock(request, adminToken, item)).toBe(2);
  const payment = await postJson(request, cashier.token, `/repairs/${repairId}/payment`, {
    method: 'CASH',
    amount: '1500',
    idempotency_key: uuid(),
  });

  const detail = await getRepair(request, cashier.token, repairId);
  const cancelled = await postJson(request, cashier.token, `/repairs/${repairId}/cancel`, {
    version: detail.version,
    reason: 'customer left',
  });
  expect(cancelled.status).toBe('CANCELLED');
  expect(await getStock(request, adminToken, item), 'unused part returned to stock').toBe(3);

  const newPayment = await apiRequest(request, 'POST', `/repairs/${repairId}/payment`, {
    token: cashier.token,
    data: { method: 'CASH', amount: '100', idempotency_key: uuid() },
  });
  expect([400, 409]).toContain(newPayment.status());

  const cancelledDetail = await getRepair(request, cashier.token, repairId);
  const blockedFinalize = await apiRequest(request, 'POST', `/repairs/${repairId}/finalize`, {
    token: adminToken,
    data: { version: cancelledDetail.version, final_amount: '1000', labour_amount: '1000' },
  });
  expect([400, 409]).toContain(blockedFinalize.status());

  const reverseUrl = `/repairs/${repairId}/payments/${payment.payment_id}/reverse`;
  const cashierReverse = await apiRequest(
    request,
    'POST',
    `${reverseUrl}?reason=${encodeURIComponent('refund advance')}&admin_password=${encodeURIComponent(ADMIN_PASSWORD)}`,
    { token: cashier.token, data: {} },
  );
  expect(cashierReverse.status()).toBe(403);

  const wrongPassword = await apiRequest(
    request,
    'POST',
    `${reverseUrl}?reason=${encodeURIComponent('refund advance')}&admin_password=wrong`,
    { token: adminToken, data: {} },
  );
  expect(wrongPassword.status()).toBe(401);

  const blankReason = await apiRequest(
    request,
    'POST',
    `${reverseUrl}?reason=${encodeURIComponent('  ')}&admin_password=${encodeURIComponent(ADMIN_PASSWORD)}`,
    { token: adminToken, data: {} },
  );
  expect(blankReason.status()).toBe(400);

  const reversed = await postJson(
    request,
    adminToken,
    `${reverseUrl}?reason=${encodeURIComponent('refund advance')}&admin_password=${encodeURIComponent(ADMIN_PASSWORD)}`,
    {},
  );
  expect(Number(reversed.amount)).toBe(-1500);
  expect(reversed.payment_type).toBe('REVERSAL');

  const afterReverse = await getRepair(request, cashier.token, repairId);
  const types = afterReverse.payments.map((row: any) => row.payment_type).sort();
  expect(types).toEqual(['RECEIPT', 'REVERSAL']);

  const doubleReverse = await apiRequest(
    request,
    'POST',
    `${reverseUrl}?reason=${encodeURIComponent('again')}&admin_password=${encodeURIComponent(ADMIN_PASSWORD)}`,
    { token: adminToken, data: {} },
  );
  expect(doubleReverse.status()).toBe(400);

  const history = await getJson<any[]>(request, adminToken, '/admin/audit');
  expect(history.some((row) => row.action_type === 'REPAIR_PAYMENT_REVERSED')).toBe(true);
});
