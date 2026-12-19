# Lovely Tech POS

**Version 1.1.0** · Offline-first point of sale for a mobile phone repair shop

Lovely Tech POS is a Windows desktop point-of-sale system built for a Sri
Lankan mobile phone repair shop. It runs on a local network with one SERVER
laptop and one or more CLIENT laptops, and it keeps working without an internet
connection. Sales, stock, repairs, warranty, purchases, cash control, reports
and backups are managed from one app.

> **Release status:** v1.1.0 is feature-complete through Chunks 1–11 (including
> the merged custom title bar and Chunk 11 audit items) and is verified by
> backend pytest, frontend Vitest, Rust shell tests and the Playwright
> acceptance suite in CI. Release-ready; final CI and boss manual smoke test
> remain before the production update. Shop go-live is a separate operational
> step. Follow the
> [Deployment & Disaster Recovery Guide](docs/DEPLOYMENT_DR.md) and
> [Deployment Checklist](docs/DEPLOYMENT_CHECKLIST.md) before the first real sale.

---

## Quick Start

### For the shop

1. **Download the installer** from the GitHub **Releases** page:
   `Lovely Tech POS_1.1.0_x64-setup.exe`.
2. **SERVER laptop** — run the installer. It now bundles portable PostgreSQL,
   initializes the `lovely_tech_pos` database, registers the
   `LovelyTechPOSPostgres` Windows service and generates
   `C:\ProgramData\LovelyTechPOS\.env` automatically. No separate PostgreSQL
   installation or hand-written `.env` is required.
3. **CLIENT laptops** — run the same installer, keep the laptop on the same
   LAN, and choose **No, this connects to an existing server**. Sign in once
   with an admin account from the SERVER to join.
4. **Before opening the shop** — create a verified backup, enable the nightly
   schedule, configure Google Drive, and run **Run Restore Drill** once.

Full step-by-step instructions, including the `.env` template, firewall rules
and disaster recovery, are in the
**[Deployment & Disaster Recovery Guide](docs/DEPLOYMENT_DR.md)**.

### For the developer

Prerequisites:

- Windows 10/11 64-bit
- Python **3.13**
- Node.js **22**
- PostgreSQL **18**
- Rust stable with the MSVC target (only for the desktop shell)

**Backend**

```powershell
cd backend
py -3.13 -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -e ".[test]"
Copy-Item .env.example .env
# Edit .env and set DATABASE_URL to a PostgreSQL test database, e.g.
# postgresql+psycopg://lovely_pos:password@127.0.0.1:5432/lovely_tech_test15
alembic upgrade head
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

**Frontend**

```powershell
cd frontend
npm ci
npm run dev
```

Vite proxies `/api`, `/discovery` and `/health` to `http://127.0.0.1:8000` by
default. Override with `VITE_PROXY_TARGET` if the backend runs elsewhere.

**Desktop shell**

```powershell
cd desktop/tauri
npm ci
npm run tauri dev
```

**Tests**

```powershell
cd backend
python -m pytest -q

cd ..\frontend
npm test -- --run
npm run build

# Rust shell tests (desktop/tauri)
cd desktop/tauri
cargo test

# Playwright acceptance suite (isolated lovely_tech_e2e_test DB, Chromium headless)
cd ../..
python scripts/e2e_prepare_db.py --reset
cd frontend
npx playwright install chromium   # first time only
npm run e2e
```

**v1.1.0 test baselines:** backend pytest **733 passed** (729 existing + 4
Chunk 12 release-version assertions), frontend Vitest **309** (38 files), Rust
**14**, Playwright E2E **33** acceptance tests (E2E is verified in CI).

> Never run destructive tests against the live shop database. Backend tests
> require a database whose name contains `test`; the Playwright suite prepares
> and uses only `lovely_tech_e2e_test` (its `--reset` guard requires a name
> containing both `e2e` and `test`). See [E2E Testing](docs/E2E_TESTING.md).

---

## Documentation

| Document | For | What it covers |
|---|---|---|
| [Deployment & DR Guide](docs/DEPLOYMENT_DR.md) | Owner / IT | Install, network, `.env`, moving to a new laptop, backup restore, disaster recovery |
| [User Manual](docs/USER_MANUAL.md) | Cashiers | Login, sales, customers, returns, repairs, cash drawer, shortcuts |
| [Admin Manual](docs/ADMIN_MANUAL.md) | Owner / manager | Items, purchases & FIFO, approvals, Day End, reports, users, backups |
| [Release Build](docs/RELEASE.md) | Developer / IT | GitHub Actions installer build, version bump, troubleshooting |
| [Google Drive Setup](docs/gdrive-setup.md) | Owner / IT | rclone, Drive remote, schedule, account change |
| [Restore Drill](docs/restore-drill.md) | IT | How the drill works and how to read a PASS/FAIL |
| [Release Checklist](docs/release-checklist.md) | IT | Pre-deploy and post-deploy checks for code releases |
| [Deployment Checklist](docs/DEPLOYMENT_CHECKLIST.md) | IT / Owner | Backup, migration, verification and rollback steps for shop updates |
| [E2E Testing](docs/E2E_TESTING.md) | Developer / Maintainer | Local and CI Playwright runs, coverage map, adding new tests |
| [Project State](docs/PROJECT_STATE.md) | Maintainer | Internal architecture, decisions, audit status and roadmap history |
| [Security Audit](docs/audit-2026-11-17.md) | Maintainer | Historical audit findings and fixes |

---

## What the system does

### Sales and customers

- Fast POS with barcode / IMEI scanning and live item search.
- Walk-in sales or an optional customer record.
- Cash, card and online payments with change calculation.
- Line discounts, Admin discount approval, credit sales and settlements.
- Thermal receipt, manual invoice or no-print modes.
- Reprint from Sales History and Documents.

### Inventory and purchasing

- Categories, item types, brands, models, barcodes and warranty defaults.
- Item hierarchy with item kinds (POS, Repair, Consumable) and compatibility.
- Unit tracking: quantity FIFO, individual units with auto unit codes, and
  IMEI/serialized phones; available-unit picker and non-FIFO Admin override.
- FIFO cost layers; purchase costs are Admin-only and hidden from cashiers.
- Low-stock thresholds and dashboard alerts.
- Stock adjustments, damage/loss records and audited purchase corrections
  (cost, date and quantity replay updates existing FIFO allocations).
- Hold bills for POS sales and purchase entry (server-persisted, resumable).

### Repairs and warranty

- Repair intake with device, fault, accessories, optional IMEI/serial,
  estimate and advance payment.
- Status workflow from Received to Delivered.
- Parts consumption from FIFO stock, including unit-tracked parts and
  good/damaged part removal with Admin damage review.
- Consumables classified as internal-use stock used during repairs.
- Final amount, labour, payments, Admin payment reversal and repair warranty.
- Warranty claims workspace with supplier decisions, replacements at original
  FIFO cost, shop-held damage write-off and customer-keeps-item outcomes.

### Returns

- Return by original invoice, with good/damaged condition and return charges.
- Partial refunds with idempotent payment recording.
- Atomic exchanges (return + replacement sale + link) with single or split
  payments, rollback on failure and double-link protection.
- Return/exchange timestamps are server-authoritative; Admin overrides require
  re-authentication and are audited.

### Cash and finance

- Day Start with denomination count.
- Cashier Shift End (handover) and Admin Continue/Day End with a mandatory
  reason; Admin reopening requires re-authentication. No automatic Shift End
  close (documented D-06 deviation — see `docs/PROJECT_STATE.md`).
- Reloads and other cash-in entries, including the Reload & SIM workspace.
- Movement ledger as the source of truth for financial reports.
- Profit separation report split by Accessories, Phones, Repair, Consumables
  and Damage/Loss, plus profit, cash flow, cash in hands, cash drawer,
  purchases, repairs, warranty and stock reports.
- Custom report builder with Excel/PDF export.

### Operations

- Admin and cashier roles with server-enforced permissions and per-user
  permission overrides (complete effective set, resettable to role defaults).
- Audit log for sensitive changes and Admin re-authentication.
- Automatic error logging with a resolve workflow.
- Nightly local backups and optional Google Drive copies.
- Restore drill that validates a backup without touching live data.
- Windows startup registration and GitHub update checks.
- Light / dark / system themes and English/Sinhala-friendly workflows.
- Custom desktop title bar with one-shot close (Chunk 10b, merged).
- Chunk 14: SERVER backend keeps running after frontend close (detached
  process, no parent watchdog kill) so LAN CLIENT laptops stay connected;
  frontend probes `/api/v1/health` on Tauri launch before spawning; Admin
  **Server Controls** card in **Settings → Machine & Server** for explicit
  shutdown/restart with re-authentication and audit logging; NSIS pre-install
  and uninstall hooks terminate backend/app binaries automatically.
- Restrictive Tauri Content-Security-Policy in `tauri.conf.json`
  (`app.security.csp`) while allowing LAN HTTP API/discovery and data: logos.

---

## Architecture

```
┌──────────────────────────────┐        LAN (HTTP, port 8000)
│  SERVER laptop               │◄──────────────────────────────┐
│  Tauri desktop app           │                               │
│  Bundled FastAPI backend     │        ┌──────────────────────┴─────┐
│  PostgreSQL 18               │        │  CLIENT laptop              │
│  Local + Google Drive backup │        │  Tauri desktop app          │
└──────────────────────────────┘        │  Auto-discovers the SERVER  │
                                        └────────────────────────────┘
```

| Layer | Technology |
|---|---|
| Desktop shell | Tauri 2 |
| Frontend | React 19, TypeScript 5.9, Vite 7, Tailwind CSS 4 |
| Backend | FastAPI, Python 3.13, SQLAlchemy 2, Alembic |
| Database | PostgreSQL 18 |
| Installer | NSIS, built by GitHub Actions on `windows-latest` |
| Backup | Encrypted `.ltbak` archives, optional rclone upload to Google Drive |

The installer bundles the backend as a PyInstaller onedir folder. A shop
machine does not need Python, Node.js or Rust. PostgreSQL is required only on
the SERVER.

---

## Project layout

```
backend/          FastAPI app, SQLAlchemy models, Alembic migrations, tests
frontend/         React/Vite UI, styles, unit tests
desktop/tauri/    Tauri shell, Rust source, installer configuration
docs/             Deployment, user, admin and release documentation
scripts/          Backup, restore drill, schema and ledger verification tools
.github/          CI/release workflow
```

---

## Backup, restore and safety

- Backups are encrypted `.ltbak` files stored in
  `C:\ProgramData\LovelyTechPOS\backups\` by default.
- Only a backup whose local status is **VERIFIED** is a valid restore point.
- Google Drive is a separate off-site copy. Local and Drive statuses are shown
  independently.
- A restore drill restores into a throw-away database and never modifies live
  data.
- Admin actions such as restore, void, stock adjustment and backup cleanup
  require the Admin password again.
- The financial ledger is append-only. Reports are generated from it; entries
  are not edited by hand.

Detailed procedures: [Deployment & DR](docs/DEPLOYMENT_DR.md) and
[Admin Manual](docs/ADMIN_MANUAL.md).

---

## Configuration

The packaged SERVER reads its deployment settings from:

```
C:\ProgramData\LovelyTechPOS\.env
```

The installer creates this file from the PostgreSQL credentials it provisions.
If it is missing, a frozen backend creates a default SERVER file on first
start (see `backend/app/core/env_bootstrap.py` and
`backend/scripts/generate_env.py`).

Key settings:

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection (required) |
| `SECRET_KEY` | Application signing secret (required, keep private) |
| `POS_EMERGENCY_KEY` | Localhost-only emergency Admin reset (keep private) |
| `API_HOST` / `API_PORT` | Bind address and port (default `0.0.0.0:8000`) |
| `BACKUP_ROOT` | Local backup folder |
| `GOOGLE_DRIVE_RCLONE_REMOTE` | rclone remote name for off-site backups |
| `REQUIRE_VERIFIED_BACKUP_FOR_CLOSE` | Require a verified backup at Shift/Day End |
| `LTPOS_NTP_ENABLED` | Measure clock drift against NTP (never changes the OS clock) |

The backend refuses to start without `DATABASE_URL`; it never falls back to a
different database. See `backend/.env.example` for the full template.

---

## Release

The Windows installer is built in GitHub Actions by
`.github/workflows/build-release.yml`:

1. PyInstaller builds the backend.
2. Vite builds the frontend.
3. The workflow runs the Playwright E2E suite against a temporary PostgreSQL
   cluster and isolated `lovely_tech_e2e_test` database; the build fails if E2E
   fails (traces/reports are uploaded on failure).
4. The workflow downloads EnterpriseDB's portable PostgreSQL x64 binaries
   (binaries are not committed; see `backend/pgsql/README.md`).
5. Tauri builds the per-machine NSIS installer with the backend and `pgsql/`
   bundled inside.

Push a tag that matches `desktop/tauri/tauri.conf.json`:

```powershell
git tag v1.1.0
git push origin v1.1.0
```

The workflow publishes the installer to the GitHub Release. Manual runs upload
it as a workflow artifact. See [Release Build](docs/RELEASE.md) for details,
including the version bump checklist and troubleshooting.

---

## Support information

When asking for help, include:

- the version and build from **Settings → About**;
- the exact error message shown on screen;
- the last few backend log lines;
- for backup issues, the Backup page status and log excerpt.

Never send `.env`, `rclone.conf`, database dumps, passwords, recovery codes or
customer data in a support message.

---

## Ownership

Lovely Tech POS is internal business software for Lovely Tech. It is not
published as an open-source project. All shop data belongs to the shop owner.
