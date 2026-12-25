import { expect, test } from '@playwright/test';
import {
  ADMIN_PASSWORD,
  adminQuery,
  apiRequest,
  createCashier,
  ensureAdmin,
  ensureDayOpen,
  getDayStatus,
  getJson,
  postJson,
  uuid,
} from './support';

let adminToken: string;

test.beforeEach(async ({ request }) => {
  adminToken = await ensureAdmin(request);
  await ensureDayOpen(request, adminToken);
});

test('other income affects drawer only for approved CASH; cash-in and reload once per day move expected cash', async ({ request }) => {
  const day = await ensureDayOpen(request, adminToken);
  const today = day.business_date as string;
  const expected = async () => Number((await getDayStatus(request, adminToken)).expected_cash);
  const before = await expected();

  const cashIncome = await postJson(request, adminToken, '/admin/other-income', {
    income_date: today,
    amount: '150',
    payment_method: 'CASH',
    description: 'e2e cash income',
    deduct_from_drawer: true,
    idempotency_key: uuid(),
  });
  expect(cashIncome.status).toBe('APPROVED');
  expect((await expected()) - before).toBe(150);

  const cardIncome = await postJson(request, adminToken, '/admin/other-income', {
    income_date: today,
    amount: '70',
    payment_method: 'CARD',
    description: 'e2e card income',
    deduct_from_drawer: true,
    idempotency_key: uuid(),
  });
  expect(cardIncome.status).toBe('APPROVED');
  expect((await expected()) - before, 'CARD other income never touches the drawer').toBe(150);

  await postJson(request, adminToken, '/day/cash-in', {
    amount: '50',
    note: 'e2e other cash in',
  });
  expect((await expected()) - before).toBe(200);

  const expectedBeforeReload = await expected();
  const reloadBody = {
    day_session_id: day.day_session_id,
    provider: 'Dialog',
    amount: '500',
  };
  const firstReload = await apiRequest(request, 'POST', '/day/reload', {
    token: adminToken,
    data: reloadBody,
  });
  if (firstReload.status() === 200) {
    expect((await expected()) - expectedBeforeReload).toBe(500);
  } else {
    expect([400, 409]).toContain(firstReload.status());
    expect((await firstReload.text()).toLowerCase()).toContain('reload');
    expect(await expected()).toBe(expectedBeforeReload);
  }
  const status = await getDayStatus(request, adminToken);
  const secondReload = await apiRequest(request, 'POST', '/day/reload', {
    token: adminToken,
    data: { ...reloadBody, provider: 'Airtel', day_session_id: status.day_session_id },
  });
  expect([400, 409]).toContain(secondReload.status());
  expect((await secondReload.text()).toLowerCase()).toContain('reload');

  const wrongDay = await apiRequest(request, 'POST', '/day/reload', {
    token: adminToken,
    data: { ...reloadBody, day_session_id: uuid() },
  });
  expect([400, 403, 404, 409]).toContain(wrongDay.status());
});

test('shift end is distinct from day end, never auto-closes (D-06), and continue is admin-only', async ({ request }) => {
  const day = await ensureDayOpen(request, adminToken);
  const body = { start: day.business_date, end: day.business_date };
  const cashier = await createCashier(request, adminToken);

  const shiftEnd = await postJson(request, cashier.token, '/day/shift-end', {
    ...body,
    actual_cash: '0',
    denominations: {},
  });
  expect(shiftEnd.status).toBe('SHIFT_ENDED');
  expect(shiftEnd.shift_end_at).toBeTruthy();
  expect(shiftEnd.shift_end_at).not.toBeNull();

  const afterShiftEnd = await getDayStatus(request, adminToken);
  expect(afterShiftEnd.status).toBe('SHIFT_ENDED');
  expect(afterShiftEnd.status, 'D-06: no time-based auto-close to CLOSED').not.toBe('CLOSED');

  const cashierContinue = await apiRequest(request, 'POST', '/day/continue', {
    token: cashier.token,
    data: body,
  });
  expect(cashierContinue.status()).toBe(403);

  const adminContinue = await postJson(request, adminToken, '/day/continue', body);
  expect(adminContinue.status).toBe('OPEN');
  const reopened = await getDayStatus(request, adminToken);
  expect(reopened.status).toBe('OPEN');
  const day1000 = reopened.day_session_id;
  expect(day1000).toBeTruthy();
});

test('day end requires reason and version; admin reopen requires reauth and restores OPEN', async ({ request }) => {
  const day = await ensureDayOpen(request, adminToken);
  const endUrl = `/day/${day.day_session_id}/end`;

  // Chunk 16o Fix 7: reason is optional; version is still required; cashier must provide actual_cash.
  const cashierNoCount = await apiRequest(request, 'POST', endUrl, {
    token: (await createCashier(request, adminToken)).token,
    data: {
      version: day.version,
      actual_cash: null,
      reason: 'e2e',
    },
  });
  expect(cashierNoCount.status()).toBe(400);
  expect((await cashierNoCount.text()).toLowerCase()).toContain('cash count is required');

  const missingVersion = await apiRequest(request, 'POST', endUrl, {
    token: adminToken,
    data: { actual_cash: '0', denominations: {}, reason: 'e2e day end' },
  });
  expect(missingVersion.status()).toBe(409);

  const ended = await postJson(request, adminToken, endUrl, {
    version: day.version,
    actual_cash: '0',
    denominations: {},
    reason: 'e2e day end',
  });
  expect(ended.day_session_id).toBeTruthy();
  expect(ended.expected_cash).toBeDefined();
  expect(ended.actual_cash).toBeDefined();
  // A CLOSED session is no longer an open day: /day/status reports NOT_STARTED.
  expect((await getDayStatus(request, adminToken)).status).toBe('NOT_STARTED');

  const body = { start: day.business_date, end: day.business_date };
  const cashier = await createCashier(request, adminToken);
  const cashierReopen = await apiRequest(request, 'POST', '/day/reopen', {
    token: cashier.token,
    data: body,
  });
  expect(cashierReopen.status()).toBe(403);

  const noPassword = await apiRequest(request, 'POST', '/day/reopen', {
    token: adminToken,
    data: body,
  });
  expect(noPassword.status()).toBe(401);

  const wrongPassword = await apiRequest(request, 'POST', '/day/reopen', {
    token: adminToken,
    params: { admin_password: 'wrong' },
    data: body,
  });
  expect(wrongPassword.status()).toBe(401);

  const reopen = await postJson(request, adminToken, adminQuery('/day/reopen'), body);
  expect(reopen.status).toBe('OPEN');
  expect((await getDayStatus(request, adminToken)).status).toBe('OPEN');
});

test('concurrent day start creates only one session (unique branch/date)', async ({ request }) => {
  const randomYear = 2400 + Math.floor(Math.random() * 6000);
  const randomMonth = 1 + Math.floor(Math.random() * 12);
  const randomDay = 1 + Math.floor(Math.random() * 28);
  const businessDate = `${randomYear}-${String(randomMonth).padStart(2, '0')}-${String(randomDay).padStart(2, '0')}`;
  const body = {
    business_date: businessDate,
    opening_cash: '1000',
    denominations: { '1000': 1 },
  };
  const [first, second] = await Promise.all([
    apiRequest(request, 'POST', '/day/start', { token: adminToken, data: body }),
    apiRequest(request, 'POST', '/day/start', { token: adminToken, data: body }),
  ]);
  const statuses = [first.status(), second.status()].sort((a, b) => a - b);
  expect(statuses, `expected one 200 and one 409, got ${statuses.join(',')}`).toEqual([200, 409]);
});
