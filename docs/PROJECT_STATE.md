# LOVELY TECH POS — MASTER PROJECT STATE

**Last Updated:** 2026-12-03 (Chunk 18 series CLOSED — auto backup + GDrive + backup UI + packaged-safe drill)
**Version:** Backend 0.6.0 | Migration: `0057_backup_schedule_slot` (head)
**Status:** Chunk 18 series CLOSED (18a → 18b-fix). Main = `1ae60e0`. Next: Chunk 18c (Backup management — cleanup + GDrive account change), then Chunk 19 (Windows startup + update checker).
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

**Repo:** https://github.com/lovelytech-kv/lovely-tech-pos (main = `4173dd7`)
**Local:** `C:\lovely-tech-pos\`
**Docs:** `docs/PROJECT_STATE.md` (this file), `docs/audit-2026-11-17.md` (42 findings)
**Backups:** `C:\lovely-tech-pos-backups\` (chat exports, dumps), `C:\ProgramData\LovelyTechPOS\backups\` (.ltbak), `wal_archive\`, `pitr_base\`
**Test DB:** `lovely_tech_test15` (`.env` points here)
**Health:** `curl http://127.0.0.1:8000/api/v1/health`

---

## 3. GIT STATE

**main = `1ae60e0`** — Chunk 18 series fully merged (18a + 18a-fix + 18b + 18b-fix)

**Branches (recent):**
- `main` (production) — at `1ae60e0`
- Merged: `chunk-18a-auto-backup`, `chunk-18b-backup-ui`
- Historical: `chunk-17a-ledger`, `chunk-17b-reports`, `chunk-17c-restore-drill`, `chunk-17d-drill-fix`, `chunk-17e-cleanup`, `chunk-16-*` (all merged)

**Next branch:** `chunk-18c-backup-mgmt` (create from `1ae60e0`)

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

### Chunk 18c — Backup Management (in progress — next session)
- Delete backup (single + bulk by age) — local + GDrive cascade + soft-delete DB + audit
- GDrive account change UI instructions

## 5. LOCKED DECISIONS (30 items — DO NOT CHANGE)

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

## 10. NEXT IMMEDIATE ACTION — Chunk 18 (Auto scheduled backup + Google Drive)

**~5-6 hrs. Branch `chunk-18-auto-backup` (create from `3e7478c`).**

**Scope (spec confirm before prompt):**
1. Windows Task Scheduler registration (nightly backup at configurable time)
2. rclone Google Drive sync — uploaded verified backups to shop's GDrive
3. Queued backup retry on network failure (per §15)
4. Backup verification + alerting on failure
5. Reuse 17c-fix `assert_safe_target()` pattern for any new scripts

**Q1-Q4 clarify before prompt:**
- Q1: rclone config — manual setup by user once, or guided wizard?
- Q2: Schedule — fixed nightly time, or configurable via Settings UI?
- Q3: GDrive folder structure — flat, dated subfolders, or by shop UUID?
- Q4: Failure alerting — backup page banner, OS toast, or both?

---

## 11. CHUNK 16-26 ROADMAP (detailed scope)

| Chunk | Scope | Est. |
|---|---|---|
| **16** | ~~World Standards: NTP + JSON logging + FK audit + graceful degradation + schema drift check script~~ **DONE 2026-11-30** (`0050`, `0051`, `0052`) | ✅ |
| **17** | **Chunk 17 series — DONE 2026-12-02** | ✅ |
| **17a–17e** | ~~Movement ledger (0053/0054) + 4 reports + restore drill + safety hardening + UX polish~~ **DONE** (`3e7478c`) | ✅ |
| **18** | **Chunk 18 series — DONE 2026-12-03** | ✅ |
| **18a–18b-fix** | ~~Auto backup + GDrive + 4 UI screens + packaged-safe drill~~ **DONE** (`1ae60e0`) | ✅ |
| **18c** | Backup management — delete old backups (single + bulk), GDrive account change UI | ~2 hrs |
| **19** | Windows startup (autostart) + GitHub releases update checker | ~3 hrs |
| **20** | Auto error logging (frontend + backend) + crash report | ~2 hrs |
| **22** | Hardware testing 1: power-cut test, LAN concurrent | ~4 hrs |
| **23** | Hardware testing 2: ESC/POS printer, barcode scanner | ~4 hrs |
| **24** | Full installer + npm audit fix + Tauri bundling | ~6 hrs |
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
3. Say: *"I'm continuing Lovely Tech POS. Chunk 16 CLOSED (main `2bb0a86`, migration `0052_invoice_show_balance`). Test Worker 31 PASS, user smoke 8/8 PASS. System NOT live. Next: Chunk 17 (Double-entry ledger + restore drill) — manager spec confirmation pending. Worker tool = opencode + DeepSeek V3/V4.1. Test chat separate."*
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
- **v0.6.1 — Chunk 16: World Standards + receipt format revision (2026-11-30)** ← **CURRENT**
- v0.7.0 (target) — Post-regression, deployment standards (Chunk 17)
- v1.0.0 (target) — Production ready (Chunk 24-26 done)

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
- **Migration head = `0057_backup_schedule_slot`** — 0055 schedule config, 0056 upload queue, 0057 slot tracking
- **Backup schedule default OFF** — `enabled=false` on seed. Admin must enable in Settings. Never auto-enables.
- **rclone is external** — not bundled in code. User installs once (`winget install Rclone.Rclone`) + `rclone config`. Documented in `docs/gdrive-setup.md`. Chunk 24 installer will add wizard wrapper.
- **Drill service** = `backend/app/backup/drill.py::run_restore_drill()`. Importable. CLI `scripts/restore_drill.py` is a wrapper. Endpoint `POST /backup/run-drill?create_fresh_backup_before=bool`. UI button in Backup page.
- **`expected_schema.json` location = `backend/app/backup/expected_schema.json`** — NOT `scripts/`. Updated all references. Must be in PyInstaller bundle (Chunk 24).
- **Local backup ≠ GDrive upload** — two independent statuses in UI. Never conflate. "Local VERIFIED + Drive NOT_QUEUED" is a valid state that means "safe locally, not synced to cloud".
- **Auto-backup disabled** = neutral gray in UI (NOT red). User chose it.
- **Backup Management (18c, in progress)** — delete old backups, GDrive account change. Currently: no UI for these. Chunk 24 installer will wrap GDrive reconnect wizard.

END OF PROJECT STATE