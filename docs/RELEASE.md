# Lovely Tech POS — Release Build (GitHub Actions)

**Version:** 1.0.0
**Workflow:** `.github/workflows/build-release.yml`
**Output:** Windows x64 NSIS installer (`.exe`), with the FastAPI backend bundled inside.

---

## English

### What the pipeline builds

Every release is built on a GitHub-hosted `windows-latest` runner. Nothing has to be
compiled on the shop laptop.

1. **Backend** — PyInstaller builds `backend/dist/lovely-tech-backend/lovely-tech-backend.exe`
   plus its `_internal` folder (onedir).
2. **Frontend** — Vite builds `frontend/dist`.
3. **PostgreSQL** — the workflow downloads the EDB portable Windows x64 archive and
   extracts it to `backend/pgsql/`. Binaries are never committed to git; a source
   checkout only contains `backend/pgsql/README.md`.
4. **Tauri shell** — Tauri copies the backend and `pgsql/` folders into the installer
   as resources (`bundle.resources` in `desktop/tauri/tauri.conf.json`), then produces
   the per-machine NSIS installer at `desktop/tauri/target/release/bundle/nsis/`.

The installer contains the desktop app, the backend and PostgreSQL, so a shop machine
does not need Python, Node.js, Rust or a separate PostgreSQL install.

### How to trigger a release build

**Option A — push a version tag (recommended)**

```powershell
git checkout main
git pull origin main
git tag v1.0.0
git push origin v1.0.0
```

The tag must match the version in `desktop/tauri/tauri.conf.json` (for example
`v1.0.0` ↔ `"version": "1.0.0"`). The workflow fails early if they differ.

**Option B — manual run**

GitHub → **Actions** → **Build Windows Release** → **Run workflow** → choose branch
`main`. A manual run uploads the installer as a workflow artifact but does **not**
create a GitHub Release.

### Where to download the EXE

- **Tag build:** GitHub → **Releases** → the `v1.0.0` release → **Assets** →
  `Lovely Tech POS_1.0.0_x64-setup.exe`.
- **Manual run:** GitHub → **Actions** → the workflow run → **Artifacts** →
  `lovely-tech-pos-windows-x64`.

### How to install

1. Copy the `*-setup.exe` file to the target Windows 10/11 machine.
2. Double-click it. If SmartScreen shows a warning, choose **More info → Run anyway**
   (the current installer is not code-signed).
3. Keep the installer's default install directory (per-user install by default).
4. Launch **Lovely Tech POS** from the Start menu.

On the SERVER machine:

- The installer's `NSIS_HOOK_POSTINSTALL` runs
  `desktop/tauri/installer/postgres-setup.ps1`. It extracts/initializes the bundled
  cluster under `C:\ProgramData\LovelyTechPOS\pgsql-data`, creates the `lovely_pos`
  role and `lovely_tech_pos` database, registers the `LovelyTechPOSPostgres` service
  and generates `C:\ProgramData\LovelyTechPOS\.env`. Install/upgrade is idempotent and
  never deletes existing shop data.
- The bundled backend starts automatically when the app launches and runs
  `alembic upgrade head` before serving traffic (Chunk 30a/30b).
- The frontend probes `http://127.0.0.1:8000/api/v1/machine/identity` first, so the
  SERVER connects instantly without mDNS or a manual address.
- Windows Startup can be enabled later from **Settings → Windows Startup**. The SERVER
  backend uses a Task Scheduler `ONLOGON` task; the desktop app uses the current user's
  registry entry.

On a CLIENT machine, the app connects to the SERVER over the LAN. The bundled backend
still runs locally for machine identity, the join/reconnect flow and per-machine
settings; business API calls are routed to the SERVER. After the join writes
`machine_role=CLIENT`, loopback-first discovery rejects the local identity and falls
through to mDNS/manual configuration, so a client never writes to its own database.

### Version bump checklist

Before tagging, update the version in all of these files and commit:

- `desktop/tauri/tauri.conf.json` — `"version"`
- `desktop/tauri/Cargo.toml` — `[package] version`
- `frontend/package.json` — `"version"`
- `backend/pyproject.toml` — `project.version`

Then push `main` and push the matching tag.

### Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Workflow stops at “Build backend EXE” | A Python dependency failed to install. Check the `pip install .` log; `backend/pyproject.toml` is the only dependency list. |
| Workflow stops at “Build Tauri app” | Usually a missing Rust/MSVC target or the backend folder was not built. Confirm `backend/dist/lovely-tech-backend/lovely-tech-backend.exe` exists in the log. |
| “Tag vX does not match tauri.conf.json version” | Bump `tauri.conf.json` and re-tag. Delete the old tag locally and remotely before re-pushing. |
| Installer opens but the app shows the offline banner | The backend failed to start. Check `C:\ProgramData\LovelyTechPOS\logs\install-postgres.log`, the `LovelyTechPOSPostgres` and `LovelyTechPOS-Backend` tasks/services, the port (`LTPOS_PORT`, default 8000), and `C:\ProgramData\LovelyTechPOS\.env`. |
| Installer says PostgreSQL setup did not complete | The release build was missing `backend/pgsql` (the workflow download failed) or `initdb` could not write `C:\ProgramData\LovelyTechPOS`. The app is still installed; fix the log cause and repair/reinstall. |
| “Existing PostgreSQL data directory … was created by PostgreSQL 16, but this installer bundles PostgreSQL 18” | PostgreSQL major versions cannot share a data directory. The new installer intentionally refuses to start instead of corrupting the old cluster. Back up the shop data, then from an elevated PowerShell run `.\scripts\reset_postgres_cluster.ps1 -Force` (add `-RemoveCredentials` to also regenerate `.env` credentials) and re-run the installer. This deletes the local POS database. |
| Two backends / port already in use | The shell probes `127.0.0.1:8000` and skips spawning when something is already serving. Auto mode needs a deployment `.env`; `LTPOS_EMBEDDED_BACKEND=0` disables bundled startup entirely, `=1` forces it. |
| `gh release create` fails on a re-run | The step is idempotent: if the release exists it uploads the installer with `--clobber`. Re-run the job. |

---

## සිංහල

### Pipeline එකෙන් හදන දේ

සෑම release එකක්ම GitHub-hosted `windows-latest` runner එකක build වේ. Shop laptop එකේ
Rust හෝ Node.js build කරන්න අවශ්‍ය නැත.

1. **Backend** — PyInstaller මගින් `lovely-tech-backend.exe` සහ `_internal` folder එක.
2. **Frontend** — Vite මගින් `frontend/dist`.
3. **PostgreSQL** — workflow එක EDB portable Windows x64 archive එක download කර
   `backend/pgsql/` තුළ extract කරයි. Binaries git එකේ commit නොවේ.
4. **Tauri shell** — backend සහ `pgsql/` folders installer එකට resource ලෙස copy කර,
   per-machine NSIS installer එක `desktop/tauri/target/release/bundle/nsis/` තුළ සාදයි.

Installer එකේ app එක, backend එක සහ PostgreSQL ඇත. එබැවින් shop machine එකේ Python,
Node.js, Rust හෝ වෙනම PostgreSQL install කරන්න අවශ්‍ය නැත.

### Release build එක trigger කරන ආකාරය

**ක්‍රමය A — version tag එකක් push කිරීම (නිර්දේශිත)**

```powershell
git checkout main
git pull origin main
git tag v1.0.0
git push origin v1.0.0
```

Tag එක `desktop/tauri/tauri.conf.json` හි version එකට match විය යුතුය
(උදා: `v1.0.0` ↔ `"version": "1.0.0"`). නොගැලපේ නම් workflow එක මුලින්ම fail වේ.

**ක්‍රමය B — manual run**

GitHub → **Actions** → **Build Windows Release** → **Run workflow** → `main` branch එක
තෝරන්න. Manual run එකක් installer එක artifact ලෙස ලබා දෙයි; GitHub Release එකක්
සාදන්නේ නැත.

### EXE එක download කරන තැන

- **Tag build:** GitHub → **Releases** → `v1.0.0` → **Assets** →
  `Lovely Tech POS_1.0.0_x64-setup.exe`.
- **Manual run:** GitHub → **Actions** → workflow run එක → **Artifacts** →
  `lovely-tech-pos-windows-x64`.

### Install කරන ආකාරය

1. `*-setup.exe` එක Windows 10/11 machine එකට copy කරන්න.
2. Double-click කරන්න. SmartScreen warning එකක් ආවොත් **More info → Run anyway**
   තෝරන්න (දැනට installer එක code-signed නැත).
3. Installer එකේ default install path එක තබාගන්න (per-machine; UAC prompt එකට ඉඩ දෙන්න).
4. Start menu එකෙන් **Lovely Tech POS** open කරන්න.

SERVER machine එකේදී:

- Installer එකේ `NSIS_HOOK_POSTINSTALL` එක `postgres-setup.ps1` ධාවනය කරයි. එය bundled
  cluster එක `C:\ProgramData\LovelyTechPOS\pgsql-data` තුළ initialize කර, `lovely_pos`
  role එක සහ `lovely_tech_pos` database එක සාදා, `LovelyTechPOSPostgres` service එක
  register කර, `C:\ProgramData\LovelyTechPOS\.env` සාදයි. Upgrade එකකදී දත්ත මකා නොදමයි.
- App එක open වන විට bundled backend එක ස්වයංක්‍රීයව start වී, traffic එකට පෙර
  `alembic upgrade head` ධාවනය කරයි (Chunk 30a/30b).
- Frontend එක මුලින්ම `http://127.0.0.1:8000/api/v1/machine/identity` probe කරයි, එබැවින්
  SERVER එකට mDNS හෝ manual address අවශ්‍ය නැත.
- පසුව **Settings → Windows Startup** තුළින් autostart enable කළ හැක. SERVER backend එක
  Task Scheduler `ONLOGON` task එකක් ද, desktop app එක current user registry entry එකක් ද
  භාවිත කරයි.

CLIENT machine එකකදී app එක LAN එක හරහා SERVER එකට සම්බන්ධ වේ. Bundled backend එක
locally ධාවනය වන්නේ machine identity, join/reconnect සහ per-machine settings සඳහා ය;
business API calls SERVER එකට route වේ. Join එකෙන් පසු `machine_role=CLIENT` වන බැවින්
loopback-first discovery එක local identity එක ප්‍රතික්ෂේප කර mDNS/manual වෙත යයි.

### Version bump checklist

Tag එක push කිරීමට පෙර පහත ගොනු සියල්ලේ version එක update කර commit කරන්න:

- `desktop/tauri/tauri.conf.json` — `"version"`
- `desktop/tauri/Cargo.toml` — `[package] version`
- `frontend/package.json` — `"version"`
- `backend/pyproject.toml` — `project.version`

ඉන්පසු `main` push කර, ඊට ගැලපෙන tag එක push කරන්න.

### ගැටලු විසඳීම

| ලක්ෂණය | හේතුව / විසඳුම |
|---|---|
| “Build backend EXE” දී නවතී | Python dependency install fail. `pip install .` log එක බලන්න; dependency ලැයිස්තුව ඇත්තේ `backend/pyproject.toml` තුළය. |
| “Build Tauri app” දී නවතී | සාමාන්‍යයෙන් Rust/MSVC target හෝ backend folder එක missing. Log එකේ `backend/dist/lovely-tech-backend/lovely-tech-backend.exe` තිබේද බලන්න. |
| “Tag vX does not match tauri.conf.json version” | `tauri.conf.json` version එක update කර නැවත tag කරන්න. පැරණි tag එක local සහ remote දෙකෙන්ම delete කරන්න. |
| Installer open වුවත් offline banner පෙනේ | Backend start වී නැත. `LovelyTechPOS-Backend` Task Scheduler task, port (`LTPOS_PORT`, default 8000), සහ `C:\ProgramData\LovelyTechPOS\.env` පරීක්ෂා කරන්න. |
| Backend දෙකක් / port already in use | Shell එක `127.0.0.1:8000` probe කර, දැනටමත් serve වෙනවා නම් නව backend එකක් start නොකරයි. Auto mode එකට deployment `.env` එකක් අවශ්‍යයි; `LTPOS_EMBEDDED_BACKEND=0` disable කරයි, `=1` force කරයි. |
| Re-run එකේදී `gh release create` fail | Step එක idempotent: release එක තිබේ නම් installer එක `--clobber` සමඟ upload කරයි. Job එක නැවත run කරන්න. |
