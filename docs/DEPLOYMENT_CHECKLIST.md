# Deployment Checklist — Lovely Tech POS

Use this checklist for every shop update (code release or rebuilt installer).
It is the final verified operational safety sequence for **v1.1.0** and later
releases: **backup → verify → migrate on test copy → update → verify → rollback
plan**.

### v1.1.0 migration path (additive only, no data deletion)

Upgrading from `0064_receipt_warranty` advances the schema to
`0072_held_bills` (8 migrations total):

- `0065_day_session_unique`
- `0066_repair_device_imei`
- `0067_serialized_unit_purchase_line`
- `0068_chunk6a_item_foundation`
- `0069_chunk6b_unit_tracking`
- `0070_reload_sim_foundation`
- `0071_consumables`
- `0072_held_bills`

All v1.1.0 migrations are additive; existing shop data and behavior are
preserved. There are no breaking changes.

> Golden rule: never connect tests, E2E or seed scripts to the live
> `lovely_tech_pos` database. Only update the shop from a verified backup.

---

## 1. Pre-update

- [ ] Announce a short maintenance pause to shop staff (no sales during the
      database migration / installer replacement).
- [ ] Confirm the SERVER laptop is on power (UPS recommended) and on the same
      LAN as the CLIENT laptops.
- [ ] Sign in as Admin on the SERVER and open **Backup**.
- [ ] Click **Create Verified PostgreSQL Backup** and wait for local state
      **VERIFIED**. Record the backup filename and timestamp.
- [ ] Optional but recommended before a schema release: click **Run Restore
      Drill** after creating a fresh backup; confirm the result is **PASS**.
      (The drill restores into `lovely_tech_restore_test` and never touches
      live data.)
- [ ] If Google Drive is configured, wait until the separate Google Drive
      status shows **SYNCED** (or copy the `.ltbak` to a USB drive/off-site
      location).
- [ ] Record the currently installed version and the current migration head
      (from Settings/About or `backend/` `alembic current` on the shop DB).
- [ ] Download the new installer from the matching GitHub Release (or the
      Actions artifact for a manual build). Verify the version matches the
      release notes; never install a mismatched tag.

### Migration rehearsal on a test copy (recommended for releases with migrations)

- [ ] Restore/copy the pre-update backup into a test database whose name
      contains `test` (for example `lovely_tech_test15` / a restore-drill DB).
- [ ] Point a local test environment at that test database only and run:

  ```powershell
  cd C:\lovely-tech-pos\backend
  alembic upgrade head
  ```

- [ ] Confirm `alembic current` reports the expected head (`0072_held_bills`
      for v1.1.0) and that the app starts against the copy. From
      `0064_receipt_warranty`, exactly 8 additive migrations (`0065`–`0072`)
      should be applied.
- [ ] Never point `alembic upgrade head` at `lovely_tech_pos` during rehearsal.

---

## 2. Update / migration

1. Close the POS desktop app on the SERVER (and CLIENT laptops).
   - **Note (Chunk 14):** Server frontend close keeps the backend running
     (intentional for client connections).
   - **For full shutdown:** **Settings → Machine & Server → Server Controls →
     Shutdown Server Backend** (requires Admin password re-authentication).
   - **Before updating:** installer taskkills backend automatically
     (`lovely-tech-backend.exe` and `lovely-tech-pos.exe` in
     `NSIS_HOOK_PREINSTALL` and `NSIS_HOOK_PREUNINSTALL`).
2. Run the new installer on the SERVER laptop. The installer is idempotent and
   preserves the PostgreSQL data directory.
3. Launch **Lovely Tech POS** on the SERVER. The bundled backend:
   - starts the local API,
   - runs `alembic upgrade head` before serving traffic,
   - exits instead of serving a half-migrated database if a migration fails.
4. If the app fails to start or a migration fails:
   - stop and follow **Rollback** below; do not let cashiers sell on a
     half-migrated backend.
5. On each CLIENT laptop, run the same installer (CLIENT does not run
   migrations or store shop data). Sign in with a cashier/admin account to
   confirm it routes to the SERVER.
6. Re-apply/enable Windows Startup if needed: **Settings → Windows Startup**
   on SERVER (Task Scheduler backend + desktop app) and CLIENT (desktop app).

---

## 3. Verify after update

- [ ] Open `http://127.0.0.1:8000/api/v1/health` on the SERVER — expect HTTP
      200 with `"status":"ok"` and `"version":"1.1.0"`, plus the new build SHA
      in `/health` (if present).
- [ ] Check `http://127.0.0.1:8000/discovery/info` reports
      `"app_version":"1.1.0"`.
- [ ] Sign in as Admin; confirm the version/build shown is the expected
      release (1.1.0).
- [ ] Confirm the current migration head matches the release:
      `cd backend && alembic current` (on the shop DB, read-only check) — must
      report `0072_held_bills`.
- [ ] Run a smoke-test sale (prefer a small real item or an existing test
      item): scan/search, add to cart, complete a cash sale, print receipt.
- [ ] Check **Sales History** and **Reports** show the sale and expected
      totals; confirm profit/cost is visible to Admin only and hidden from a
      Cashier account.
- [ ] Open **Cash / Day** and confirm Day Start / Shift End / Day End controls
      respond normally (do not perform the real Day End unless it is the
      scheduled closing step).
- [ ] Check **Reload & SIM** (if used by the shop) opens and lists entries;
      check **Expenses / Other Income** and pending approvals.
- [ ] Verify Admin-only navigation (Users, Backup, Settings) is available;
      sign in as a Cashier test account and confirm admin-only screens/API
      data are hidden/denied.
- [ ] Open **Backup**: confirm the last backup is VERIFIED and the schedule
      status is as expected.
- [ ] If the release contains UI changes, check critical screens in light and
      dark themes.

---

## 4. Rollback procedure (v1.1.0)

Trigger rollback if the backend does not start, migration fails, or the health
and smoke checks fail. Do not let cashiers sell on a half-migrated backend.

1. Stop the POS app/backend immediately on the SERVER (and close CLIENT apps).
2. Restore the pre-update **VERIFIED** backup using the Admin Backup restore
   path or the manual restore procedure in `docs/DEPLOYMENT_DR.md`.
   - Only restore a verified backup. Never restore a test/drill backup over
     live data without explicit manager approval.
3. Reinstall the previous known-good release if the code is incompatible with
   the restored schema (the v1.1.0 migrations are additive, so a restored
   `0064_receipt_warranty` backup matches the pre-update release).
4. Start the app, confirm `/api/v1/health` (status ok and expected previous
   version), sign in as Admin and repeat the smoke-test sale/report checks.
5. Record what failed (error message, log excerpt, time, version, migration
   head) and report it before retrying the update.

---

## 5. Network / CLIENT laptop settings

- [ ] Configure a **DHCP reservation** for the SERVER laptop on the router
      (recommended) or a static IP on the SERVER. CLIENT laptops must not use
      the old changed IP.
- [ ] Windows Firewall on the SERVER (Private profile):
      - allow inbound **TCP 8000** for the POS API/desktop frontend;
      - allow inbound **UDP 47891** for the POS UDP discovery responder;
      - if mDNS-based discovery is used, also allow inbound **UDP 5353**.
- [ ] Confirm the network profile is **Private** on the SERVER and all CLIENT
      laptops (a Public profile silently blocks the firewall rules above).
- [ ] Do not expose port 8000 to the internet or use guest Wi-Fi/client
      isolation networks between shop laptops.
- [ ] If automatic discovery fails, use **Manual server configuration** on the
      CLIENT laptop with `http://<server-ip>:8000` and verify identity before
      joining.

---

## 6. Post-update (shop routine)

- [ ] Re-enable the nightly backup schedule if it was disabled during the
      update and confirm the next run is scheduled.
- [ ] Confirm Google Drive upload status returns to normal after the next
      backup.
- [ ] Run a **Restore Drill** within the first week after the update,
      especially when a migration shipped.
- [ ] Update the shop's release log with: date, version, migration head,
      backup filename restored/created, operator and smoke-test result.
- [ ] Report issues with: version/build, exact on-screen error, last backend
      log lines, and backup/drill status (never send `.env`, passwords,
      recovery codes or customer data).
