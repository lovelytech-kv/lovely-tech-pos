# LOVELY TECH POS — MASTER PROJECT STATE

**Last Updated:** 2026-12-17 (Chunk 12 — Final Release: version 1.1.0, RELEASE_NOTES.md, docs polish, CI comment cleanup)
**Version:** 1.1.0
**Migration head:** `0072_held_bills`
**Current branch:** `feat/chunk12-final-release` (based on `main` = `d4eaddc`, Merge Chunk 11)
**Release status:** Chunks 1–11 complete and merged to `main` (Chunk 10b merged at `44be502`; Chunk 11 merged at `d4eaddc`). **v1.1.0 ready for production update (pending final CI + boss manual test).**

---

## 1. PROJECT OVERVIEW

**Product:** Offline-first POS for a mobile phone repair shop (Lovely Tech, Sri Lanka).
**Deployment:** 1 SERVER laptop + 1–3 CLIENT laptops on a trusted LAN (Windows 10/11).

**Stack:**
- Backend: FastAPI, Python 3.13, PostgreSQL 18, SQLAlchemy 2, Alembic
- Frontend: React 19, TypeScript 5.9, Vite 7, Tailwind CSS 4
- Desktop: Tauri 2 (NSIS installer built on `windows-latest`)

**Locations:**
- Repo: `C:\lovely-tech-pos\` — `https://github.com/lovelytech-kv/lovely-tech-pos`
- Test DB (unit/integration): `lovely_tech_test15`
- E2E DB (Playwright): `lovely_tech_e2e_test` (isolated; requires `--reset` guard)
- Production DB: `lovely_tech_pos` — **NEVER connect tests or E2E to it**
- Health: `GET http://127.0.0.1:8000/api/v1/health`

---

## 2. GIT STATE

- `main` = `d4eaddc` Merge Chunk 11: Remaining audit (D-06 docs, Playwright E2E, CSP, docs update)
- Current branch: `feat/chunk12-final-release` (Chunk 12 commit on top of `d4eaddc`; run `git log -1 --oneline` for the exact branch HEAD)
- Chunk 10b (custom title bar + one-shot close) is merged to `main` at `44be502`.
- Recent merged milestones on `main`:
  - `d4eaddc` Chunk 11 remaining audit items (D-06 docs, Playwright E2E, CSP, docs)
  - `44be502` Chunk 10b custom title bar + one-shot close (Rust + frontend, CI-verified)
  - `28ef293` Chunk 10a UI polish
  - `7ccf23a` Chunk 9 Hold Bill (POS sale + purchase entry; migration `0072_held_bills`)
  - `811b1d4` Chunk 8b Profit separation report
  - `0eed45a` Chunk 8a Consumables classification + repair consumption + damage/loss internal use (`0071_consumables`)
  - `772e275` Chunk 7b Reload & SIM frontend
  - `96fee66` Chunks 6c + 7a Unit tracking frontend + Reload & SIM backend foundation (`0070_reload_sim_foundation`)
  - `23ffff6` Chunk 6b backend unit tracking (`0069_chunk6b_unit_tracking`)
  - `029c212` Chunk 6a item foundation (`0068_chunk6a_item_foundation`)
  - `7bdae4c` Chunk 5 IMEI verification + optional repair IMEI (`0066`, `0067`)
  - `572034f` Chunk 4.6 Rust discovery HTTP parser + directed broadcasts
  - `ae68ff5` Chunk 3 Day/cash integrity + warranty lifecycle fixes (`0065_day_session_unique`)
  - `03f4701` Chunk 2 Repair lifecycle guards + FIFO/purchase corrections
  - `a279d3b` Chunk 1.5 Timezone root-cause fixes + FIFO/replay consistency
  - `5c15644` Chunk 1 Security, returns, items and purchase fixes
  - `3fcd8c9` Chunk 4 Medium audit fixes (split exchange payments, purchase ledger attribution)

---

## 3. CHUNKS 1–11 SUMMARY (all merged to main)

| Chunk | Scope | Key outcomes |
|---|---|---|
| 1 | Security, returns, items, purchase fixes | Audit C/H batch; return permission & ownership; FIFO cost hidden from cashier; idempotency; timestamps; manual server persistence |
| 1.5 | Timezone + FIFO consistency | Asia/Colombo business dates (`today_local` / `todayLocal`), other-income drawer toggle reconciliation, FIFO/replay consistency |
| 2 | Repair lifecycle + FIFO/purchase corrections | Delivered/cancelled repair guards, part removal GOOD/DAMAGED, FIFO cost corrections, purchase cost/date/quantity correction replay |
| 3 | Day/cash + warranty lifecycle | Reload branch ownership, concurrent Day Start uniqueness (`0065`), warranty item pairing, replacement pool lineage, supplier outcomes, holding vs sellable stock |
| 4 | Medium audit fixes | Atomic exchange with split payments + rollback, purchase ledger payment attribution |
| 4.5 / 4.6 | Discovery resilience | Verified manual client connection, CLIENT login bypass, Rust discovery parser tests + directed broadcasts |
| 5 | IMEI verification | Serialized/IMEI sales checks, optional repair IMEI/serial field (`0066_repair_device_imei`) |
| 6a | Item foundation | Item kinds (`POS`/`REPAIR`/`CONSUMABLE`), categories/prefixes, brands/models, compatibility (`0068`) |
| 6b | Unit tracking backend | `QUANTITY_FIFO` / `INDIVIDUAL_UNIT` / `IMEI`, auto unit codes, available units, repair part units (`0069`) |
| 6c | Unit tracking frontend | Shared UnitPickerModal, POS/repair unit selection, non-FIFO override with Admin reauth |
| 7a | Reload & SIM backend | Providers, reload entries, brands, reports/permissions (`0070`) |
| 7b | Reload & SIM frontend | Reload & SIM workspace, entry edit/view permission split (`RELOAD_SIM_VIEW`/`EDIT`/`BRAND_MANAGE`) |
| 8a | Consumables + damage/loss | Consumable item kind, repair consumable consumption/removal, damage/loss internal use (`0071`) |
| 8b | Profit separation | Profit separation report split by Accessories / Phones / Repair / Consumables / Damage-Loss |
| 9 | Hold Bill | Server-persisted held bills for POS sale and purchase entry; resume/delete, owner scoping (`0072_held_bills`) |
| 10a | Frontend UI polish | Typography, spacing, states, key-screen refinements (main `28ef293`) |
| 10b | Custom title bar + one-shot close | Tauri + frontend custom title bar and one-shot close hardening (merged `44be502`) |
| 11 | Remaining audit items | D-06 no-auto-close documentation, Playwright E2E acceptance suite + CI, restrictive Tauri CSP, documentation update (merged `d4eaddc`) |
| 14 | Backend keep-running + reconnect + admin controls + NSIS | SERVER keeps detached backend running on frontend close (omits `LTPOS_PARENT_PID`, uses `CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP`); CLIENT one-shot close preserved; Rust `shutdown_server_backend`, `restart_server_backend`, `backend_status` commands with audit log; Tauri-only `/health` probe on launch; Admin **Server Controls** card with re-auth Portal Modal; NSIS pre-install/uninstall `taskkill` hooks |

**Chunk 10b:** merged to `main` at `44be502`; the custom title bar + one-shot close is part of v1.1.0.

**Latest migrations:** `0068_chunk6a_item_foundation` → `0069_chunk6b_unit_tracking` → `0070_reload_sim_foundation` → `0071_consumables` → `0072_held_bills` (current head).

---

## 4. DAY / SHIFT / DAY-END — AUTO-CLOSE DEVIATION (D-06)

**Requirements v2.0 Section 11 specified:** "Cashier Shift End → Admin has ~1 hour → auto-close if not continued."

**Decision (locked): No auto-close.** This is an intentional, documented deviation from Requirements v2.0.

**Why:** Chunk 39 (`e8c092b`, ancestor of current HEAD) removed the lazy one-hour auto-close from `DayFinanceService._open()` intentionally because:

- Auto-close would either create fake actual-cash amounts (violating audit rules) or leave the day in an inconsistent state.
- Phone shop workflows use owner-controlled day-end: the owner counts cash manually.
- Shift End is the cashier handover; Day End is the owner's manual close. They are separate events.

**Implementation:**

- `POST /api/v1/day/shift-end` sets `day_sessions.shift_end_at` and `shift_end_by` (audit trail) and moves the session to status `SHIFT_ENDED`. It requires the verified-backup gate.
- The day session is **never time-based auto-closed**. It stays `SHIFT_ENDED` until an Admin explicitly acts; it is not silently converted to `CLOSED` and no fake `DayEnd` row is written.
- Admin can continue the same day with `POST /api/v1/day/continue` (Admin-only; Cashier gets 403). `Continue` clears `shift_end_at`/`shift_end_by` and returns the day to `OPEN`.
- Day End (`POST /api/v1/day/{id}/end`) requires a mandatory reason, a verified backup, and a version; it closes the day and writes the `DayEnd` row with expected/actual cash and difference.
- Admin can reopen a closed day via `POST /api/v1/day/reopen?admin_password=...` (Admin re-authentication required).
- Chunk 11 E2E `frontend/e2e/07-day-cash.spec.ts` locks this behavior: Shift End leaves `SHIFT_ENDED` (never `CLOSED`), Cashier cannot continue, Admin can continue, Day End requires a reason/version, and Admin reopen requires re-authentication.

**Rationale for the deviation:** audit §14 stated "No real shop transactions or customer data should be used for testing until..." and audit D-06 itself warned against fake data. Manual day-end is safer for this shop's workflow and for financial integrity.

---

## 5. AUDIT STATUS

All audit findings are fixed or documented: accepted risk H7, documented
intentional decisions M20 and D-06, and low-priority deferred items
M6/L1/L3/L4/M5 recorded below.

### 5.1 `docs/audit-2026-11-17.md` findings (44 findings; 42 confirmed + 1 false positive rejected)

| Finding | Summary | Status |
|---|---|---|
| C1 | `/documents/search` 500 crash | Fixed (Chunk 1) |
| H1 | Login rate-limit race | Fixed (Chunk 1) |
| H2 | Role update missing admin reauth | Fixed (Chunk 1) |
| H3 | Logout revoked all sessions | Fixed (Chunk 1 — revokes current session only) |
| H4 | Session absolute expiry sliding | Fixed (Chunk 1) |
| H5 | Admin password reset did not revoke sessions | Fixed (Chunk 1) |
| H6 | Session settings weakened without reauth | Fixed (Chunk 1) |
| H7 | Client machine join sends admin password over HTTP | Mitigated/documented accepted risk on trusted shop LAN (`LTPOS_TRUST_LAN` gate) |
| H8 | Discount approval reusable for arbitrary sales | Fixed (Chunk 1 — approval bound to requester/sale snapshot + consumed) |
| H9 | Setup publicly accessible on LAN race | Fixed (Chunk 1 — localhost-only + advisory lock) |
| H10 | Purchase-cost completion FIFO race | Fixed (Chunk 1 — lock ordering) |
| H11 | Recovery codes redeemed concurrently | Fixed (Chunk 1 — atomic) |
| H12 | Password reset token did not revoke sessions | Fixed (Chunk 1) |
| H13 | `pg_restore --clean` against live pool | Fixed (Chunk 1 — engine dispose) |
| H14 | CLIENT silent fallback to local backend | Fixed (Chunk 1 — fail-closed) |
| H15 | Report exports bypassed CLIENT routing | Fixed (Chunk 1) |
| H16 | JWT in localStorage XSS-readable | Fixed (Chunk 1 — memory/sessionStorage, stripped from cached user) |
| H17 | Caller AbortSignal disabled API timeout | Fixed (Chunk 1) |
| H18 | Stored XSS via receipt/reprint HTML | Fixed (Chunk 1 — escaped HTML) |
| M1 | `with_for_update()` on every authenticated request | Fixed (Chunk 1) |
| M2 | Account master creation missing AuditLog | Fixed (Chunk 3C-1) |
| M3 | N+1 queries in item/inventory search | Fixed (Chunk 3C-1) |
| M4 | Missing FK indexes on line-item tables | Fixed (migration `0047`; `0050` FK index sweep) |
| M5 | Migration 0035 is empty bridge | Documented placeholder (ImportMapping deferred post-v1.0); fresh-install migrator bootstraps legacy import tables in `backend/app/db/import_bootstrap.py` |
| M6 | Setup status hides DB failures as uninitialized | Open (low, non-blocking) — broad `except` remains in `/setup/status`; health endpoint and offline banner still surface outages |
| M7 | Production validation depends on APP_ENV | Fixed (Chunk 1 + startup re-check; `DATABASE_URL` required; `.env` resolution CWD-independent) |
| M8 | Manual server config not persisted | Fixed (Chunk 1) |
| M9 | Repair creation no idempotency key | Fixed (Chunk 1) |
| M10 | Return creation no idempotency key | Fixed (Chunk 1) |
| M11 | UTC-based `today()` business dates | Fixed (Chunk 1 / 1.5 — `today_local` / `todayLocal`) |
| M12 | Old sales list overwrote newer filter results | Fixed (Chunk 1) |
| M13 | Opening second sale showed first sale lines | Fixed (Chunk 1) |
| M14 | CLIENT identity lookup outside API timeout | Fixed (Chunk 1) |
| M15 | Machine info cache no promise lock | Fixed (Chunk 1) |
| M16 | Raw 422 JSON shown in toast | Fixed (Chunk 1) |
| M17 | Recovery-code rate limit loaded all audit rows | Fixed (Chunk 3C-1 — indexed/optimized) |
| M18 | Recovery code not scoped to target user | Fixed (Chunk 1) |
| M19 | `change_password` did not revoke other sessions | Fixed (Chunk 1) |
| M20 | Migration 0032 irreversibly nulls purchase payment_method | Documented intentional (Requirements 08: purchases no longer record a payment method) |
| M21 | Inconsistent FK index coverage on repair/return paths | Fixed (migrations `0047` / `0050`) |
| L1 | Widespread `any` in API calls | Open (low, backlog — response typing improved where touched) |
| L2 | JWT stored twice in localStorage | Fixed (Chunk 1 — single token store) |
| L3 | Approval ID echoed in error toast | Open (low, backlog) — approval reuse is already prevented by H8 binding |
| L4 | Dead-code idempotency-key regeneration in RepairForm | Open (low, backlog) |
| FP1 | Claimed customer history branch ownership bug | Rejected — customers are global; queries branch-scope sales/settlements/repairs |

### 5.2 Requirements v2.0 audit (Chunk 38) + remaining audit items

| Area / Item | Status |
|---|---|
| Exchanges (atomic return + replacement + link) | Closed — Chunk 4/40 + Chunk 11 E2E |
| Shift End vs Day End | Closed as documented deviation **D-06** (Section 4 above) |
| Credit sales & settlements | Closed (Admin-only credit, settlement not new revenue, customer history) |
| Targets | Closed (progress history field fix; profit targets hidden from Cashier) |
| Warranty types & claims | Closed — Chunk 3/28/39 (warranty write-off posts stock movement + ledger LOSS) |
| Customer history | Closed (sales, returns, repairs, warranty, settlements) |
| **D-06** Shift End auto-close | **Documented deviation — no auto-close** (Part A of Chunk 11) |
| **T-01** Playwright E2E acceptance suite | **Done** — `frontend/e2e/` (33 acceptance tests) + CI step |
| **T-03** Restrictive Tauri CSP | **Done** — `desktop/tauri/tauri.conf.json` `app.security.csp` only |
| **T-04** Update docs | **Done** — this file, `README.md`, `docs/DEPLOYMENT_CHECKLIST.md`, `docs/E2E_TESTING.md` |

**T-03 CSP final string:**

```
default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline';
img-src 'self' data: blob: http: https:; font-src 'self' data:;
connect-src 'self' http: https: ipc: http://ipc.localhost;
frame-src 'self' blob: data:; object-src 'none'; base-uri 'self'; form-action 'self'
```

Rationale: production build has no inline scripts (`script-src 'self'`); React inline `style` attributes require `style-src 'unsafe-inline'`; shop logos use base64 data URIs (`img-src data:`); LAN API/discovery uses HTTP (`connect-src http: https:`); Tauri v2 IPC needs `ipc: http://ipc.localhost`; print/preview iframes use same-origin/about:blank (`frame-src 'self' blob: data:`); no WebSockets/EventSource are used by the frontend. `app.windows` was not modified (Chunk 10b owns that section).

---

## 6. HOW TO TEST

### Backend (pytest)

```powershell
cd backend
python -m pytest -q
```

Requires PostgreSQL and `backend/.env` pointing at a database whose name contains `test` (default `lovely_tech_test15`). Root `conftest.py` refuses non-test DB names. Baseline for Chunk 12 / v1.1.0: **733 passed** (729 existing + 4 release-version assertion tests), 3 warnings.

### Frontend (Vitest + production build)

```powershell
cd frontend
npm test -- --run
npm run build
```

Baseline for Chunk 12 / v1.1.0: **38 files / 309 tests passed**; production build succeeds.

### End-to-end (Playwright Chromium headless)

```powershell
# from repository root, with PostgreSQL running and backend/.env present
python scripts/e2e_prepare_db.py --reset
cd frontend
npx playwright install chromium   # first time only
npm run e2e
```

Playwright starts its own backend (port 8010) and Vite dev server (port 5170)
using the isolated `lovely_tech_e2e_test` database. It never connects to
`lovely_tech_pos` or `lovely_tech_test15`. See `docs/E2E_TESTING.md` for the
coverage map, CI details, environment overrides and how to add tests.

---

## 7. DEPLOYMENT / UPDATE NOTES (SHOP)

Official sequence for any update: **backup → verify → migrate → start**.
Full checklist: `docs/DEPLOYMENT_CHECKLIST.md`; disaster recovery and LAN
installation: `docs/DEPLOYMENT_DR.md`.

1. On the current SERVER app: Admin → Backup → **Create Verified PostgreSQL Backup** → confirm local state **VERIFIED** (optionally run **Run Restore Drill** on a fresh backup).
2. Run the migration path on a test copy first (`alembic upgrade head` on a test-named database) before production.
3. On the shop SERVER, install the new release; the bundled backend runs migrations before serving traffic. If migration fails the backend exits and does not serve a half-migrated database.
4. Verify `GET /api/v1/health`, sign in, run a smoke test sale, check reports, Day End, Reload & SIM, profit report.
5. Rollback: restore the pre-deploy verified backup if migration/verification fails.
6. CLIENT laptops: DHCP reservation (or static IP) for the SERVER; Windows Firewall Private profile inbound TCP **8000** and UDP **47891** (plus UDP **5353** if mDNS discovery is used).

---

## 8. TEST DATABASES / SAFETY

- `lovely_tech_test15` — backend pytest database (`backend/.env` points here)
- `lovely_tech_e2e_test` — dedicated Playwright E2E database; `scripts/e2e_prepare_db.py --reset` only drops a database whose name contains both `e2e` and `test`
- `lovely_tech_pos` — production-like database; **never** connect tests, E2E or seed scripts to it
- Root `conftest.py` blocks pytest runs on any non-test DB name
- `scripts/_db_safety.py::assert_safe_target()` guards bootstrap/seed scripts (require `LTPOS_ALLOW_NON_TEST_DB=1` + explicit approval for non-test targets)

---

## 9. BACKLOG / DEFERRED (post-1.1.0)

- Chunk 12 Final: v1.1.0 version bump, release notes and docs done; EXE build/final CI + production update pending boss manual test
- Low audit residuals: M6 (setup status DB error handling), L1 (response typing), L3 (approval ID echo), L4 (dead-code idempotency key regeneration)
- M5 ImportMapping persistence deferred post-1.1.0 (0035 placeholder documented; legacy import tables bootstrapped on fresh install)
- Warranty redesign (per-purchase-batch warranty period, WTY00001 6-step workflow, supplier resolution options, supplier dashboard) deferred post-1.1.0; audit bugs W-01 to W-04 fixed
- Hardware tests (power-cut, LAN concurrency, ESC/POS printer, barcode scanner), npm audit, real-install smoke
- Docs translations/updates beyond the English Chunk 11 docs

---

## 10. VERSION HISTORY

- v0.1.0 – Backend foundation (Chunks 1–3)
- v0.2.0 – UI foundation (Chunks 4–6)
- v0.3.0 – Bug sweep + redesign (Chunks 7a–7c)
- v0.4.0 – Full feature set (Chunks 8–11)
- v0.5.0 – Phase 2 DR complete (Chunks 12–15b)
- v0.6.0 – Security + UI overhaul complete (Sessions 1A → 3D-4)
- v0.6.1 – Chunk 16: World Standards + receipt format revision
- v0.6.2 – Chunk 18: auto backup + GDrive + backup UI + drill
- v0.6.3 – Chunk 19: Windows autostart + update checker
- v0.6.4 – Chunk 20: error logging + crash report panel
- v1.0.0 – Release-ready base: backend auto-migrate, autostart hardening, GitHub Actions Windows installer pipeline (head `0061_saved_reports` at Chunk 30b; later feature chunks advance schema to `0072_held_bills`)
- **v1.1.0 (current, 2026-12-17)** – Feature release: Chunks 1–11 merged — security/returns/timezone/repair/day-warranty/FIFO corrections, medium audit fixes, discovery fixes, IMEI verification, item foundation, unit tracking, Reload & SIM, consumables/damage-loss, profit separation, Hold Bill, UI polish, custom title bar + one-shot close (Chunk 10b), D-06 deviation docs, Playwright E2E suite + CI, Tauri CSP, documentation. Migration head `0072_held_bills`. Release notes in `RELEASE_NOTES.md`; ready for production update pending final CI + boss manual test.
- **Chunk 14 (2026-12-19)** – SERVER backend keep-running on frontend close (detached spawn, `LTPOS_PARENT_PID` omitted for SERVER), CLIENT one-shot close preserved, new Rust `shutdown_server_backend`/`restart_server_backend`/`backend_status` commands + file audit log (`backend-control.log`), Tauri-only launch `/health` probe/reconnection, Admin + SERVER **Server Controls** card with re-auth modal, NSIS pre-install/uninstall `taskkill` hooks, Task Scheduler (Chunk 19) verified unchanged.

END OF PROJECT STATE
