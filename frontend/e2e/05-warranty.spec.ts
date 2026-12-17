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
  getClaim,
  getJson,
  getStock,
  postJson,
  purchaseAdmin,
  putJson,
  sellItem,
  uuid,
} from './support';

let adminToken: string;

test.beforeEach(async ({ request }) => {
  adminToken = await ensureAdmin(request);
  await ensureDayOpen(request, adminToken);
});

async function warrantySale(
  request: import('@playwright/test').APIRequestContext,
  options: { purchaseQty?: number; cost?: number; saleQty?: number; salePrice?: number } = {},
) {
  const catalog = await createCatalog(request, adminToken);
  const item = await createItem(request, adminToken, catalog);
  await purchaseAdmin(
    request,
    adminToken,
    item.item_id,
    options.purchaseQty ?? 2,
    options.cost ?? 1000,
  );
  await putJson(request, adminToken, `/items/${item.item_id}/warranty-default`, {
    warranty_type: 'MONTHS',
    duration_value: 6,
  });
  const sale = await sellItem(
    request,
    adminToken,
    item.item_id,
    options.salePrice ?? 1800,
    options.saleQty ?? 1,
  );
  expect(sale.warranty_ids.length).toBe(1);
  return { item, warrantyId: sale.warranty_ids[0] as string };
}

async function createClaimFor(
  request: import('@playwright/test').APIRequestContext,
  itemId: string,
  warrantyId: string,
  quantity = '1',
) {
  const claim = await postJson(request, adminToken, '/warranty/claims', {
    item_id: itemId,
    product_warranty_id: warrantyId,
    quantity,
    notes: 'e2e claim',
  });
  return claim.claim_id as string;
}

async function approveSupplier(request: import('@playwright/test').APIRequestContext, claimId: string) {
  const claim = await getClaim(request, adminToken, claimId);
  return postJson(request, adminToken, `/warranty/claims/${claimId}/supplier`, {
    supplier_process: 'SUPPLIER_WARRANTY_CLAIM',
    version: claim.version,
  });
}

test('claim item+warranty pairing is validated, duplicate open claim blocked, decisions admin-only', async ({ request }) => {
  const { item, warrantyId } = await warrantySale(request);
  const otherCatalog = await createCatalog(request, adminToken);
  const otherItem = await createItem(request, adminToken, otherCatalog);

  const mismatch = await apiRequest(request, 'POST', '/warranty/claims', {
    token: adminToken,
    data: {
      item_id: otherItem.item_id,
      product_warranty_id: warrantyId,
      quantity: '1',
      notes: 'wrong item',
    },
  });
  expect(mismatch.status()).toBe(400);
  expect((await mismatch.text()).toLowerCase()).toContain('match');

  const claimId = await createClaimFor(request, item.item_id, warrantyId);
  const duplicate = await apiRequest(request, 'POST', '/warranty/claims', {
    token: adminToken,
    data: {
      item_id: item.item_id,
      product_warranty_id: warrantyId,
      quantity: '1',
      notes: 'duplicate open claim',
    },
  });
  expect(duplicate.status()).toBe(400);
  expect((await duplicate.text()).toLowerCase()).toContain('open');

  const claim = await getClaim(request, adminToken, claimId);
  const cashier = await createCashier(request, adminToken);
  const cashierDecision = await apiRequest(request, 'POST', `/warranty/claims/${claimId}/supplier`, {
    token: cashier.token,
    data: { supplier_process: 'SUPPLIER_WARRANTY_CLAIM', version: claim.version },
  });
  expect(cashierDecision.status()).toBe(403);

  const missingVersion = await apiRequest(request, 'POST', `/warranty/claims/${claimId}/supplier`, {
    token: adminToken,
    data: { supplier_process: 'SUPPLIER_WARRANTY_CLAIM' },
  });
  expect(missingVersion.status()).toBe(409);

  const manualCashier = await apiRequest(request, 'POST', '/warranty/manual-registration', {
    token: cashier.token,
    data: {
      reference_no: `MW-${uuid().slice(0, 8)}`,
      customer_name: 'Manual Customer',
      item_description: 'Manual item',
      start_date: new Date().toISOString().slice(0, 10),
      expiry_date: new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10),
      warranty_type: 'CUSTOM',
    },
  });
  expect(manualCashier.status()).toBe(403);

  const manualAdmin = await postJson(request, adminToken, '/warranty/manual-registration', {
    reference_no: `MW-${uuid().slice(0, 8)}`,
    customer_name: 'Manual Customer',
    item_description: 'Manual item',
    start_date: new Date().toISOString().slice(0, 10),
    expiry_date: new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10),
    warranty_type: 'CUSTOM',
  });
  expect(manualAdmin.warranty_id).toBeTruthy();

  const approved = await postJson(request, adminToken, `/warranty/claims/${claimId}/supplier`, {
    supplier_process: 'SUPPLIER_WARRANTY_CLAIM',
    version: claim.version,
  });
  expect(approved.status).toBe('SUPPLIER_WARRANTY_CLAIM');
});

test('warranty replacement adds stock at original cost and duplicate is blocked', async ({ request }) => {
  const { item, warrantyId } = await warrantySale(request, {
    purchaseQty: 1,
    cost: 1000,
    saleQty: 1,
    salePrice: 1800,
  });
  expect(await getStock(request, adminToken, item)).toBe(0);
  const claimId = await createClaimFor(request, item.item_id, warrantyId);
  await approveSupplier(request, claimId);
  let claim = await getClaim(request, adminToken, claimId);
  const replaced = await postJson(request, adminToken, `/warranty/claims/${claimId}/replacement`, {
    version: claim.version,
  });
  expect(replaced.status).toBe('WARRANTY_REPLACEMENT');
  expect(await getStock(request, adminToken, item)).toBe(1);

  claim = await getClaim(request, adminToken, claimId);
  const duplicate = await apiRequest(request, 'POST', `/warranty/claims/${claimId}/replacement`, {
    token: adminToken,
    data: { version: claim.version },
  });
  expect(duplicate.status()).toBe(400);
  expect((await duplicate.text()).toLowerCase()).toContain('already');

  const replacementSale = await sellItem(request, adminToken, item.item_id, 2000, 1);
  expect(Number(replacementSale.total_cost), 'replacement pool keeps original claim cost 1000').toBe(1000);
  expect(await getStock(request, adminToken, item)).toBe(0);
});

test('supplier outcome validates quantity and SHOP_HELD_DAMAGE needs reauth and does not consume sellable stock', async ({ request }) => {
  const { item, warrantyId } = await warrantySale(request, {
    purchaseQty: 5,
    cost: 100,
    saleQty: 1,
    salePrice: 300,
  });
  const cashierUser = await createCashier(request, adminToken);
  const claimId = await createClaimFor(request, item.item_id, warrantyId);
  let claim = await getClaim(request, adminToken, claimId);
  await approveSupplier(request, claimId);
  claim = await getClaim(request, adminToken, claimId);
  expect(claim.quantity).not.toBeNull();

  const cashierOutcome = await apiRequest(
    request,
    'POST',
    `/warranty/claims/${claimId}/supplier-outcome?admin_password=${encodeURIComponent(ADMIN_PASSWORD)}`,
    {
      token: cashierUser.token,
      data: { version: claim.version, outcome: 'SHOP_HELD_DAMAGE', quantity: '1' },
    },
  );
  expect(cashierOutcome.status()).toBe(403);

  const exceeds = await apiRequest(request, 'POST', `/warranty/claims/${claimId}/supplier-outcome`, {
    token: adminToken,
    params: { admin_password: ADMIN_PASSWORD },
    data: { version: claim.version, outcome: 'CUSTOMER_KEEPS_ITEM', quantity: '2' },
  });
  expect(exceeds.status()).toBe(400);
  expect((await exceeds.text()).toLowerCase()).toContain('exceeds');

  const partial = await apiRequest(request, 'POST', `/warranty/claims/${claimId}/supplier-outcome`, {
    token: adminToken,
    params: { admin_password: ADMIN_PASSWORD },
    data: { version: claim.version, outcome: 'CUSTOMER_KEEPS_ITEM', quantity: '0.5' },
  });
  expect(partial.status()).toBe(400);
  expect((await partial.text()).toLowerCase()).toContain('partial');

  const noReauth = await apiRequest(request, 'POST', `/warranty/claims/${claimId}/supplier-outcome`, {
    token: adminToken,
    data: { version: claim.version, outcome: 'SHOP_HELD_DAMAGE', quantity: '1' },
  });
  expect(noReauth.status()).toBe(401);

  const wrongReauth = await apiRequest(request, 'POST', `/warranty/claims/${claimId}/supplier-outcome`, {
    token: adminToken,
    params: { admin_password: 'wrong-password' },
    data: { version: claim.version, outcome: 'SHOP_HELD_DAMAGE', quantity: '1' },
  });
  expect(wrongReauth.status()).toBe(401);

  const stockBefore = await getStock(request, adminToken, item);
  const outcome = await postJson(
    request,
    adminToken,
    adminQuery(`/warranty/claims/${claimId}/supplier-outcome`),
    {
      version: claim.version,
      outcome: 'SHOP_HELD_DAMAGE',
      quantity: '1',
      notes: 'held item damaged at shop',
    },
  );
  expect(outcome.replacement_outcome).toBe('SHOP_HELD_DAMAGE');
  expect(await getStock(request, adminToken, item), 'held unit is separate from sellable stock').toBe(stockBefore);

  const duplicate = await apiRequest(request, 'POST', `/warranty/claims/${claimId}/supplier-outcome`, {
    token: adminToken,
    params: { admin_password: ADMIN_PASSWORD },
    data: { version: (await getClaim(request, adminToken, claimId)).version, outcome: 'CUSTOMER_KEEPS_ITEM', quantity: '1' },
  });
  expect(duplicate.status()).toBe(400);
  expect((await duplicate.text()).toLowerCase()).toContain('already');
});

test('warranty damage write-off requires admin reauth and deducts stock exactly once', async ({ request }) => {
  const { item, warrantyId } = await warrantySale(request, {
    purchaseQty: 5,
    cost: 100,
    saleQty: 1,
    salePrice: 300,
  });
  expect(await getStock(request, adminToken, item)).toBe(4);
  const claimId = await createClaimFor(request, item.item_id, warrantyId);
  const claim = await getClaim(request, adminToken, claimId);

  const cashier = await createCashier(request, adminToken);
  const cashierDecision = await apiRequest(
    request,
    'POST',
    `/warranty/claims/${claimId}/damage?admin_password=${encodeURIComponent(ADMIN_PASSWORD)}`,
    { token: cashier.token, data: { version: claim.version, notes: 'cashier damage' } },
  );
  expect(cashierDecision.status()).toBe(403);

  const noPassword = await apiRequest(request, 'POST', `/warranty/claims/${claimId}/damage`, {
    token: adminToken,
    data: { version: claim.version, notes: 'damage' },
  });
  expect(noPassword.status()).toBe(401);

  const wrongPassword = await apiRequest(request, 'POST', `/warranty/claims/${claimId}/damage`, {
    token: adminToken,
    params: { admin_password: 'wrong' },
    data: { version: claim.version, notes: 'damage' },
  });
  expect(wrongPassword.status()).toBe(401);

  const writtenOff = await postJson(
    request,
    adminToken,
    adminQuery(`/warranty/claims/${claimId}/damage`),
    { version: claim.version, notes: 'warranty unit damaged' },
  );
  expect(writtenOff.status).toBe('DAMAGE_LOSS');
  expect(await getStock(request, adminToken, item), 'exactly one unit deducted').toBe(3);

  const after = await getClaim(request, adminToken, claimId);
  const again = await apiRequest(request, 'POST', `/warranty/claims/${claimId}/damage`, {
    token: adminToken,
    params: { admin_password: ADMIN_PASSWORD },
    data: { version: after.version, notes: 'retry' },
  });
  expect(again.status()).toBe(400);
  expect(await getStock(request, adminToken, item)).toBe(3);
});

test('manual warranty registration flow returns warranty card lookup data', async ({ request }) => {
  const catalog = await createCatalog(request, adminToken);
  const item = await createItem(request, adminToken, catalog);
  const today = new Date().toISOString().slice(0, 10);
  const expiry = new Date(Date.now() + 90 * 86400000).toISOString().slice(0, 10);
  const reference = `MW-${uuid().slice(0, 8)}`;
  const reg = await postJson(request, adminToken, '/warranty/manual-registration', {
    reference_no: reference,
    customer_name: 'Manual Warranty Customer',
    item_description: item.description,
    start_date: today,
    expiry_date: expiry,
    warranty_type: 'CUSTOM',
  });
  expect(reg.warranty_no).toBeTruthy();
  expect(reg.warranty_id).toBeTruthy();
  const lookup = await getJson(request, adminToken, '/warranty/lookup', { warranty_no: reg.warranty_no });
  expect(lookup.warranty_no).toBe(reg.warranty_no);
  expect(lookup.status).toBe('ACTIVE');
});
