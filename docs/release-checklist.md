# Release Checklist — Lovely Tech POS

Use this checklist for every backend/production release. Commands are run from
the repo root unless stated otherwise. `backend/.env` is the single source of
connection settings for operator scripts.

## Pre-deploy

- [ ] Confirm the target database in `backend\.env` **before anything else**:
  - staging / tests: `DATABASE_URL=.../lovely_tech_test15` (or another
    `lovely_tech_test*`)
  - live shop: the real production database, verified by the manager
  - `python -c "from app.core.config import settings; print(settings.database_url)"`
    (run from `backend\`) must print the intended database.
- [ ] `LTPOS_ALLOW_NON_TEST_DB` is **not** set unless this release explicitly
  needs a production bootstrap/seed (see safety below).
- [ ] A fresh verified backup exists for the current database (Shift End /
  Day End, or Admin → Backup). Record its filename.
- [ ] Test suite passes locally against a test database. Run from `backend\`:
  `python -m pytest -q` (see the `.env` note below).
- [ ] Code is merged to the release commit and CI/tests are green.
- [ ] Confirm no pending migrations that require manual data work:
  `cd backend && alembic heads` and compare with the deployed
  `alembic_version`.

> **`.env` / working-directory rule:** `app/core/config.py` loads `.env` from
> the current directory unless `LTPOS_ENV_FILE` is set. Running DB tests from
> the repo root therefore falls back to the built-in
> `lovely_tech_pos`/`change_me` default. Always run DB tests from `backend\`,
> or set `LTPOS_ENV_FILE=C:\lovely-tech-pos\backend\.env`. Operator scripts in
> `scripts\` set this path themselves.

## Deploy

1. Stop the API/server process (or put the shop on a maintenance pause).
2. Deploy the new code.
3. Apply pending migrations.

## Post-deploy (order matters)

Run every step from the repo root, in this order. Do not skip a step because an
earlier one "looked fine".

1. **Apply migrations**

   ```powershell
   cd C:\lovely-tech-pos\backend
   alembic upgrade head
   cd C:\lovely-tech-pos
   ```

2. **Backfill the movement ledger** (new in 17a; required once after deploying
   17a, and safe/idempotent on later deploys)

   ```powershell
   python scripts\backfill_ledger.py
   ```

   The script is idempotent (`INSERT ... ON CONFLICT DO NOTHING`); a second run
   inserts 0 rows. It reads historical transactions and catches up the ledger.

3. **Schema drift must be CLEAN**

   ```powershell
   python scripts\check_schema_drift.py
   ```

   Expected final line: `RESULT: CLEAN` (exit 0).

4. **Ledger reconciliation must be CLEAN**

   ```powershell
   python scripts\reconcile_ledger.py
   ```

   Expected final line: `RESULT: CLEAN` (exit 0). Any `FAIL` line blocks the
   release; investigate before opening the shop.

5. **Restore smoke test — backups must be restorable**

   ```powershell
   python scripts\restore_drill.py
   ```

   The drill restores the newest `.ltbak` into `lovely_tech_restore_test`,
   validates row counts, 5 sales + 5 ledger rows, alembic version and schema
   drift, then drops the drill database.

   Expected final line: `DRILL PASS in <Xs>` (exit 0). If it fails, follow
   `docs/restore-drill.md`.

   Note: take a fresh backup immediately before this step (step 0/pre-deploy),
   because row counts are compared with the live source.

6. Start the API/server process and run the acceptance check for the release.

## Rollback

- Restore the pre-deploy backup using the normal Admin restore path (or the
  manual procedure in `docs/restore-drill.md`) only after manager approval.
- Never restore a drill/test backup over live data unless that is the explicit
  rollback decision.

## Safety rules

- **NEVER** run `scripts/bootstrap_security.py`, seed scripts, or data-import
  scripts against production without **both**:
  - `LTPOS_ALLOW_NON_TEST_DB=1`, and
  - explicit manager approval.
- Restore drills only ever write to `lovely_tech_restore_test`; the script
  refuses `lovely_tech_pos` and any other target name.
- Never point a test run at the live database to "save time". Use
  `lovely_tech_test*`.
- `scripts/check_schema_drift.py` and `scripts/reconcile_ledger.py` are
  read-only; use them freely for diagnosis.

## Quarterly

Run `python scripts\restore_drill.py` against a **fresh** backup once per
quarter and log the result (date, operator, backup filename, elapsed seconds,
PASS/FAIL). This is the disaster-recovery readiness check. Automation is
deferred to Phase 5.
