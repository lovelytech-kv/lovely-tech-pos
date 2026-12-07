# Portable PostgreSQL (install-time payload)

The release workflow downloads the official EnterpriseDB PostgreSQL Windows
x64 binaries and extracts the `pgsql/` folder here before running
`tauri build`. Tauri copies this directory into the installer as
`$INSTDIR\pgsql`, and
`desktop/tauri/installer/postgres-setup.ps1` initializes the cluster.

**Binaries are not committed to git** (they are ~300 MB). In a source
checkout this folder only contains this README, so a locally built installer
will log:

> no PostgreSQL binaries found under ...\pgsql

and skip database provisioning. Release installers produced by
`.github/workflows/build-release.yml` always include PostgreSQL.

Manual preparation (optional, for local installer testing):

```powershell
# Download the EDB binary archive, then extract it so that
# backend/pgsql/bin/initdb.exe exists.
curl.exe -L -o "$env:TEMP\pgsql.zip" `
  https://get.enterprisedb.com/postgresql/postgresql-18.4-1-windows-x64-binaries.zip
Expand-Archive "$env:TEMP\pgsql.zip" "$env:TEMP\pgsql-extract" -Force
Copy-Item "$env:TEMP\pgsql-extract\pgsql\*" backend\pgsql -Recurse -Force
```

Alternatively place `pgsql.zip` (containing a top-level `pgsql/` folder) in
`backend/pgsql_zip/`; the installer hook extracts it with PowerShell
`Expand-Archive` during installation.

## Upgrading an existing PostgreSQL 16 install

PostgreSQL 18 cannot start a PostgreSQL 16 data directory. The installer now
detects the mismatch and stops with an actionable error instead of corrupting
the old cluster. After taking a backup, run this from an elevated PowerShell:

```powershell
.\scripts\reset_postgres_cluster.ps1 -Force
```

It removes the `LovelyTechPOSPostgres` service and
`C:\ProgramData\LovelyTechPOS\pgsql-data`, then the installer creates a fresh
PostgreSQL 18 cluster. Add `-RemoveCredentials` to also regenerate
`db_credentials.json` and `.env`. This permanently deletes the local POS data.

