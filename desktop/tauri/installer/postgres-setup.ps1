<#
.SYNOPSIS
    Provision the portable PostgreSQL cluster bundled with Lovely Tech POS.

.DESCRIPTION
    Runs from the NSIS POSTINSTALL hook (elevated, per-machine install).
    It is idempotent and safe to re-run on upgrade:

      1. Locate/extract the bundled PostgreSQL binaries in <install>\pgsql.
      2. initdb a cluster in C:\ProgramData\LovelyTechPOS\pgsql-data.
      3. Listen on 127.0.0.1:5432 only and register the
         LovelyTechPOSPostgres Windows service (automatic start).
      4. Ensure the lovely_pos role and lovely_tech_pos database exist.
      5. Persist db_credentials.json and ask the backend EXE to generate
         C:\ProgramData\LovelyTechPOS\.env (fallback template if it cannot).
      6. Create the server-mode marker used by the desktop shell and add the
         LAN firewall rule for the backend API port.

    Nothing here deletes an existing cluster: upgrades preserve shop data.
#>
param(
    [Parameter(Mandatory = $true)]
    [string]$InstallDir,

    [int]$Port = 5432
)

$ErrorActionPreference = "Stop"

$DataRoot = "C:\ProgramData\LovelyTechPOS"
$DataDir = Join-Path $DataRoot "pgsql-data"
$LogDir = Join-Path $DataRoot "logs"
$LogFile = Join-Path $LogDir "install-postgres.log"
$CredentialsFile = Join-Path $DataRoot "db_credentials.json"
$ServerMarker = Join-Path $DataRoot "server-mode"
$ClientMarker = Join-Path $DataRoot "client-mode"
$ServiceName = "LovelyTechPOSPostgres"
$FirewallRule = "Lovely Tech POS API"
$FirewallUdpRule = "Lovely Tech POS UDP Discovery"

New-Item -ItemType Directory -Force -Path $DataRoot | Out-Null
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $DataRoot "backups") | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $DataRoot "server-data") | Out-Null

function Write-Log {
    param([string]$Message)
    $line = "[{0}] {1}" -f (Get-Date).ToString("s"), $Message
    try {
        Add-Content -LiteralPath $LogFile -Value $line -Encoding UTF8
    } catch {
        Write-Host $line
    }
    Write-Host $line
}

function New-Secret {
    param([int]$ByteCount = 24)
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try {
        $bytes = New-Object byte[] $ByteCount
        $rng.GetBytes($bytes)
        return (($bytes | ForEach-Object { $_.ToString("x2") }) -join "")
    } finally {
        $rng.Dispose()
    }
}

function Read-Credentials {
    if (-not (Test-Path -LiteralPath $CredentialsFile)) {
        return $null
    }
    try {
        return Get-Content -LiteralPath $CredentialsFile -Raw | ConvertFrom-Json
    } catch {
        Write-Log "Existing db_credentials.json is unreadable: $($_.Exception.Message)"
        return $null
    }
}

function Write-Credentials {
    param([object]$Payload)
    $json = $Payload | ConvertTo-Json -Depth 4
    $utf8 = New-Object System.Text.UTF8Encoding -ArgumentList $false
    [System.IO.File]::WriteAllText($CredentialsFile, $json + "`r`n", $utf8)
}

function Set-PgSetting {
    param(
        [string]$File,
        [string]$Key,
        [string]$Value
    )
    if (-not (Test-Path -LiteralPath $File)) {
        throw "PostgreSQL config not found: $File"
    }
    $pattern = "(?m)^\s*" + [regex]::Escape($Key) + "\s*=.*$"
    $replacement = "$Key = $Value"
    $text = Get-Content -LiteralPath $File -Raw
    $regex = New-Object System.Text.RegularExpressions.Regex($pattern)
    if ($regex.IsMatch($text)) {
        $text = $regex.Replace($text, $replacement, 1)
    } else {
        $text = $text.TrimEnd() + "`r`n" + $replacement + "`r`n"
    }
    Set-Content -LiteralPath $File -Value $text -Encoding ASCII
}

function Resolve-PostgresHome {
    param([string]$Root)

    $direct = Join-Path $Root "pgsql"
    if (Test-Path -LiteralPath (Join-Path $direct "bin\initdb.exe")) {
        return $direct
    }

    $archives = @()
    $topZip = Join-Path $Root "pgsql.zip"
    if (Test-Path -LiteralPath $topZip) {
        $archives += Get-Item -LiteralPath $topZip
    }
    $zipDir = Join-Path $Root "pgsql_zip"
    if (Test-Path -LiteralPath $zipDir) {
        $archives += Get-ChildItem -LiteralPath $zipDir -Filter "*.zip" -File -ErrorAction SilentlyContinue
    }
    if ($archives.Count -eq 0) {
        return $null
    }

    $archive = $archives[0]
    $extract = Join-Path $env:TEMP ("ltpos-pgsql-" + [guid]::NewGuid().ToString("N"))
    New-Item -ItemType Directory -Force -Path $extract | Out-Null
    Write-Log "Extracting $($archive.FullName) to $direct"
    try {
        Expand-Archive -LiteralPath $archive.FullName -DestinationPath $extract -Force
        $candidate = Join-Path $extract "pgsql"
        if (-not (Test-Path -LiteralPath (Join-Path $candidate "bin\initdb.exe"))) {
            $initdb = Get-ChildItem -LiteralPath $extract -Recurse -Filter "initdb.exe" -File -ErrorAction SilentlyContinue | Select-Object -First 1
            if ($initdb) {
                $candidate = $initdb.Directory.Parent.FullName
            }
        }
        if (-not (Test-Path -LiteralPath (Join-Path $candidate "bin\initdb.exe"))) {
            throw "Archive does not contain pgsql\bin\initdb.exe"
        }
        if (Test-Path -LiteralPath $direct) {
            Remove-Item -LiteralPath $direct -Recurse -Force
        }
        Move-Item -LiteralPath $candidate -Destination $direct
        return $direct
    } finally {
        Remove-Item -LiteralPath $extract -Recurse -Force -ErrorAction SilentlyContinue
    }
}

function Get-PostgresMajorVersion {
    param([string]$PgHome)
    $postgres = Join-Path $PgHome "bin\postgres.exe"
    if (-not (Test-Path -LiteralPath $postgres)) {
        return $null
    }
    try {
        $text = (& $postgres --version 2>&1 | Out-String).Trim()
        if ($text -match '(\d+)\.') {
            return [int]$Matches[1]
        }
    } catch {
        Write-Log "Could not read bundled PostgreSQL version: $($_.Exception.Message)"
    }
    return $null
}

function Wait-ForPostgres {
    param(
        [string]$PgIsReady,
        [int]$Port
    )
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        & $PgIsReady -h 127.0.0.1 -p $Port *> $null
        if ($LASTEXITCODE -eq 0) {
            return $true
        }
        Start-Sleep -Seconds 1
    }
    return $false
}

$exitCode = 0

try {
    Write-Log "Configuring bundled PostgreSQL for $InstallDir"

    $pgHome = Resolve-PostgresHome -Root $InstallDir
    if (-not $pgHome) {
        Write-Log "WARNING: no PostgreSQL binaries found under $InstallDir (pgsql or pgsql.zip)."
        Write-Log "Install the release build produced by .github/workflows/build-release.yml."
        exit 0
    }

    $pgBin = Join-Path $pgHome "bin"
    $initdb = Join-Path $pgBin "initdb.exe"
    $pgCtl = Join-Path $pgBin "pg_ctl.exe"
    $pgIsReady = Join-Path $pgBin "pg_isready.exe"
    $psql = Join-Path $pgBin "psql.exe"
    foreach ($tool in @($initdb, $pgCtl, $psql)) {
        if (-not (Test-Path -LiteralPath $tool)) {
            throw "Missing PostgreSQL tool: $tool"
        }
    }

    $credentials = Read-Credentials
    $superPassword = $null
    $dbPassword = $null
    if ($credentials) {
        if ($credentials.superuser_password) { $superPassword = [string]$credentials.superuser_password }
        if ($credentials.password) { $dbPassword = [string]$credentials.password }
    }

    New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
    $clusterInitialized = Test-Path -LiteralPath (Join-Path $DataDir "PG_VERSION")

    # PostgreSQL major versions are not binary-compatible.  Release builds now
    # bundle PostgreSQL 18, while a machine installed from an older build can
    # still have a PostgreSQL 16 data directory.  Never start the new binaries
    # against the old cluster: stop with a clear, actionable message instead of
    # failing later with an opaque "database files are incompatible" error.
    $bundledMajor = Get-PostgresMajorVersion -PgHome $pgHome
    if ($bundledMajor) {
        Write-Log "Bundled PostgreSQL major version: $bundledMajor"
    }
    if ($clusterInitialized -and $bundledMajor) {
        $versionText = (Get-Content -LiteralPath (Join-Path $DataDir "PG_VERSION") -TotalCount 1 -ErrorAction SilentlyContinue)
        if ($versionText -match '^\s*(\d+)') {
            $existingMajor = [int]$Matches[1]
            if ($existingMajor -ne $bundledMajor) {
                throw ("Existing PostgreSQL data directory $DataDir was created by PostgreSQL $existingMajor, " +
                    "but this installer bundles PostgreSQL $bundledMajor. PostgreSQL major upgrades need a clean " +
                    "cluster. Stop the '$ServiceName' service, delete '$DataDir', then re-run this installer. " +
                    "Repositories can use scripts/reset_postgres_cluster.ps1 -Force. This deletes local POS data; " +
                    "take a backup first if the shop still needs it.")
            }
        }
    }

    if (-not $clusterInitialized) {
        if (-not $superPassword) { $superPassword = New-Secret 24 }
        Write-Log "Initializing PostgreSQL cluster at $DataDir"
        $passwordFile = Join-Path $env:TEMP ("ltpos-pgpass-" + [guid]::NewGuid().ToString("N"))
        try {
            [System.IO.File]::WriteAllText($passwordFile, $superPassword, [System.Text.Encoding]::ASCII)
            & $initdb -D $DataDir -U postgres --pwfile=$passwordFile --auth-local=scram-sha-256 --auth-host=scram-sha-256 --encoding=UTF8 --locale=C 2>&1 | ForEach-Object { Write-Log $_ }
            if ($LASTEXITCODE -ne 0) {
                throw "initdb failed with exit code $LASTEXITCODE"
            }
        } finally {
            Remove-Item -LiteralPath $passwordFile -Force -ErrorAction SilentlyContinue
        }
    } else {
        Write-Log "Existing PostgreSQL cluster detected; preserving data"
        if (-not $superPassword) {
            $superPassword = New-Secret 24
            Write-Log "WARNING: existing cluster has no stored superuser password"
        }
    }

    if (-not $dbPassword) { $dbPassword = New-Secret 24 }

    Set-PgSetting -File (Join-Path $DataDir "postgresql.conf") -Key "port" -Value "$Port"
    Set-PgSetting -File (Join-Path $DataDir "postgresql.conf") -Key "listen_addresses" -Value "'127.0.0.1'"

    $service = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
    if (-not $service) {
        Write-Log "Registering Windows service $ServiceName"
        & $pgCtl register -N $ServiceName -D $DataDir -S auto 2>&1 | ForEach-Object { Write-Log $_ }
        if ($LASTEXITCODE -ne 0) {
            throw "pg_ctl register failed with exit code $LASTEXITCODE"
        }
        $service = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
    }

    if ($service) {
        if ($service.Status -ne "Running") {
            Write-Log "Starting $ServiceName"
            Start-Service -Name $ServiceName
        }
    } else {
        Write-Log "Service registration unavailable; starting pg_ctl directly"
        & $pgCtl start -D $DataDir -w -t 60 2>&1 | ForEach-Object { Write-Log $_ }
    }

    if (-not (Wait-ForPostgres -PgIsReady $pgIsReady -Port $Port)) {
        throw "PostgreSQL did not accept connections on 127.0.0.1:$Port"
    }
    Write-Log "PostgreSQL is accepting connections on 127.0.0.1:$Port"

    $env:PGPASSWORD = $superPassword
    $escapedDbPassword = $dbPassword.Replace("'", "''")
    $roleExists = (& $psql -h 127.0.0.1 -p $Port -U postgres -d postgres -tAc "SELECT 1 FROM pg_roles WHERE rolname='lovely_pos'" 2>&1 | Out-String).Trim()
    if ($roleExists -eq "1") {
        & $psql -h 127.0.0.1 -p $Port -U postgres -d postgres -v ON_ERROR_STOP=1 -c "ALTER ROLE lovely_pos WITH LOGIN PASSWORD '$escapedDbPassword'" 2>&1 | ForEach-Object { Write-Log $_ }
        if ($LASTEXITCODE -ne 0) { throw "Could not update lovely_pos role password" }
    } else {
        & $psql -h 127.0.0.1 -p $Port -U postgres -d postgres -v ON_ERROR_STOP=1 -c "CREATE ROLE lovely_pos LOGIN PASSWORD '$escapedDbPassword'" 2>&1 | ForEach-Object { Write-Log $_ }
        if ($LASTEXITCODE -ne 0) { throw "Could not create lovely_pos role" }
    }

    $dbExists = (& $psql -h 127.0.0.1 -p $Port -U postgres -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname='lovely_tech_pos'" 2>&1 | Out-String).Trim()
    if ($dbExists -ne "1") {
        & $psql -h 127.0.0.1 -p $Port -U postgres -d postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE lovely_tech_pos OWNER lovely_pos ENCODING 'UTF8'" 2>&1 | ForEach-Object { Write-Log $_ }
        if ($LASTEXITCODE -ne 0) { throw "Could not create lovely_tech_pos database" }
    } else {
        & $psql -h 127.0.0.1 -p $Port -U postgres -d postgres -v ON_ERROR_STOP=1 -c "ALTER DATABASE lovely_tech_pos OWNER TO lovely_pos" *> $null
    }
    Remove-Item Env:\PGPASSWORD -ErrorAction SilentlyContinue

    Write-Credentials -Payload ([ordered]@{
        version             = 1
        host                = "127.0.0.1"
        port                = $Port
        user                = "lovely_pos"
        password            = $dbPassword
        database            = "lovely_tech_pos"
        superuser           = "postgres"
        superuser_password  = $superPassword
        provisioned_at      = (Get-Date).ToUniversalTime().ToString("o")
    })

    Set-Content -LiteralPath $ServerMarker -Value "1" -Encoding ASCII
    # Chunk 33 — a machine explicitly provisioned as SERVER must not keep a
    # stale client-mode marker from an earlier CLIENT install.
    Remove-Item -LiteralPath $ClientMarker -Force -ErrorAction SilentlyContinue

    $envPath = Join-Path $DataRoot ".env"
    if (-not (Test-Path -LiteralPath $envPath)) {
        $backendExe = Join-Path $InstallDir "backend\lovely-tech-backend.exe"
        if (Test-Path -LiteralPath $backendExe) {
            Write-Log "Generating deployment environment with $backendExe"
            # console=False makes this a GUI-subsystem EXE, so PowerShell will
            # not reliably wait for a `&` invocation. Start-Process -Wait keeps
            # the installer from racing the generated file and writing the
            # fallback .env over it.
            $envProcess = Start-Process -FilePath $backendExe -ArgumentList "--generate-env" -Wait -PassThru -WindowStyle Hidden
            if ($envProcess.ExitCode -ne 0) {
                Write-Log "Backend env generation returned $($envProcess.ExitCode)"
            }
        }
    }

    if (-not (Test-Path -LiteralPath $envPath)) {
        Write-Log "Writing fallback deployment environment"
        $encodedPassword = [uri]::EscapeDataString($dbPassword)
        $envLines = @(
            "# Generated by the Lovely Tech POS installer.",
            "APP_ENV=production",
            "API_HOST=0.0.0.0",
            "API_PORT=8000",
            "DATABASE_URL=postgresql+psycopg://lovely_pos:$encodedPassword@127.0.0.1:$Port/lovely_tech_pos",
            "SECRET_KEY=$(New-Secret 32)",
            "POS_EMERGENCY_KEY=$(New-Secret 32)",
            "BACKUP_ROOT=C:/ProgramData/LovelyTechPOS/backups",
            "MACHINE_PREFS_FILE=C:/ProgramData/LovelyTechPOS/machine_prefs.json",
            "INSTANCE_ID_FILE=C:/ProgramData/LovelyTechPOS/server-data/instance.json",
            "PG_DUMP_BIN=$((Join-Path $pgBin 'pg_dump.exe').Replace('\', '/'))",
            "PG_RESTORE_BIN=$((Join-Path $pgBin 'pg_restore.exe').Replace('\', '/'))",
            "PSQL_BIN=$((Join-Path $pgBin 'psql.exe').Replace('\', '/'))",
            "LTPOS_SERVER_MODE=1"
        )
        $utf8 = New-Object System.Text.UTF8Encoding -ArgumentList $false
        [System.IO.File]::WriteAllText($envPath, ($envLines -join "`r`n") + "`r`n", $utf8)
    }

    try {
        $rule = Get-NetFirewallRule -DisplayName $FirewallRule -ErrorAction SilentlyContinue
        if (-not $rule) {
            New-NetFirewallRule -DisplayName $FirewallRule -Direction Inbound -Action Allow -Protocol TCP -LocalPort 8000 -Profile Domain,Private | Out-Null
            Write-Log "Added firewall rule for TCP 8000"
        }
        $udpRule = Get-NetFirewallRule -DisplayName $FirewallUdpRule -ErrorAction SilentlyContinue
        if (-not $udpRule) {
            New-NetFirewallRule -DisplayName $FirewallUdpRule -Direction Inbound -Action Allow -Protocol UDP -LocalPort 47891 -Profile Domain,Private | Out-Null
            Write-Log "Added firewall rule for UDP 47891 (layered LAN discovery)"
        }
    } catch {
        Write-Log "WARNING: could not add firewall rule: $($_.Exception.Message)"
    }

    Write-Log "PostgreSQL provisioning complete"
} catch {
    Write-Log "ERROR: $($_.Exception.Message)"
    Write-Log $_.ScriptStackTrace
    $exitCode = 1
}

exit $exitCode
