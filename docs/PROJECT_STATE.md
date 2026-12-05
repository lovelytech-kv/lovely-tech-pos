# LOVELY TECH POS — MASTER PROJECT STATE

**Last Updated:** 2026-12-05 (Chunk 30b — GitHub Actions release pipeline)
**Version:** 1.0.0 | Migration: `0061_saved_reports` (head)
**Status:** v1.0.0 release pipeline. Main includes Chunk 30a (backend auto-migrate + autostart hardening). Chunk 30b (`.github/workflows/build-release.yml`) builds the backend EXE + Tauri app + NSIS installer on `windows-latest` and publishes tagged releases.
**System NOT live** — shop using manual method. No real customer data. Production DB `lovely_tech_pos` = test data (352 users, mostly TEST_* prefixed).

---

## 1. PROJECT OVERVIEW

**Product:** Mobile phone repair shop POS. Offline-first, LAN, 1 server laptop + 1-3 client laptops on Windows (Tauri 2).
**Owner:** Lovely Tech (Sri Lanka).

**Stack:**
- Backend: FastAPI + Python 3.13 + PostgreSQL 18 + SQLAlchemy 2 + Alembic
- Frontend: React 19 + Vite 7.3.8 + Tailwind v4 + TS 5.9
- Desktop: Tauri 2

---

## 2. LOCATIONS

**Repo:** https://github.com/lovelytech-kv/lovely-tech-pos (main = `d2fed2f`)
**Local:** `C:\lovely-tech-pos\`
**Docs:** `docs/PROJECT_STATE.md` (this file), `docs/audit-2026-11-17.md` (42 findings)
**Backups:** `C:\lovely-tech-pos-backups\` (chat exports, dumps), `C:\ProgramData\LovelyTechPOS\backups\` (.ltbak), `wal_archive\`, `pitr_base\`
**Test DB:** `lovely_tech_test15` (`.env` points here)
**Health:** `curl http://127.0.0.1:8000/api/v1/health`

---

## 3. GIT STATE

**main = `bad1c4b`** — Chunk 30a merged (backend auto-migrate + Tauri/schtasks autostart hardening)

**Branches (recent):**
- `main` (production) — at `bad1c4b`
- Current: `chunk-30b-github-release` — GitHub Actions Windows release pipeline
- Merged: `chunk-18a-auto-backup`, `chunk-18b-backup-ui`, `chunk-18c-backup-mgmt`, `chunk-19-startup-update`, `chunk-20-error-logging`, and the Chunk 30a autostart/auto-migrate work
- Historical: `chunk-17a-ledger`, `chunk-17b-reports`, `chunk-17c-restore-drill`, `chunk-17d-drill-fix`, `chunk-17e-cleanup`, `chunk-16-*` (all merged)

**Next branch:** `chunk-30b-github-release` (created from `bad1c4b`)

---

## 4. COMPLETED SESSIONS (2 weeks of work, ~200 commits total)

### Security Hardening (Sessions 1A-1B-2-3A)
**29 audit fixes from 42-finding audit.** Commits: `efbf011` merge.
- 1A: C1 documents search, H1 login race, H3 logout scope, H4 absolute expiry, H5+H12+M19 password revoke, H6 session settings reauth, H11 recovery atomic, M18 code scope, M1 no session lock, M16 readable 422, L2 token strip
- 1B: H2 role reauth, H7 LTPOS_TRUST_LAN flag, H8 approval replay, H9 setup localhost+lock, H16+H18 XSS chain (escapeHtml + sessionStorage token), M7 APP_ENV validation
- 2: H10 FIFO race, H13 pg_restore engine dispose, H14 CLIENT fail-closed, H15 report export routing, H17 AbortSignal timeout, M8 manual server persist, M9 repair idempotency, M10 return idempotency, M12+M13 sales sequence guards, M14 identity timeout, M15 promise cache
- 3A: E6 reports auto-load, E11 returns search, E4 offline error, C6 cashier read-only, Receipt shop name+logo, E3 backup retry, E2 add item button

### Session 3B-1 — UI fixes (`acd3093`)
E2-nav Items tab label, Returns condition selector, Returns Enter key, Cashier Profit hidden, B1 lockout HTTP 423, D6 404 favicon, TEST_* cleanup script (not run)

### Session 3B-2 — POS Customer Flow (`b51bb40`)
CustomerPickerModal + quick-add, SalesTab customer strip, receipt customer line, history filter, auto-print line items, cashier admin options hidden

### Session 3B-3 — UI Foundation (`0d04c4b`)
Design tokens, collapsible sidebar (default collapsed, persisted), AppHeader with active tab name + 24h clock, receipt footer "Software by Lovely Tech · {phone}", header bug fix (`item.key` lookup)

### Session 3B-4 — Inventory Redesign (`3197fd5`)
Card grid (Square/Loyverse style), search/filter, grid/list toggle, modal form, header clock 12h. Emergency fix: purchases.payment_method schema drift (test15 + prod)

### Session 3B-5 series (40 commits, merged `9bcb269`)
**Purchases Redesign + Role Logic + CRUD:**
- Migration 0046: `items.buy_cost`, `items.needs_admin_review`, `items.low_stock_threshold`, partial index
- Qty bug fix, full line-entry redesign, history + detail, remove-line, quick-add supplier, item search
- Role buy cost (cashier hidden, admin visible), needs_admin_review flag, admin review queue
- Inline category/type creation, Categories/Types CRUD, Items soft-delete + reactivate
- Duplicate name blur check, history search by item, queue tiles promoted, widget renamed
- Smoke 8/8 PASS

### Session 3B-4c — Dead search removal (`1ca62e8`)
Removed dead header search input + Ctrl+K handler. 10 CSS locations cleaned.

### Session 3C-1 — Audit mediums (`df9686a`)
M2 audit log gaps, M3 N+1 queries (selectinload), M4+M21 FK indexes (migration 0047), M5 0035 placeholder documented, M11 todayLocal rollout (7 files), M17 recovery rate-limit query indexed

### Session 3C-2 + 3C-2a — Invoice Template Editor (`9f93f05`)
- Migration 0048: `invoice_templates` table (UUID PK, 12 toggles, partial unique index one-default-per-paper)
- 7 CRUD endpoints + audit, `GET /invoice-templates/default?paper_size=`
- Shared `receiptTemplate.ts` (deduplicated builders), locked footer enforced
- Full-screen editor modal (from 3D-1) with live preview iframe
- A5/A6 paper sizes
- 3C-2a: developer phone independent (`LTPOS_DEVELOPER_PHONE=0770290008`), clear Subtotal/TOTAL/Change labels, SKU formatting, normal (non-italic) footer

### Session 3D-1 — Receipt Enh + Popup Toast (`44b487a`)
- Migration 0049: `logo_monochrome`, `show_payment_method`, `show_cashier`, `show_customer_notes` (all default false)
- Canvas B&W logo helper + cache, SaleOut extended (payment_method_summary, cashier_name, customer_notes)
- Popup toast module (`popupToast.ts` — in-window rendering for 5 popup sites)
- Editor moved to full-screen modal (SettingsPanel compact card + manage button)
- A5/A6 paper CSS, editor toggles for new fields

### Session 3D-2 — Final UI Polish (`32a79c5`)
- CSS non-UTF-8 fix, Category Manager → Items workspace modal (admin-only)
- Item Type Code auto-handle (Advanced toggle), Reactivate soft-delete UI + endpoint
- Low stock threshold in grid chips (green/yellow/red per-item), editor field
- SVG sidebar icons (`NavIcon.tsx` — 18 stroke SVGs), sales screen polish (payment CSS fix, empty cart state, green Complete Sale, sticky Total Due footer), cross-tab token consistency

### Session 3D-3 — Modern Refinement (`fe56768`)
Glass-lite cards + layered shadows, accent glow on active nav icons, header clock accent pill + icon, micro-animations (fadeIn/modalEnter/targeted button lift, prefers-reduced-motion), sales sticky Total Due + Complete Sale footer, reactivate button ↻ icon + green tint, stock chip 2-line labeled tooltip

### Session 3D-4a-1 + 3D-4a-2 — Icon Family + Foundation (`93e2d66`)
- Icon.tsx with 80 `IconName` SVGs (stroke-based, currentColor, 18×18, fallback circle-question)
- 229 Icon instances across 38 files, 0 control glyphs remaining
- Button hierarchy: `.btn-primary/secondary/ghost/danger/success` + `.btn-sm/.btn-lg`
- Design tokens: `--font-sans`, `--leading-*`, `--text-2xs`, `--radius-full`, `--color-*-hover`
- Rollup 4.64.0 → 4.68.9 upgrade (tree-shaking restored, build 5.66s)

### Session 3D-4b-1 + 3D-4b-2 + 3D-4b-3 — Final Polish (`4173dd7`)
- `.data-table` + wrap/compact/interactive/wide + `.num`/`.actions` (7 tables migrated)
- Button specificity fix: `button.btn-*` scoping (0,1,1) beats legacy `.panel button` (0,1,1) by source order
- 15 hardcoded hover colors → tokens (light darkens accent, dark lightens)
- Header split date/time pills (time dominant 18px bold + accent glow)
- Theme toggle = **segmented 3-way (Light | Auto | Dark)** ← **LOCKED PREFERENCE**
- Icon glow: white halo on filled primary, accent glow on card edit/reactivate hover, modal close glow, empty state glow
- Cross-tab: 12 inconsistencies fixed (page gaps, card radius, typography, `.v0-main` padding)
- Legacy destructive → `.btn-danger` (13 migrated), inline ghost cancels → `.btn-ghost` (2), `.btn-sm` adoption (33 uses)
- World-standard pass (17 fixes: hardcoded cleanup, card radius tokens, no unwired handlers)
- Small fixes: modal close glow, Sales History filter active/inactive, Warranty button height, Stock gap+hierarchy, Backup/Restore Restore=danger
### Chunk 16 — World Standards + Post-Regression Fixes (2026-11-30)
**Merged to main:** `c605c56` (merge) + `2bb0a86` (snapshot regen). Test Worker 31 PASS / 3 non-blocking / 0 BLOCKED. User smoke 8/8.

**Chunk 16 core (~4 hrs):**
- Schema drift guard: `scripts/generate_schema_snapshot.py` + `scripts/check_schema_drift.py` + `scripts/expected_schema.json` (read-only, catches 0032-style column drift)
- Migration `0050_fk_indexes`: 79 FK indexes (idempotent, downgrade tested, no cascade changes)
- JSON structured logging + `RequestContextMiddleware` (request_id, user_id, redaction)
- NTP sync (stdlib SNTP, measure-only) + `/api/v1/system/time`
- Frontend server-time correction (`nowServer()`, `todayLocal()` uses it, drift banner)
- Graceful degradation: server-offline banner, `/health` DB ping (503 when down), fail-closed CLIENT routing

**Chunk 16b (~1.5 hrs):** Purchase supplier optional; Migration `0051_receipt_tendered` + toggle; `today_local()` backend date fix; health version → 0.6.0

**Chunk 16c (~1 hr):** Tendered amount fix (was bill total); dark-mode sidebar header/footer contrast fix

**Chunk 16d (~1.5 hrs):** Receipt format `TOTAL AMOUNT` / `Cash` / `Card` / `Online Transfer` / `Balance`; Migration `0052_invoice_show_balance`; two independent editor toggles; sidebar/header token sweep; dedupe old `show_payment_method` summary

**Merge-fix (~30 min):** Resolved 3 conflicts (`.env.example`, `config.py`, `styles.css` — union strategy); regenerated stale snapshot
---

### Chunk 17a — Movement Ledger + Backfill (2026-12-01)
**Merged to main:** `c006b65`. Test Worker 51 PASS / 2 non-blocking / 0 BLOCKED. User smoke 5/5. Reconcile CLEAN.

**Scope (~5 hrs, backend-only):**
- Migration `0053_ledger_entries`: append-only ledger table (17 columns, CHECK constraints, unique expression index preventing double-post)
- `services/ledger.py` (732 lines): 12 movement builders + `post_ledger_entries()` (INSERT ON CONFLICT DO NOTHING, never commits — atomic with source)
- Hooks: sales, void, returns, expenses (approval), other_income, credit_settlements, repair_payments, repair_delivered, repair_cancelled, damage_loss, day_end_reload, other_cash_in, purchase_cost_completed
- `scripts/backfill_ledger.py`: idempotent historical backfill (204 initial rows)
- `scripts/reconcile_ledger.py`: read-only verification against operational tables
- `GET /api/v1/ledger/summary`: admin-only, read-only
- Regenerated `scripts/expected_schema.json` to 69 tables

### Chunk 17b — 4 Report UIs + entry_date fix (2026-12-01)
**Merged to main:** `c006b65`. Test Worker 51 PASS / 2 non-blocking / 0 BLOCKED.
- Migration `0054_ledger_entry_date_local` — entry_date = Asia/Colombo local date
- `/ledger/summary` extended: cash_flow (Cash/Card/Online/Total × In/Out/Net), profit.by_day, cash_in_hands.by_day
- 4 report UIs (Profit replaced + Cash Flow + Cash In Hands + Cash Drawer) — dropdown pattern, admin-only
- Backend tests: 17 new ledger tests (all pass)
- Legacy `ReportService.sales_summary` deprecated, kept for Home dashboard + comparison
- Q5=A (replace Profit UI calculation with ledger), Q6=A (all reports admin-only), Q8=A (backfill migration 0054)

### Chunk 17b-fix — Production safety guard (2026-12-01)
**Same merge as 17b.** `scripts/_db_safety.py` with `assert_safe_target()`. `bootstrap_security.py` + `cleanup_test_users.py` gated. Read-only scripts print target DB. Triggered by 17b incident (worker ran bootstrap_security without LTPOS_ENV_FILE → targeted pos DB → 2 users created, cleaned up immediately).

### Chunk 17c — Restore drill + env hardening + test fix (2026-12-02)
**Merged to main:** `9dff2ee` (with 17c-fix). Test Worker 44 PASS / 2 FAIL (P1 drill audit_log bug, P4 mobile nav break).
- `scripts/restore_drill.py` — automated restore into `lovely_tech_restore_test`, row-count + 5 spot-check + alembic + schema drift + elapsed
- `docs/restore-drill.md` (Sinhala + English), `docs/release-checklist.md`
- `test_purchase_contract.py` fixed (stale hasattr assertion → service contract test)
- Triggered by 17c incident (test run from repo root → config fallback → pos DB → 3 login_events audit rows, append-only, cannot delete — documented artifacts)

### Chunk 17c-fix — CWD-independent config (2026-12-02)
**Same merge as 17c.** Root cause closed:
- `config.py`: `.env` resolved relative to `backend/` (CWD-independent), `database_url` required (no default), refuse if no `.env`
- Root `conftest.py` + `backend/conftest.py` shim — refuse non-test DBs
- `backend/.env.example` safety header
- 10 cases verified (from any CWD, no env, LTPOS_ENV_FILE override, prod refusal)

### Chunk 17d — Drill audit_log fix + key rotation + nav (2026-12-02)
**Merged to main:** `adfcb07`. Test Worker 45 PASS / 1 FAIL (stale test assertion, fixed in 17e).
- `audit_log` + `login_events` capture-at-dump-start (tolerance 5) — drill PASS on fresh backup, FAIL on stale
- `POS_EMERGENCY_KEY` rotated; `.env.example` = CHANGE_ME placeholder (old key in git history b917757, dead)
- Mobile "More" nav toggle at ≤900px — all 18 screens accessible
- Backup page: relative timestamps, last drill status, >30-day overdue warning, `/backup/last-drill` endpoint
- RESTORE_DRILL_PASS/FAIL audit rows

### Chunk 17e — Test fix + drill retry + UX polish (2026-12-02)
**Merged to main:** `3e7478c`. User smoke 12/12 PASS.
- `test_cashier_backup_status_shows_only_status_and_time` assertion updated for `last_drill` field
- Drill `dropdb` retry: 3 attempts (0.5s, 1.0s backoff), tested 3 scenarios
- `backend/.env.backup` deleted (old key copy)
- Backup page: fetch error distinct from never-run, warning contrast AA both themes, clean row format
- `/health` includes `"build": "<git-sha>"` — verify restart took effect

**Worker judgment calls (all approved):**
1. Damaged return: COGS_REVERSAL + LOSS (nets to zero — original cost once)
2. Refund cash per ReturnPayment (not completion) — supports partial refunds
3. Damage restock reversal via EXPENSE_REVERSAL
4. Repair revenue = Repair.final_amount (matches existing report)
5. Reconciliation formula corrected (my spec oversimplified — worker built true formula)
6. Historical voided sales backfilled as sale + reversal pair
7. entry_date UTC — flagged for 17b fix (Sri Lanka local date)

**17b follow-ups:**
- entry_date UTC → Sri Lanka local (16b class bug)
- Existing Cash In Hands includes reloads (wrong per §11) — align to ledger semantics
- 4 report UIs (Profit, Cash Flow, Cash In Hands, Cash Drawer)
- Restore drill procedure
- test_purchase_contract investigation
- Add backend tests for ledger_entries (currently manual QA only)

### Chunk 18a + 18a-fix — Auto Scheduled Backup + GDrive Upload (2026-12-02)
**Merged to main:** `96f9e0d`. Test Worker 47 PASS / 3 FAIL (A3 snapshot drift, I2 drill false-fail, J5 test15 pollution — A3+I2 fixed in 18b Phase 0).
- Migrations: `0055_backup_schedule`, `0056_backup_upload_queue`, `0057_backup_schedule_slot`
- Services: `backup_schedule.py` (validation + catch-up slot logic), `scheduled.py` (runner + advisory lock 77018), `gdrive.py` (rclone wrapper, download-back verify, error mapping)
- API: `/backup/schedule` GET+PUT, `/backup/gdrive/test-connection`, `/backup/gdrive/status`, `/backup/status/plus`, `/backup/run-now`, `/backup/upload/retry/{id}`, `/backup/upload/retry-all-abandoned`
- **T1-T5 hardening (18a-fix):** SERVER role gate, always-download SHA verify (no rclone sha256sum), manual retry endpoints, orphan backup reconciliation, slot-based missed-run detection
- Scheduler: advisory lock 77018, 60s tick, catch-up with cooldown, orphan reconciliation, 10-attempt backoff (5m→24h), ABANDONED after 10 fails
- **Q9=In-App Guided Setup (rclone manual once + UI status), Q10=configurable schedule via DB, Q11=ShopName/YYYY/MM folders, Q12=banner + dashboard alerts**

### Chunk 18b + 18b-fix — Backup UI + Packaged-Safe Drill (2026-12-03)
**Merged to main:** `1ae60e0`. User smoke 14/15 PASS (2 N/A for retry — no failed rows).
- **Phase 0:** `expected_schema.json` regenerated for 0057 (moved to `backend/app/backup/` for packaged-mode)
- **Settings UI:** GDrive connection card (Not Connected/Connected/Failed states — no false positive), Test Connection with real backend error, remote/folder inputs, schedule enable toggle + 24-hour time picker + "Sri Lanka Time (Asia/Colombo)", confirm-on-discard guard
- **Backup page:** dual Local/Google Drive status columns (never conflated), summary cards, Retry Upload (single + bulk), Restore Drill button (UI-driven, packaged-safe), fresh-backup-before-drill prompt (>6h stale), existing create/restore/PITR preserved
- **Dashboard:** Backup Status widget (local <24h green / 24-48h amber / >48h red; GDrive separate row; disabled = neutral gray; Cashier read-only)
- **18b-fix:** drill extracted to `backend/app/backup/drill.py` (importable, no Python subprocess in packaged EXE), `expected_schema.json` moved to package, CLI thin wrapper, fresh-backup UX
- **Docs:** `docs/gdrive-setup.md` (bilingual, no credentials) + `frontend/public/docs/` mirror
- **Tests:** 83 backup tests pass, 121 frontend (2 pre-existing startup-discovery fails), drill CLI unchanged

### Chunk 18c — Backup Management (2026-12-03)
**Merged to main:** `dc0cb3d`. Migration `0058_backup_deleted_at` — soft-delete columns + `CANCELLED` upload status.
- Backup delete (single) and bulk cleanup by age with **preview → execute** confirmation; local file + GDrive cascade; DB rows are **soft-deleted** (restore events/audit still reference them)
- `deleted_at` filters every active backup query; queue rows for deleted backups become `CANCELLED` (history kept)
- GDrive account-change guidance modal in Settings (manual rclone re-auth, no credentials stored)
- RBAC + theme polish; cleanup-remaining message kept truthful after partial failures

### Chunk 19 + 19-fix — Windows Autostart + GitHub Update Checker (2026-12-03/04)
**Merged to main:** `43a4bea` (19), `d2fed2f` (19-fix). No new migration (head `0058`); snapshot regenerated for 0058.
- **Autostart:** per-machine Windows registry (`HKCU\...\Run`) for CLIENT + backend commands; transactional set/unset with rollback; state is derived from the registry on read (stored setting cannot lie); Admin reauth + audit; autostart is per-machine, never mirrored by backup/restore
- **Update checker:** GitHub Releases API, 6-hour cache, semver comparison, graceful offline/no-release handling; SERVER-only background loop; manual admin check bypasses cache; never auto-downloads/installs
- **UI:** update-available banner + About/Updates card with release notes; Settings consolidation (Startup, Machine, Updates); login footer contrast + dark button border fixed in 19-fix
- **19-fix:** env vars accept **both** `LTPOS_*` and un-prefixed names (`AliasChoices`); forced check refreshes `checked_at`; toast wording mirrors backend state; schema snapshot 0058 regenerated

### Chunk 20 — Error Logging + Crash Report (2026-12-04)
- Migration `0059_error_logs`; public rate-limited frontend ingest; backend 500 capture; admin Error Logs panel (list/detail/resolve/bulk/cleanup); PII redaction; docs batched update
- Later migrations: `0060_user_preferences`, `0061_saved_reports`

### Chunk 30a — Backend auto-migrate + autostart hardening (2026-12-05)
- Packaged backend runs `alembic upgrade head` before uvicorn binds the port; failed migration exits instead of serving a half-migrated schema
- Fresh upgrade stages 0049 and bootstraps the legacy ImportMapping tables before 0050
- SERVER autostart uses a Task Scheduler `ONLOGON` task (`schtasks`); CLIENT uses `tauri-plugin-autostart` (HKCU Run)

### Chunk 30b — GitHub Actions release pipeline (2026-12-05)
- **Workflow:** `.github/workflows/build-release.yml` (`windows-latest`, Python 3.13, Node 20, Rust stable MSVC)
- **Trigger:** push tag `v*` (e.g. `v1.0.0`) or manual `workflow_dispatch`
- **Build order:** PyInstaller backend (`backend/dist/lovely-tech-backend/`) → Vite frontend → Tauri NSIS installer
- **Bundling:** `desktop/tauri/tauri.conf.json` copies the backend folder into installer resources (`../../backend/dist/lovely-tech-backend/` → `$RESOURCE/backend/`); `targets` is NSIS only
- **Startup:** new Tauri command `start_backend()` spawns `$RESOURCE/backend/lovely-tech-backend.exe` from `src/backend.rs` during setup; skips if `127.0.0.1:8000` (or `LTPOS_PORT`) is already serving; child is killed on app exit; AUTO mode spawns only when a deployment `.env` exists (CLIENT machines stay quiet); `LTPOS_EMBEDDED_BACKEND=0` disables / `=1` forces
- **Outputs:** installer artifact `lovely-tech-pos-windows-x64`; tagged builds create/update a GitHub Release with the NSIS `.exe`
- **Docs:** `docs/RELEASE.md` (Sinhala + English) — trigger, download, install, version bump, troubleshooting

## 5. LOCKED DECISIONS (50 items — DO NOT CHANGE)

### Original (1-12)
1. Shop UUID never regenerates — persists through backup/restore
2. Machine role ≠ User role (SERVER/CLIENT ≠ ADMIN/CASHIER)
3. CLIENT never creates local admin (uses SERVER credentials)
4. Rate limit: 5/5min per IP on verify-admin, 5 fails/10min on /setup/* (shared bucket, reset on success)
5. Full installer at END (Chunk 24) — no rebuild waste
6. PyInstaller `--collect-all` FastAPI/Pydantic/SQLAlchemy
7. Test DB for destructive tests (`lovely_tech_test15`)
8. Update checker via GitHub releases (not own server)
9. Recovery codes hashed, shown once
10. Emergency reset localhost-only + `POS_EMERGENCY_KEY`
11. 12 Quality Gates apply to every chunk
12. Test DB for setup/CLIENT flows

### Additions (13-30)
13. **`.ltbak` V2** (outer SHA-256 + Fernet) — V1 read preserved forever
14. **PITR restore = manual PowerShell** — UI never auto-executes
15. **Test cluster 5433 manual `pg_ctl`** (not Windows service — port hijack risk)
16. **H7 (LAN HTTP)** accepted risk with `LTPOS_TRUST_LAN` env flag
17. **Worker tool = opencode + DeepSeek V3/V4.1** (DeepSeek default; Gemini free tier rate-limited = unreliable)
18. **Worker = code only; tests via separate Test chat (DeepSeek new chat)** — smoke by manager
19. **Customer on sale = optional** (Walk-in default), phone primary, both-empty rejected
20. **Buy cost = admin-only** (cashier completely hidden), admin review queue for cashier-created
21. **Image upload = DEFERRED post-v1.0** (not needed go-live)
22. **Item card display = category-color placeholder + initial** (no image)
23. **`.ltbak` V3 image backup = DEFERRED** (V2 current)
24. **Low stock threshold** (migration 0046) — grid display color chips + editor field
25. **Invoice templates = UUID PK** (not serial) — matches audit `entity_id`
26. **Locked footer = "Software by Lovely Tech · {LTPOS_DEVELOPER_PHONE}"** — env var default `0770290008`, no DB column, no API, no UI edit
27. **Theme toggle = segmented 3-way (Light | Auto | Dark)** — **permanent design base for mode selectors**
28. **Button hierarchy = `.btn-primary/secondary/ghost/danger/success` + `.btn-sm/.btn-lg`** — `button.btn-*` scoping beats legacy rules
29. **Icon family = `Icon.tsx` (80 SVG names)** — no Unicode/emoji in controls; `currentColor`, 18×18, stroke 1.75
30. **Rollup 4.68.9** — tree-shaking enabled (workaround removed after upgrade)
31. **Dev npm vulnerabilities (5)** — deferred to Chunk 24 (installer prep), production clean
32. **Frontend dist gitignored** — rebuild after frontend changes; Tauri installer (Chunk 24) rebuilds from latest source
33. **Receipt format (locked)** — `TOTAL AMOUNT` / `Cash` / `Card` / `Online Transfer` / `Balance` (Sri Lankan standard). Cash = amount customer handed over (not bill total). Balance = paid − bill (shows even if 0). Two independent editor toggles (`show_tendered` = payment breakdown, `show_balance` = balance line). Old `show_payment_method` summary suppressed when `show_tendered` is ON.
34. **JSON structured logging (locked)** — every backend log line is JSON with `request_id` + optional `user_id`; tokens/passwords/PII redacted. `X-Request-ID` header echoed on responses.
35. **NTP time sync (locked)** — measure-only, never auto-adjust OS clock. `/api/v1/system/time` exposes offset. Frontend `todayLocal()` uses server time; drift banner when > 5 min.
36. **Movement ledger (locked)** — `ledger_entries` append-only table (0053). Every financial event posts ledger rows atomically with source transaction. `post_ledger_entries()` uses INSERT ON CONFLICT DO NOTHING; no UPDATE/DELETE paths. Ledger is source of truth for profit/cash reports.
37. **Ledger reports (locked)** — Profit / Cash Flow / Cash In Hands / Cash Drawer (admin-only). Dropdown selector (existing Reports tab pattern); simultaneous panels = Phase 5 backlog. Cash In Hands excludes reloads (per §11); reloads only in Cash Drawer.
38. **entry_date = Sri Lanka local (locked)** — ledger `entry_date` uses Asia/Colombo date (0054 migration). Matches `today_local()` from 16b.
39. **Restore drill (locked)** — `scripts/restore_drill.py` into `lovely_tech_restore_test` only. Q2 manual drill (row-count + 5 spot-check + elapsed). Auto-scheduled drill = Phase 5. `DROP DATABASE` retries 3×.
40. **Env resolution (locked)** — `.env` resolved relative to `backend/` (CWD-independent). `database_url` required (no default). Test DBs must contain "test" in name (root `conftest.py`). Seed/cleanup scripts gated by `assert_safe_target()`.
41. **Backup schedule (locked)** — migration 0055, one config per branch, `enabled=false` default (user must opt in), `schedule_time=23:00` default (Sri Lanka), configurable via Settings UI (admin+reauth). Slot-based missed-run catch-up (migration 0057 `last_scheduled_slot_at`).
42. **GDrive upload queue (locked)** — migration 0056, 10-attempt backoff (5m→24h), ABANDONED after 10 fails, manual retry endpoints, orphan reconciliation each tick (30d window, 5/tick).
43. **Advisory lock 77018 (locked)** — single session holds lock throughout scheduled+manual backup. Manual + scheduled use same lock. Exception-safe release in finally.
44. **SERVER-only scheduler (locked)** — `_machine_role()` gate in main.py lifespan. CLIENT returns 503 on `/backup/schedule`, `/backup/gdrive/*`, `/backup/run-now`, `/backup/upload/retry*`.
45. **Packaged-safe drill (locked)** — `backend/app/backup/drill.py` (importable). `scripts/restore_drill.py` = thin CLI wrapper. No `sys.executable` subprocess to self. `expected_schema.json` lives in `backend/app/backup/` (must be in PyInstaller bundle).
46. **Error logging design (locked)** — `error_logs` is separate from `audit_log`. Audit answers "who changed what"; error rows are high-volume operational telemetry with their own resolve workflow. Frontend `source=FRONTEND`; server 500 handler writes `source=BACKEND`. Ingest endpoint is **public** (login-screen crashes) and only accepts `FRONTEND` rows.
47. **Error ingest rates (locked)** — 30 events/min per IP in-memory (`app/core/error_rate_limit.py`, independent from backup limiter); frontend debounce 1/sec + hard cap 50/session; failed POST is silent and never retried in a loop. Ingest returns 200 immediately and writes in a background task.
48. **Error cleanup policy (locked)** — Admin may delete only rows that are **resolved AND older than 30 days** (default; `older_than_days` 1-3650). Unresolved errors are never auto-deleted. Single/bulk resolve require ADMIN_PANEL + admin reauth; cleanup is admin-only (strictly resolved-only) and audited.
49. **Error PII redaction (locked)** — no passwords, tokens, full customer records. Frontend and backend both scrub bearer tokens, `password=/token:` key-values, e-mails, and sensitive context keys (customer/phone/address/email/nic/note) before insert; context >16 KB is stored as a summary; stack/message capped (5 KB / 20 KB).
50. **Error logging in packaged EXE (locked)** — no subprocess and no new dependency. Backend writes via SQLAlchemy into the same PostgreSQL; frontend posts over the existing LAN API (CLIENT resolves the remote SERVER). If the DB/API is down the logger fails silently, so a crash cannot cascade.
---

## 6. 12 QUALITY GATES (MANDATORY)

G1 validation | G2 client+server sync | G3 modal safety | G4 loading state | G5 error handling | G6 idempotent migrations | G7 atomic ops | G8 audit log | G9 edge cases | G10 real browser | G11 cross-theme | G12 regression

---

## 7. WORKER WORKFLOW (locked)

**Tools:**
- **Code worker:** opencode + DeepSeek V3/V4.1 (`/model` → deepseek-v3 or v4). No Gemini (free tier rate limits = mid-session hangs).
- **Test worker:** separate DeepSeek new chat (test-only, no code changes).
- **Manager (you):** DeepSeek/Claude/ChatGPT chat — plan, prompts, review only.

**Per session:**
1. Manager writes worker prompt (12 gates + scope + split rule)
2. User pastes to fresh opencode chat (new chat per session — context limits)
3. Worker executes → commits each phase → completion report
4. Manager reviews report → approves OR sends fix prompt
5. Smoke test (manager-guided, user runs, 5-15 min)
6. Merge to main
7. Test chat (separate) after every 2-3 sessions

**Branch strategy:**
- New branch per session (`chunk-N-name`)
- Merge to main with `--no-ff` (explicit merge commit for audit trail)
- Push after every merge

---

## 8. TEST DBS / SAFETY

- **`lovely_tech_test15`** = primary test DB (`.env` points here)
- **`lovely_tech_test10`, `test11`, `test13`** = older test DBs (safe to drop when clean)
- **`lovely_tech_pos`** = "production" but actually test data (352 users, mostly TEST_*). **System not live** = safe to touch with care. Read-only verify only for safety.
- **PITR test cluster** = port 5433, `C:\LovelyTechTest\pgdata_pitr_test` (manual `pg_ctl`)
- **Test users** = 350 `TEST_*` prefixed — cleanup script ready at `scripts/cleanup_test_users.py` (not run yet)

---

## 9. AUDIT REFERENCE

`docs/audit-2026-11-17.md` = 42 verified findings (1C+18H+21M+4L, 1 FP rejected).

**All addressed:**
- 1A/1B/2/3A sessions = C1, H1-H18, M1, M7, M16, M18, M19, L2
- 3C-1 = M2, M3, M4, M5, M11, M17, M21
- Deferred to Chunk 16 or later (documented in Section 11)

---

## 10. NEXT IMMEDIATE ACTION — Run the v1.0.0 release build

**Chunk 30b is complete on `chunk-30b-github-release`:** the Windows release pipeline builds the PyInstaller backend, Vite frontend, and Tauri NSIS installer on GitHub Actions. After merge, push a `v1.0.0` tag and verify the installer from the GitHub Release.

**Install steps and troubleshooting:** `docs/RELEASE.md` (Sinhala + English).

**Remaining before go-live:** Chunk 22 hardware testing (power-cut + LAN concurrency), Chunk 23 ESC/POS + barcode, Chunk 24 npm audit + real-install smoke, Chunk 25-26 deployment/DR/user docs.

---

## 11. CHUNK 16-26 ROADMAP (detailed scope)

| Chunk | Scope | Est. |
|---|---|---|
| **16** | ~~World Standards: NTP + JSON logging + FK audit + graceful degradation + schema drift check script~~ **DONE 2026-11-30** (`0050`, `0051`, `0052`) | ✅ |
| **17** | **Chunk 17 series — DONE 2026-12-02** | ✅ |
| **17a–17e** | ~~Movement ledger (0053/0054) + 4 reports + restore drill + safety hardening + UX polish~~ **DONE** (`3e7478c`) | ✅ |
| **18** | **Chunk 18 series — DONE 2026-12-03** | ✅ |
| **18a–18c** | ~~Auto backup + GDrive + backup UI + packaged-safe drill + backup management~~ **DONE** (`dc0cb3d`, migration `0058`) | ✅ |
| **19** | ~~Windows startup (autostart) + GitHub releases update checker + 19-fix~~ **DONE 2026-12-04** (`d2fed2f`) | ✅ |
| **20** | ~~Auto error logging (frontend + backend) + crash report panel~~ **DONE 2026-12-04** (`0059_error_logs`) | ✅ |
| **22** | Hardware testing 1: power-cut test, LAN concurrent | ~4 hrs |
| **23** | Hardware testing 2: ESC/POS printer, barcode scanner | ~4 hrs |
| **24** | ~~Tauri bundling + NSIS installer pipeline~~ **DONE 2026-12-05** (`build-release.yml`); real-install smoke + npm audit remain | ~2 hrs |
| **25** | Docs: Deployment + DR guide (Sinhala + English) | ~4 hrs |
| **26** | Docs: User + admin manuals | ~4 hrs |

**Deferred to post-v1.0:**
- Image upload + `.ltbak` V3 (image backup)
- mDNS auto-refresh on shop name change
- Multi-base-backup selector in PITR dialog
- WAL retention policy + base backup schedule
- Quarterly restore drill setup
- Defender pgdata monitor
- Admin reauth query-string → body migration
- Pagination for `GET /items/admin-list` (200-row cap)
- Full variant migration of remaining legacy buttons (purchases flow)

### Post-17 backlog (dedicated sessions):
- ITEM_EDIT drift fix (test15 cashier role missing permission) + test DB cleanup (865→931 e2e users) + startup-discovery.test.tsx fix + 6 non-ITEM_EDIT suite failures — one session before Chunk 24
- Reports UI simultaneous panels (dropdown → 4 panels) — Phase 5
- UI polish batch: Reports toolbar 800px, mobile nav vertical space, Cash/Day overflow, POS POS label, etc. — Phase 5
---

## 12. RESUME INSTRUCTIONS — New Manager Chat

**If this chat hits limit:**
1. Open new chat (DeepSeek/Claude/ChatGPT)
2. Paste THIS entire file + `docs/audit-2026-11-17.md`
3. Say: *"I'm continuing Lovely Tech POS. Chunk 18 series CLOSED (main `d2fed2f`, migration `0058_backup_deleted_at`), Chunk 19 CLOSED, Chunk 20 error logging in progress on `chunk-20-error-logging` (migration `0059_error_logs`). System NOT live. Next: finish Chunk 20, then Chunks 22-26 (hardware, installer, docs). Worker tool = opencode + DeepSeek V3/V4.1. Test chat separate."*
4. New manager will have full context.

**For worker sessions:** Fresh opencode chat per session. Include full context (PROJECT_STATE + current branch/HEAD).

**For test worker:** Separate DeepSeek chat (test-only, no code).

---

## 13. VERSION HISTORY

- v0.1.0 — Backend (Chunks 1-3)
- v0.2.0 — UI foundation (Chunks 4-6)
- v0.3.0 — Bug sweep + redesign (Chunks 7a-7c)
- v0.4.0 — Full feature set (Chunks 8-11)
- v0.5.0 — Phase 2 DR complete (Chunks 12-15b)
- v0.6.0 — Security + UI overhaul complete (Sessions 1A → 3D-4)
- **v0.6.1 — Chunk 16: World Standards + receipt format revision (2026-11-30)**
- **v0.6.2 — Chunk 18 series: auto backup + GDrive + backup UI + packaged-safe drill + backup management (2026-12-03)** — migrations 0055-0058
- **v0.6.3 — Chunk 19 series: Windows autostart + GitHub update checker + 19-fix (2026-12-04)** — no new migration; head 0058
- **v0.6.4 — Chunk 20: automatic error logging + crash report panel (2026-12-04)** — migration 0059
- **v1.0.0 — Release-ready: backend auto-migrate + autostart hardening + GitHub Actions Windows installer pipeline (2026-12-05)** — head `0061_saved_reports`; workflow `.github/workflows/build-release.yml` ← **CURRENT**

---

## 14. CRITICAL FACTS FOR NEW MANAGER

1. **System NOT live.** Shop uses manual method. No real customer data. Safe to touch production DB with care (but avoid destructive tests on it).
2. **Worker tool = opencode + DeepSeek V3/V4.1.** Not Gemini (rate limits). Not chat (context limits).
3. **Test chat = separate DeepSeek chat.** Code worker = code only. Test worker = tests only.
4. **Merge with `--no-ff`** + push immediately. **Never leave commits unpushed.**
5. **12 Quality Gates** in every worker prompt.
6. **Split rule:** if session hits 75% token budget, stop at natural boundary, partial report, continue in new chat.
7. **Real business software** — shop will use this daily for real money. Quality > speed.
8. **User's preferences locked:** theme toggle segmented 3-way, button hierarchy, glass cards + shadows, icon glow, customer optional, buy cost admin-only, locked footer.

### Chunk 16 facts (2026-11-30)
- **Migration head = `0052_invoice_show_balance`** — 0050 FK indexes, 0051 show_tendered, 0052 show_balance
- **Receipt format locked** — TOTAL AMOUNT / Cash / Card / Online Transfer / Balance
- **Test Worker workflow** — separate DeepSeek chat, produces A–H section report with evidence (screenshots + curl). Quality = excellent (caught mid-merge state in test run, saved hours)
- **Schema drift check** — `python scripts/check_schema_drift.py` must return `RESULT: CLEAN` before every merge
- **NTP measure-only** — never auto-adjust OS clock
- **Merge conflict pattern** — when main moved (Chunk 16) before branch merge (16b), `config.py` / `.env.example` / `styles.css` conflict. Resolution = union strategy. Always run `git diff --stat main..branch` before merge command.

### Chunk 17 series facts (2026-12-02)
- **Migration head = `0054_ledger_entry_date_local`** — 0053 ledger_entries, 0054 entry_date local
- **Ledger is append-only** — never UPDATE/DELETE application code. Migration 0054 is the only backfill exception
- **Reports tab = dropdown selector** (Profit/Cash Flow/Cash In Hands/Cash Drawer) — 4 simultaneous panels deferred Phase 5
- **`/health` includes `build` field** (git sha) — verify restart took effect; use when debugging "stale backend" issues
- **Restore drill** = `python scripts\restore_drill.py --force` — PASS in ~6s on fresh backup, FAIL on stale. Drill writes RESTORE_DRILL_PASS/FAIL audit rows
- **Config hardening** — `database_url` required, no default. Test DBs must contain "test" (root + backend conftest)
- **Safety guard pattern** — `scripts/_db_safety.py::assert_safe_target()` — reuse for any new seed/bootstrap script
- **Production incidents documented (system NOT live, zero real impact):**
  - 2026-12-01: 3 LOGIN_FAILED audit rows in `lovely_tech_pos.login_events` from e2e_admin_* attempts (append-only, cannot delete, harmless)
  - 2026-12-01: 2 test users created in `lovely_tech_pos.users` by bootstrap_security.py without LTPOS_ENV_FILE (deleted, 352 users restored)
- **POS_EMERGENCY_KEY rotated 2026-12-02** — old key in git history commit b917757 (dead, safe). Rotate again on deploy if git repo ever shared
- **Stale backend detection** — kill orphaned uvicorn workers before restart: `Get-Process | Where-Object {$_.ProcessName -eq 'python'}`. `/health.build` confirms which sha is running
- **Full backend suite baseline** — `test15` has ~350 e2e users (pollution from repeated tests). Not blocking, cleanup session planned before Chunk 24

### Chunk 18 series facts (2026-12-03)
- **Migration head = `0057_backup_schedule_slot`** — 0055 schedule config, 0056 upload queue, 0057 slot tracking (later 0058 soft-delete, backup management)
- **Backup schedule default OFF** — `enabled=false` on seed. Admin must enable in Settings. Never auto-enables.
- **rclone is external** — not bundled in code. User installs once (`winget install Rclone.Rclone`) + `rclone config`. Documented in `docs/gdrive-setup.md`. Chunk 24 installer will add wizard wrapper.
- **Drill service** = `backend/app/backup/drill.py::run_restore_drill()`. Importable. CLI `scripts/restore_drill.py` is a wrapper. Endpoint `POST /backup/run-drill?create_fresh_backup_before=bool`. UI button in Backup page.
- **`expected_schema.json` location = `backend/app/backup/expected_schema.json`** — NOT `scripts/`. Updated all references. Must be in PyInstaller bundle (Chunk 24).
- **Local backup ≠ GDrive upload** — two independent statuses in UI. Never conflate. "Local VERIFIED + Drive NOT_QUEUED" is a valid state that means "safe locally, not synced to cloud".
- **Auto-backup disabled** = neutral gray in UI (NOT red). User chose it.
- **Backup Management (18c)** — delete/cleanup + GDrive account change shipped in 18c. Backups are soft-deleted (`deleted_at`) because restore events and audit rows reference them; queue rows become `CANCELLED`, never deleted.
- **Restore drill never runs in the packaged backend as a subprocess** — it imports `app.backup.drill` directly.

### Chunk 18c / 19 / 20 facts (2026-12-04)
- **Migration head = `0059_error_logs`** — 0058 `backup_deleted_at` (18c), 0059 error logs (Chunk 20, branch only until merged)
- **Env vars accept both names** — every `LTPOS_*` setting also resolves its un-prefixed name (`LTPOS_DATABASE_URL` or `DATABASE_URL`, `LTPOS_APP_VERSION` or `APP_VERSION`, etc.) via pydantic `AliasChoices`. Existing `.env` files keep working.
- **Autostart is per-machine** — Windows `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`; set/unset is transactional with rollback; read state comes from the registry, not just the DB preference. Never restored from a backup.
- **Update checker uses GitHub Releases** — SERVER-only 6h loop, semver compare, graceful when offline or no releases published. Manual admin check is audited and bypasses cache. It never downloads or installs automatically.
- **Error logging is separate from audit** — `error_logs` (0059) with resolve workflow; `audit_log` unchanged. Public ingest is rate-limited 30/min/IP and accepts only `FRONTEND`; backend 500s are captured by a custom FastAPI `Exception` handler that still returns the normal JSON 500.
- **Frontend crash capture** — global `error`/`unhandledrejection` listeners + React ErrorBoundary + API 5xx; 1/sec debounce, 50/session cap, silent failure. PII redacted on both sides; context capped at 16 KB.
- **Admin Error Logs nav** — new admin-only `ErrorLogs` item (same panel also embedded in Admin tab). Cashier receives 403 from every `/admin/error-logs` endpoint.
- **Known pre-existing failure** — `frontend/src/startup-discovery.test.tsx` 2 tests fail with `useTheme must be used within a ThemeProvider` (backlog, do not touch). All other frontend tests pass.

### Chunk 30b release facts (2026-12-05)
- **Release pipeline = `.github/workflows/build-release.yml`** — `windows-latest`, Python 3.13, Node 20, Rust stable MSVC. Triggered by `v*` tags or manual dispatch.
- **Single installer** — Tauri `bundle.targets` is `["nsis"]`; the PyInstaller onedir folder is embedded via `bundle.resources` (`../../backend/dist/lovely-tech-backend/` → `$RESOURCE/backend/`). No separate backend installer.
- **Embedded backend startup** — `desktop/tauri/src/backend.rs::start_backend()` spawns `$RESOURCE/backend/lovely-tech-backend.exe` in Tauri setup, skips when the API port is already serving, and kills the child on exit. AUTO mode requires a deployment `.env` (`LTPOS_ENV_FILE` or `<LTPOS_INSTALL_DIR>/.env`), so CLIENT machines do not start a local backend. `LTPOS_EMBEDDED_BACKEND=0` disables, `=1` forces.
- **Tag must match version** — `v1.0.0` ↔ `desktop/tauri/tauri.conf.json` `"version": "1.0.0"`. The workflow fails before publishing a mismatched release.
- **No local Rust toolchain required** — the installer is built in the cloud; download from the GitHub Release assets or the Actions artifact.
- **Release docs** — `docs/RELEASE.md` (Sinhala + English).

END OF PROJECT STATE