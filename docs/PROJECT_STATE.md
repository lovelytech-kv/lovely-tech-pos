# LOVELY TECH POS — MASTER PROJECT STATE

**Last Updated:** 2026-11-30 (after Chunk 16 fully closed — World Standards + post-regression fixes)
**Version:** Backend 0.6.0 | Migration: `0052_invoice_show_balance` (head)
**Status:** Chunk 16 CLOSED (16 + 16b + 16c + 16d + merge-fix; Test Worker 31 PASS / 3 non-blocking test-spec artifacts / 0 BLOCKED; User smoke 8/8 PASS). Main = `2bb0a86`. Next: Chunk 17 (Double-entry ledger + restore drill).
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

**main = `2bb0a86`** — Chunk 16 fully merged (16 + 16b + 16c + 16d + merge-fix + snapshot regeneration)
**Branches (recent):**
- `main` (production) — at `2bb0a86`
- `chunk-16-standards` — merged (`36b781d`)
- `chunk-16b-small-fixes` — merged (`d4931d8`, merge commit `c605c56`, snapshot regen `2bb0a86`)
- Historical: `security-session-1`, `purchases-redesign-3b5`, `deep-polish-3d4a`, `deep-polish-3d4b` (all merged)

**Next branch:** `chunk-17-ledger` (create from `2bb0a86`)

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

## 10. NEXT IMMEDIATE ACTION — Chunk 17 (Double-entry ledger + restore drill)

**~4 hrs. Branch `chunk-17-ledger` (create from `2bb0a86`).**

**Scope (spec to be locked by manager before worker prompt):**
1. Ledger table — append-only immutable financial movement table (every sale/purchase/expense/return/payment/repair creates ledger rows)
2. Separation: Profit (P&L) vs Cash In Hands (all approved flows) vs Cash Drawer (physical cash)
3. Reconciliation script: verify ledger totals match operational tables
4. Restore drill procedure: documented PowerShell + test script (validates backup is restorable)
5. Accounting reports: Profit statement, Cash Flow (by method), Cash In Hands, Cash Drawer

**Prerequisite:** User confirms 4 clarifying questions (in chat) before prompt is written.

---

## 11. CHUNK 16-26 ROADMAP (detailed scope)

| Chunk | Scope | Est. |
|---|---|---|
| **16** | ~~World Standards: NTP + JSON logging + FK audit + graceful degradation + schema drift check script~~ **DONE 2026-11-30** (`0050`, `0051`, `0052`) | ✅ |
| **17** | Double-entry ledger (Cash vs Profit) + restore drills | ~4 hrs |
| **18** | Auto scheduled backup (cron) + **Google Drive sync + import** (rclone) | ~5-6 hrs |
| **19** | Windows startup (autostart) + GitHub releases update checker | ~3 hrs |
| **20** | Auto error logging (frontend + backend) + crash report | ~2 hrs |
| **22** | Hardware testing 1: power-cut test, LAN 2-laptop concurrent test | ~4 hrs |
| **23** | Hardware testing 2: ESC/POS thermal printer + USB barcode scanner | ~4 hrs |
| **24** | Full installer: PyInstaller + PostgreSQL bundled + NSIS + **rebuild dist from latest source** + npm audit fix (dev vulns) | ~6 hrs |
| **25** | Documentation 1: Deployment + DR guide (Sinhala + English) | ~4 hrs |
| **26** | Documentation 2: User + admin manuals | ~4 hrs |
| **Total** | | **~40-45 hrs** |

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

END OF PROJECT STATE