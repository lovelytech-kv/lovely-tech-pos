# Lovely Tech POS — Release Notes

## v1.1.0 — 2026-12-17

### Summary
Major feature release adding IMEI phone tracking, unit-tracked repair parts,
dynamic brand/model management, repair consumables, profit separation,
reload & SIM management, hold bill (POS + purchase), custom title bar,
and a full E2E acceptance test suite.

### Features Added (Chunks 1–11)

- **Chunk 1** — Security, returns, items and purchase fixes (audit C/H batch):
  return permission & ownership, FIFO cost hidden from cashiers, idempotency,
  timestamps, manual server persistence.
- **Chunk 1.5** — Timezone root-cause fixes (Asia/Colombo business dates) plus
  FIFO/replay consistency and other-income drawer reconciliation.
- **Chunk 2** — Repair lifecycle guards + FIFO/purchase corrections: delivered/
  cancelled repair guards, part removal GOOD/DAMAGED, FIFO cost corrections,
  purchase cost/date/quantity correction replay.
- **Chunk 3** — Day/cash integrity + warranty lifecycle fixes: reload branch
  ownership, concurrent Day Start uniqueness (`0065`), warranty item pairing,
  replacement pool lineage, supplier outcomes, holding vs sellable stock.
- **Chunk 4** — Medium audit fixes: atomic exchange with split payments and
  rollback, purchase ledger payment attribution.
- **Chunk 4.5 / 4.6** — Discovery resilience: verified manual client connection,
  CLIENT login bypass, Rust discovery parser tests + directed broadcasts.
- **Chunk 5** — IMEI verification: serialized/IMEI sales checks and optional
  repair IMEI/serial field (`0066_repair_device_imei`, `0067_serialized_unit_purchase_line`).
- **Chunk 6a** — Item foundation: item kinds (POS/Repair/Consumable),
  categories/prefixes, dynamic brands/models, compatibility (`0068_chunk6a_item_foundation`).
- **Chunk 6b** — Unit tracking backend: `QUANTITY_FIFO` / `INDIVIDUAL_UNIT` /
  `IMEI`, auto unit codes, available units, repair part units (`0069_chunk6b_unit_tracking`).
- **Chunk 6c** — Unit tracking frontend: shared UnitPickerModal, POS/repair unit
  selection, non-FIFO override with Admin re-authentication.
- **Chunk 7a** — Reload & SIM backend: providers, reload entries, brands,
  reports and permissions (`0070_reload_sim_foundation`).
- **Chunk 7b** — Reload & SIM frontend: Reload & SIM workspace, entry
  edit/view permission split (`RELOAD_SIM_VIEW` / `EDIT` / `BRAND_MANAGE`).
- **Chunk 8a** — Consumables + damage/loss: consumable item kind, repair
  consumable consumption/removal, damage/loss internal use (`0071_consumables`).
- **Chunk 8b** — Profit separation report split by Accessories / Phones /
  Repair / Consumables / Damage-Loss.
- **Chunk 9** — Hold Bill: server-persisted held bills for POS sale and purchase
  entry; resume/delete, owner scoping (`0072_held_bills`).
- **Chunk 10a** — Frontend UI polish: typography, spacing, states, key-screen
  refinements.
- **Chunk 10b** — Custom title bar + one-shot close (Tauri + frontend,
  CI-verified; merged `44be502`).
- **Chunk 11** — Remaining audit items: D-06 no-auto-close documentation,
  Playwright E2E acceptance suite + CI, restrictive Tauri CSP, docs update
  (merged `d4eaddc`).

### Database Migrations
All migrations are additive (no data deletion). Upgrade path:
0064_receipt_warranty → 0072_held_bills (8 migrations total):
- 0065_day_session_unique
- 0066_repair_device_imei
- 0067_serialized_unit_purchase_line
- 0068_chunk6a_item_foundation
- 0069_chunk6b_unit_tracking
- 0070_reload_sim_foundation
- 0071_consumables
- 0072_held_bills

### Breaking Changes
None. All existing data and behavior preserved.

### Upgrade Instructions
See docs/DEPLOYMENT_CHECKLIST.md:
1. Backup via /backup/create → verify via /backup/verify
2. Optional restore drill via /backup/run-drill
3. Install the new EXE (replaces previous installation)
4. App auto-migrates on startup (0064 → 0072)
5. Smoke test: login, sale, print, day end, profit report

### Known Limitations
- Warranty redesign (per-purchase-batch warranty period, WTY00001 6-step
  workflow, supplier resolution options, supplier dashboard) was deferred
  to a future release. Audit bugs W-01 to W-04 were fixed; the redesign
  is post-1.1.0.

### Testing
- Backend: 733 tests pass (729 existing + 4 Chunk 12 release-version assertions)
- Frontend: 309 tests pass (38 files)
- Rust: 14 tests pass
- Playwright E2E: 33 acceptance tests pass (CI-verified)

### Credits
- Owner: Lovely Tech shop owner (product decisions + testing)
- Worker: OpenCode + DeepSeek (code)
- Audit: Full requirements + code audit (2026-12-10)
