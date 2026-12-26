import { expect, test } from '@playwright/test';
import {
  ADMIN_PASSWORD,
  ADMIN_USERNAME,
  apiRequest,
  createCashier,
  createCatalog,
  createItem,
  ensureAdmin,
  ensureDayOpen,
  getJson,
  getRepair,
  getStock,
  postJson,
  purchaseAdmin,
  tag,
  uiLogin,
} from './support';

let adminToken: string;

test.beforeEach(async ({ request }) => {
  adminToken = await ensureAdmin(request);
  await ensureDayOpen(request, adminToken);
});

async function preparePosPage(page: import('@playwright/test').Page) {
  await page.addInitScript(() => {
    try {
      window.localStorage.setItem('ltpos_default_doc_type', 'NO_PRINT');
    } catch {
      // ignore storage errors
    }
  });
}

test('browser: sell an IMEI-tracked phone from POS search through payment', async ({ page, request }) => {
  const catalog = await createCatalog(request, adminToken);
  const itemType = await postJson(request, adminToken, '/items/item-types', {
    code: `E2EIMEI${catalog.tag}`.toUpperCase(),
    name: `E2E IMEI Type ${catalog.tag}`,
    is_serialized: true,
    category_id: catalog.categoryId,
  });
  const item = await createItem(request, adminToken, catalog, {
    item_type_id: itemType.id,
    tracking_method: 'IMEI',
    master_sale_price: '300',
  });
  const imei = `35${Date.now()}${Math.floor(Math.random() * 1000)}`.slice(0, 15);
  await purchaseAdmin(request, adminToken, item.item_id, 1, 150, { serialNumbers: [imei] });

  await preparePosPage(page);
  await uiLogin(page, ADMIN_USERNAME, ADMIN_PASSWORD);
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'POS' }).click();

  const search = page.getByRole('combobox', { name: /Scan barcode/ });
  await expect(search).toBeVisible();
  await search.fill(imei);
  await search.press('Enter');
  await expect(page.locator('.sales-cart-row')).toContainText(imei);

  const cashInput = page.locator('.payment-method').filter({ hasText: 'Cash received' }).locator('input');
  await cashInput.fill('300');
  await expect(page.getByText('Paid in full')).toBeVisible();

  const saleResponsePromise = page.waitForResponse(
    (response) => response.url().includes('/api/v1/sales') && response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Complete Sale' }).click();
  const saleResponse = await saleResponsePromise;
  expect(saleResponse.status(), await saleResponse.text()).toBe(200);
  const sale = await saleResponse.json();
  await expect(page.getByText(`Completed: ${sale.invoice_no}`)).toBeVisible();

  const units = await getJson<any[]>(request, adminToken, '/inventory/serialized/search', {
    q: imei,
    item_id: item.item_id,
  });
  expect(units).toHaveLength(1);
  expect(units[0].serial_number).toBe(imei);
  expect(units[0].status).toBe('SOLD');
  expect(await getStock(request, adminToken, item)).toBe(0);
});

test('browser: hold a POS bill, resume it from Held Bills and complete the sale', async ({ page, request }) => {
  const catalog = await createCatalog(request, adminToken);
  const item = await createItem(request, adminToken, catalog, {
    item_kind: 'POS',
    tracking_method: 'QUANTITY_FIFO',
    master_sale_price: '250',
  });
  await purchaseAdmin(request, adminToken, item.item_id, 2, 100);

  await preparePosPage(page);
  await uiLogin(page, ADMIN_USERNAME, ADMIN_PASSWORD);
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'POS' }).click();

  const search = page.getByRole('combobox', { name: /Scan barcode/ });
  await search.fill(item.item_code);
  await search.press('Enter');
  await expect(page.locator('.sales-cart-row')).toContainText(item.description);

  const label = `E2E Hold ${tag()}`;
  await page.getByRole('button', { name: 'Hold Sale' }).click();
  const holdDialog = page.getByRole('dialog', { name: 'Hold Sale' });
  await expect(holdDialog).toBeVisible();
  await holdDialog.getByPlaceholder('e.g. customer name').fill(label);
  await holdDialog.getByRole('button', { name: 'Hold', exact: true }).click();
  await expect(page.locator('.sales-cart-row')).toHaveCount(0);

  const heldButton = page.getByRole('button', { name: /Held \(/ });
  await expect(heldButton).toBeVisible();
  await heldButton.click();
  const heldDialog = page.getByRole('dialog', { name: 'Held Bills' });
  await expect(heldDialog).toBeVisible();
  const row = heldDialog.locator('tr').filter({ hasText: label });
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Resume' }).click();
  await expect(heldDialog).toBeHidden();
  await expect(page.locator('.sales-cart-row')).toContainText(item.description);

  const cashInput = page.locator('.payment-method').filter({ hasText: 'Cash received' }).locator('input');
  await cashInput.fill('250');
  const saleResponsePromise = page.waitForResponse(
    (response) => response.url().includes('/api/v1/sales') && response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Complete Sale' }).click();
  const saleResponse = await saleResponsePromise;
  expect(saleResponse.status(), await saleResponse.text()).toBe(200);
  const sale = await saleResponse.json();
  await expect(page.getByText(`Completed: ${sale.invoice_no}`)).toBeVisible();

  const holds = await getJson<any[]>(request, adminToken, '/held-bills', { hold_type: 'SALE', limit: 500 });
  expect(holds.some((hold) => hold.label === label)).toBe(false);
  expect(await getStock(request, adminToken, item)).toBe(1);
});

test('browser: create a repair and attach a FIFO part from the Repairs workspace', async ({ page, request }) => {
  const catalog = await createCatalog(request, adminToken);
  const part = await createItem(request, adminToken, catalog, {
    description: `E2E Repair Part ${catalog.tag}`,
    item_kind: 'REPAIR',
    tracking_method: 'QUANTITY_FIFO',
  });
  await purchaseAdmin(request, adminToken, part.item_id, 3, 400);
  const customerName = `E2E Repair Customer ${tag()}`;

  await preparePosPage(page);
  await uiLogin(page, ADMIN_USERNAME, ADMIN_PASSWORD);
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Repairs' }).click();
  await expect(page.getByRole('heading', { name: 'Repair jobs' })).toBeVisible();
  await expect(page.getByRole('tab', { name: /Received Devices/i })).toBeVisible();
  await expect(page.getByRole('tab', { name: /Repair History/i })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Repair History' })).toHaveCount(0);

  await page.getByRole('button', { name: 'New Repair Job' }).click();
  const intakeModal = page.getByRole('dialog', { name: 'New Repair Job' });
  await expect(intakeModal).toBeVisible();
  const form = intakeModal.locator('.repair-form-card');
  await form.getByLabel('Device Brand').fill('Samsung');
  await form.getByLabel('Model').fill('A15');
  await form.getByLabel('Customer Name').fill(customerName);
  await form.getByLabel('Reported Fault').fill('Display broken');
  await form.getByRole('button', { name: 'Create Repair Job' }).click();
  await expect(intakeModal).toBeHidden();

  // Auto-open drawer displays the newly created repair immediately.
  const autoDrawer = page.getByRole('dialog', { name: /^Repair REP-/ });
  await expect(autoDrawer).toBeVisible();
  await expect(autoDrawer).toContainText(customerName);

  // Navigating away and back must NOT auto-open the last repair drawer (Fix 5).
  await autoDrawer.getByRole('button', { name: 'Close repair details' }).click();
  await expect(autoDrawer).toBeHidden();
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Overview' }).click();
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: 'Repairs' }).click();
  await expect(page.getByRole('dialog', { name: /^Repair REP-/ })).toHaveCount(0);

  await page.locator('.repairs-workspace-root').getByRole('button', { name: 'Refresh' }).click();
  const card = page.locator('.rp-card-main').filter({ hasText: customerName });
  await expect(card).toBeVisible();
  await card.click();
  const drawer = page.getByRole('dialog', { name: /^Repair REP-/ });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByText(/^REPAIR REP-/)).toBeVisible();

  const detailCard = drawer.locator('.detail-card');
  const partSearch = detailCard.getByLabel('Search repair part');
  await partSearch.click();
  await partSearch.fill(part.item_code);
  const partOption = detailCard.getByRole('option').filter({ hasText: part.description });
  await expect(partOption).toHaveCount(1);
  await partOption.click();
  await detailCard.getByLabel('Customer charge').fill('1500');

  const partResponsePromise = page.waitForResponse(
    (response) =>
      response.url().match(/\/api\/v1\/repairs\/[^/]+\/part$/) !== null &&
      response.request().method() === 'POST',
  );
  await detailCard.getByRole('button', { name: 'Use Part' }).click();
  const partResponse = await partResponsePromise;
  expect(partResponse.status(), await partResponse.text()).toBe(200);
  await expect(detailCard).toContainText('USED');
  await expect(detailCard).toContainText('Rs. 1500.00');

  const repairs = await getJson<any[]>(request, adminToken, '/repairs');
  const repairRow = repairs.find((row) => row.customer_name === customerName);
  expect(repairRow, 'created repair in repair list').toBeTruthy();
  const repair = await getRepair(request, adminToken, repairRow.repair_id);
  expect(repair.parts).toHaveLength(1);
  expect(repair.parts[0].description).toBe(part.description);
  expect(Number(repair.parts[0].fifo_cost)).toBe(400);
  expect(Number(repair.parts[0].charge_amount)).toBe(1500);
  expect(await getStock(request, adminToken, part)).toBe(2);
});

test('browser: admin-only navigation is hidden from a cashier account', async ({ page, request }) => {
  const cashier = await createCashier(request, adminToken, { displayName: `E2E UI Cashier ${tag()}` });
  await preparePosPage(page);
  await uiLogin(page, ADMIN_USERNAME, ADMIN_PASSWORD);

  const secondary = page.getByRole('navigation', { name: 'Secondary navigation' });
  await expect(secondary.getByRole('button', { name: 'Users' })).toBeVisible();
  await expect(secondary.getByRole('button', { name: 'Backup' })).toBeVisible();
  await expect(secondary.getByRole('button', { name: 'Settings' })).toBeVisible();

  await page.getByRole('button', { name: /User menu for /i }).click();
  await page.getByRole('menuitem', { name: 'Logout' }).click();
  await expect(page.getByRole('button', { name: 'Login' })).toBeVisible();
  await uiLogin(page, cashier.username, cashier.password);

  const cashierSecondary = page.getByRole('navigation', { name: 'Secondary navigation' });
  await expect(cashierSecondary.getByRole('button', { name: 'Users' })).toHaveCount(0);
  await expect(cashierSecondary.getByRole('button', { name: 'Backup' })).toHaveCount(0);
  await expect(cashierSecondary.getByRole('button', { name: 'Settings' })).toHaveCount(1);

  await cashierSecondary.getByRole('button', { name: 'Settings' }).click();
  const settingsPage = page.locator('.settings-page');
  await expect(settingsPage).toBeVisible();
  const sectionHeads = settingsPage.locator('.settings-section-head');
  await expect(sectionHeads.getByRole('heading', { name: 'Preferences', exact: true })).toBeVisible();
  await expect(sectionHeads.getByRole('heading', { name: 'Appearance', exact: true })).toBeVisible();
  await expect(sectionHeads.getByRole('heading', { name: 'About', exact: true })).toBeVisible();
  await expect(sectionHeads.getByRole('heading', { name: 'Shop Profile', exact: true })).toHaveCount(0);
  await expect(sectionHeads.getByRole('heading', { name: 'Invoice Templates', exact: true })).toHaveCount(0);
  await expect(sectionHeads.getByRole('heading', { name: 'Machine & Server', exact: true })).toHaveCount(0);
  await expect(sectionHeads.getByRole('heading', { name: 'Security', exact: true })).toHaveCount(0);
  // Cashier UI still gets a normal API denial for an admin-only endpoint.
  const denied = await apiRequest(request, 'GET', '/admin/roles', { token: cashier.token });
  expect(denied.status()).toBe(403);
});
