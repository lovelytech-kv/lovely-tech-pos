# E2E Testing — Playwright Acceptance Suite

**Suite:** `frontend/e2e/` (32 acceptance tests) + existing login smoke
`frontend/tests/e2e/smoke.spec.ts`
**Runner:** Playwright 1.55.0, Chromium headless, `workers: 1`, `fullyParallel: false`
**Database:** dedicated isolated `lovely_tech_e2e_test` (never `lovely_tech_pos`, never `lovely_tech_test15`)
**Ports:** backend `8010` (`E2E_API_PORT`), Vite dev server `5170` (`E2E_WEB_PORT`)

The suite mixes API-level Playwright request-context checks (fast, deterministic
security/validation matrix) with full Chromium UI flows for critical shop paths.

---

## 1. How to run locally

Prerequisites: PostgreSQL running locally, Python 3.13 with backend
dependencies installed, Node.js with `frontend/node_modules` installed
(`npm ci`), and `backend/.env` pointing at a test database (e.g.
`lovely_tech_test15`). The prepare script derives the E2E target by replacing
the database name with `lovely_tech_e2e_test`.

```powershell
# 1. Create/reset and migrate the isolated E2E database (from repo root)
python scripts/e2e_prepare_db.py --reset

# 2. Install Chromium for Playwright (first time only)
cd frontend
npx playwright install chromium

# 3. Run the suite (starts backend 8010 + Vite 5170 automatically)
npm run e2e
```

`npm run e2e` is `playwright test`. `frontend/playwright.config.ts` starts both
servers through Playwright `webServer` and waits for `/api/v1/health` and the
Vite URL. Locally it reuses already-running servers on those ports; CI sets
`CI=true` so it always starts fresh processes.

### Environment overrides

| Variable | Default | Purpose |
|---|---|---|
| `E2E_DATABASE_URL` | derived from `DATABASE_URL` / `backend/.env` with DB name `lovely_tech_e2e_test` | Explicit isolated E2E DB URL (must contain `test`) |
| `E2E_API_PORT` | `8010` | Backend test port |
| `E2E_WEB_PORT` | `5170` | Vite dev server port |
| `E2E_API_URL` | `http://127.0.0.1:${E2E_API_PORT}` | Backend base URL used by API tests |
| `PLAYWRIGHT_BASE_URL` | `http://127.0.0.1:${E2E_WEB_PORT}` | Browser base URL |
| `E2E_PYTHON` | `python` | Python executable for uvicorn |
| `CI` | unset | When set, reporters include HTML and `reuseExistingServer` is disabled |

### Backend environment forced by Playwright config

The backend webServer receives:

- `DATABASE_URL` = resolved E2E database URL (process env wins over `backend/.env`)
- `APP_ENV=test`
- `LTPOS_ALLOW_MISSING_ENV=1` (CI has no `backend/.env`; process env supplies settings)
- `REQUIRE_VERIFIED_BACKUP_FOR_CLOSE=false` (so Shift End / Day End do not spawn real backups)
- `LTPOS_NTP_ENABLED=false`, `UPDATE_CHECK_ENABLED=false`, `LTPOS_UPDATE_CHECK_ENABLED=false`
- `SECRET_KEY` fallback for test-only runs
- `VITE_PROXY_TARGET` for Vite points to the API test port

### Database safety

- `scripts/e2e_prepare_db.py` resolves the target DB name and **refuses any name
  not containing `test`**.
- `--reset` adds a second guard: the database name must contain both `e2e` and
  `test`, so it can only drop/recreate `lovely_tech_e2e_test` (never
  `lovely_tech_test15` or `lovely_tech_pos`).
- Fresh database migration mirrors `backend/run.py`'s startup migrator: upgrade
  to `0049_receipt_options`, create the legacy `import_*` tables expected by
  `0050` (see `backend/app/db/import_bootstrap.py`), then upgrade to head
  (`0072_held_bills`).
- No new backend business endpoint or seed endpoint was added; tests seed data
  through existing public/admin API endpoints (`/setup/initialize`,
  `/admin/users`, `/items`, `/purchases`, `/sales`, etc.).

---

## 2. How CI runs E2E

Workflow: `.github/workflows/build-release.yml` (Windows runner, `windows-latest`).

Order of steps:

1. Download portable PostgreSQL → `backend/pgsql`
2. Setup Python 3.13 + Node 22 + Rust
3. Install backend deps + build PyInstaller backend EXE
4. Install frontend deps + **Build frontend**
5. **Run Playwright E2E suite** (new)
6. **Upload Playwright artifacts** on failure (new)
7. Install Tauri CLI + build Tauri app/NSIS installer
8. Verify/upload installer + GitHub Release

The E2E step:

- runs `initdb`/`pg_ctl` into `$RUNNER_TEMP/e2e-pgdata` on port `55432`
  (portable PostgreSQL from `backend/pgsql/bin`), so it does not need a
  PostgreSQL service on the runner;
- sets `E2E_DATABASE_URL=postgresql+psycopg://postgres@127.0.0.1:55432/lovely_tech_e2e_test`;
- runs `python ..\scripts\e2e_prepare_db.py --reset` (creates + migrates to head);
- runs `npx playwright install chromium`, then `npx playwright test`;
- stops the temporary PostgreSQL cluster in `finally`;
- fails the workflow if Playwright exits non-zero;
- uploads `frontend/test-results` and `frontend/playwright-report` on failure
  (trace + screenshots are retained on failure).

CI therefore builds the installer only after the acceptance suite passes.

---

## 3. Coverage map

### Audit §12 critical scenarios (18/18 covered)

| # | Scenario | Spec / test | How it is verified |
|---|---|---|---|
| 1 | Cashier repair detail — no `fifo_cost` | `e2e/06-repairs.spec.ts` test 1 | Cashier part add returns `fifo_cost: null`; cashier detail part `fifo_cost: null`; Admin detail has `1500` |
| 2 | Cashier purchase list/detail — no supplier/cost | `e2e/04-inventory-fifo.spec.ts` test 2 | Cashier detail/list `supplier_id`/`supplier_name`/`total_cost`/`unit_cost` null; Admin sees all; `/purchases/history` 403 |
| 3 | Cashier return create → 403 (needs `RETURN_CREATE`) | `e2e/01-security-permissions.spec.ts` test 3 | Default cashier `POST /returns` 403; granted cashier succeeds on own sale |
| 4 | Cashier exchange process → 403 | `e2e/01-security-permissions.spec.ts` test 3 | Default cashier `POST /exchanges/process` 403; `/exchanges` and exchange-search 403 |
| 5 | Duplicate `sale_line_id` rejected (aggregate > sold) | `e2e/02-returns.spec.ts` test 2 | Duplicate qty2+qty2 rejected, single qty3 rejected, mixed conditions rejected; valid duplicate qty1+qty1 aggregates; cumulative over-return rejected |
| 6 | Return date spoof → server current time | `e2e/02-returns.spec.ts` test 4 | Cashier past timestamp ignored (within 2 min of now); future timestamp 400; Admin backdate requires override+reason and honors timestamp |
| 7 | Admin refund override → reason + password + audit | `e2e/02-returns.spec.ts` test 3 | Cashier override 403; missing reason 400; missing/wrong password 401; over cap 400; valid override 50 + `RETURN_ADMIN_OVERRIDE` audit row |
| 8 | Sale → purchase cost correction → sale cost corrected | `e2e/04-inventory-fifo.spec.ts` test 3 | Sale cost 200; `POST /purchases/correct-cost` 100→150; today's sales-summary `cost_total` increases by 100 |
| 9 | Purchase date correction → FIFO replay + dependent costs | `e2e/04-inventory-fifo.spec.ts` test 4 | Two dated lots; correction moves cheap lot after expensive lot; existing sale cost increases by 200 |
| 10 | Negative stock → later purchase → reconciled | `e2e/04-inventory-fifo.spec.ts` test 5 | Sale qty2 flagged `negative_stock`; later purchase 5@120 adds 240 cost and leaves stock 3 |
| 11 | Warranty claim wrong item pairing → rejected | `e2e/05-warranty.spec.ts` test 1 | Claim with other item + warranty id 400 "match"; duplicate open claim 400 "open" |
| 12 | Warranty replacement FIFO lineage → consumed correctly | `e2e/05-warranty.spec.ts` test 2 | Purchase 1@1000 sold; replacement adds 1 at original cost; selling replacement costs 1000; duplicate replacement blocked |
| 13 | Add part after delivered → rejected | `e2e/06-repairs.spec.ts` test 1 | Delivered repair blocks part add, finalize and part removal; stock unchanged |
| 14 | Payment after cancelled → rejected | `e2e/06-repairs.spec.ts` test 3 | Cancelled repair returns unused part, blocks new payment and finalize; Admin reversal works and double-reversal blocked |
| 15 | Other income CASH → expected cash increases | `e2e/07-day-cash.spec.ts` test 1 | Approved CASH other income (`deduct_from_drawer`) increases expected cash by 150 |
| 16 | Other income CARD → drawer unchanged | `e2e/07-day-cash.spec.ts` test 1 | CARD other income with drawer toggle leaves expected cash unchanged |
| 17 | Concurrent Day Start → only one session | `e2e/07-day-cash.spec.ts` test 4 | Two parallel `POST /day/start` for a unique date → statuses sorted `[200, 409]` |
| 18 | Exchange process atomic (return + replacement + link) | `e2e/03-exchanges.spec.ts` test 1 | Atomic IDs returned, replacement sale/return linked, net stock unchanged, double link 400; test 2 verifies failed split rolls back fully |

### Additional API acceptance coverage (beyond §12)

- `e2e/01-security-permissions.spec.ts`
  - admin-only endpoint matrix + cashier report hides profit/cost; Admin sees them
  - cashier item creation 403
  - per-user permission override replaces complete effective set and reset restores role defaults
  - cashier sale ownership scoping (`GET /sales/{id}`, `/sales/exchange-search`)
  - admin re-authentication required for protected mutations (missing/wrong password 401)
- `e2e/02-returns.spec.ts`
  - return charge calculations (`1000 - 200 = 800`), refund payable state, cash refund moves drawer
- `e2e/03-exchanges.spec.ts`
  - split-payment exchange (CASH 500 + CARD 1000) difference 500; failed split rollback
  - exchange idempotency replay same IDs, different payload 409 message, future timestamp 400, cashier timestamps ignored
- `e2e/04-inventory-fifo.spec.ts`
  - multi-lot FIFO exact cost (10@100 + 2@120 = 1240); cashier `total_cost` null; item search leaks no cost/supplier/profit words
- `e2e/05-warranty.spec.ts`
  - cashier blocked from supplier/damage/manual registration; missing version 409
  - supplier outcome quantity exceeds/partial rejected; duplicate outcome blocked; `SHOP_HELD_DAMAGE` requires admin reauth and does not consume sellable stock
  - warranty damage write-off requires admin reauth, deducts stock exactly once, repeat rejected
  - manual warranty registration + lookup
- `e2e/06-repairs.spec.ts`
  - repair status requires version (409); finalize + split payments + outstanding delivery guard (Cashier blocked, Admin override)
  - GOOD part removal restores FIFO stock; DAMAGED removal goes to `DAMAGED_REVIEW` and never returns stock; damage review requires `WARRANTY_DECIDE` + admin reauth + version
  - repair advance payment reversal admin-only with reason + reauth; audit row `REPAIR_PAYMENT_REVERSED`
- `e2e/07-day-cash.spec.ts`
  - cash-in moves expected cash; reload allowed once per business day, duplicate rejected, wrong day rejected
  - D-06: Shift End sets `SHIFT_ENDED` + `shift_end_at`, never auto-closes; Cashier `/day/continue` 403; Admin continue returns `OPEN`
  - Day End mandatory reason (400), missing version (409), closed day hidden then Admin reopen requires reauth and restores `OPEN`

### Full browser UI flows (Chromium)

- `e2e/08-ui-flows.spec.ts` test 1 — **Sale with IMEI**: login as Admin → POS → search/scan IMEI → cart shows IMEI → cash payment → Complete Sale → UI success, serialized unit becomes `SOLD`, stock 0.
- `e2e/08-ui-flows.spec.ts` test 2 — **Hold Bill**: add item → Hold Sale with label → cart empty → open Held Bills → Resume row → cart restored → complete sale → hold removed, stock decremented.
- `e2e/08-ui-flows.spec.ts` test 3 — **Repair with part**: create repair job in Repairs form → Refresh list → open card → Find Part → select part → Use Part → UI shows `USED` and charge → API shows part FIFO cost 400 and stock decremented.
- `e2e/08-ui-flows.spec.ts` test 4 — **Role navigation**: Admin sees Users/Backup/Settings; logged-in Cashier does not; Cashier `/admin/roles` API still 403.
- `tests/e2e/smoke.spec.ts` — login screen loads (checks "Lovely Tech" text and Login button).

Counts: **32 new acceptance tests** across 8 spec files + **1 existing smoke test** = **33 Playwright tests**.

---

## 4. How to add a new E2E test

1. Create a new `frontend/e2e/NN-feature.spec.ts` (or add a test to the
   existing numbered file for that area). Numbered files run in deterministic
   order with `workers: 1`.
2. Import helpers from `./support`:
   - `ensureAdmin(request)` — idempotent bootstrap + Admin login token;
   - `ensureDayOpen(request, adminToken)` — handles fresh, `SHIFT_ENDED` or
     closed business-day states;
   - `createCatalog`, `createItem`, `createCashier`, `purchaseAdmin`,
     `sellItem`, `getStock`, `getRepair`, `getClaim`, `apiRequest`,
     `getJson/postJson/putJson`, `adminQuery`, `uuid`, `tag`, `uiLogin`.
3. In `test.beforeEach`, call `ensureAdmin` and, for business operations,
   `ensureDayOpen`.
4. Each test must create its own unique fixtures (random tag/UUID names) and
   clean up or leave the day `OPEN` if it closes/reopens it. Do not depend on
   data created by another test.
5. Prefer API-level assertions for validation/permission matrices and use
   browser flows for critical operator journeys (POS sale, hold bill, repairs,
   day-end, etc.).
6. Never point `E2E_DATABASE_URL` at a non-test database. Use
   `python scripts/e2e_prepare_db.py --reset` for a clean DB when debugging.
7. Run the new spec:

   ```powershell
   cd frontend
   npx playwright test e2e/NN-feature.spec.ts --reporter=list
   ```

8. Update this document's coverage map with the new scenario(s).
