<#
.SYNOPSIS
    Destructively reset the local Lovely Tech POS PostgreSQL cluster.

.DESCRIPTION
    PostgreSQL major versions cannot read each other's data directories.  When
    the bundled server moves from PostgreSQL 16 to PostgreSQL 18, the old
    C:\ProgramData\LovelyTechPOS\pgsql-data cluster must be removed before the
    installer can initdb a fresh PostgreSQL 18 cluster.

    This script:
      1. stops and removes the LovelyTechPOSPostgres Windows service (if any);
      2. deletes the PostgreSQL data directory;
      3. optionally deletes db_credentials.json and the deployment .env so the
         installer provisions fresh credentials.

    ALL LOCAL POS DATA IS LOST.  Run this only on a test/reset machine, or after
    taking a backup.  It refuses to run unless -Force is supplied.

.EXAMPLE
    # Elevated PowerShell on the POS server
    .\scripts\reset_postgres_cluster.ps1 -Force

.EXAMPLE
    # Also force new database credentials and a fresh .env
    .\scripts\reset_postgres_cluster.ps1 -Force -RemoveCredentials
#>
param(
    [string]$DataRoot = "C:\ProgramData\LovelyTechPOS",
    [string]$ServiceName = "LovelyTechPOSPostgres",
    [switch]$RemoveCredentials,
    [switch]$Force
)

$ErrorActionPreference = "Stop"

if (-not $Force) {
    throw "Refusing to delete the POS database without -Force. This permanently deletes local shop data."
}

$DataDir = Join-Path $DataRoot "pgsql-data"
$CredentialsFile = Join-Path $DataRoot "db_credentials.json"
$EnvFile = Join-Path $DataRoot ".env"

# Safety: only ever remove the expected cluster path.
$resolvedRoot = [System.IO.Path]::GetFullPath($DataRoot).TrimEnd('\')
$resolvedData = [System.IO.Path]::GetFullPath($DataDir).TrimEnd('\')
if (-not $resolvedData.StartsWith($resolvedRoot + '\', [System.StringComparison]::OrdinalIgnoreCase) -or
    ([System.IO.Path]::GetFileName($resolvedData) -ne "pgsql-data")) {
    throw "Refusing to remove unexpected data directory: $resolvedData"
}

$isAdmin = ([Security.Principal.WindowsPrincipal] [Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
    throw "Run this script from an elevated (Administrator) PowerShell window."
}

Write-Host "Resetting Lovely Tech POS PostgreSQL cluster"
Write-Host "  data directory: $resolvedData"

$service = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
if ($service) {
    if ($service.Status -ne "Stopped") {
        Write-Host "  stopping service $ServiceName"
        Stop-Service -Name $ServiceName -Force -ErrorAction SilentlyContinue
        for ($i = 0; $i -lt 30; $i++) {
            $service = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
            if (-not $service -or $service.Status -eq "Stopped") { break }
            Start-Sleep -Seconds 1
        }
    }
    Write-Host "  removing service $ServiceName"
    & sc.exe delete $ServiceName | Out-Null
    if ($LASTEXITCODE -ne 0) {
        Write-Warning "Could not remove service $ServiceName (exit $LASTEXITCODE). Delete it manually if it remains."
    }
} else {
    Write-Host "  service $ServiceName not registered; continuing"
}

if (Test-Path -LiteralPath $resolvedData) {
    Write-Host "  deleting $resolvedData"
    Remove-Item -LiteralPath $resolvedData -Recurse -Force
} else {
    Write-Host "  data directory already absent"
}

if ($RemoveCredentials) {
    foreach ($path in @($CredentialsFile, $EnvFile)) {
        if (Test-Path -LiteralPath $path) {
            Write-Host "  deleting $path"
            Remove-Item -LiteralPath $path -Force
        }
    }
}

Write-Host "Done. Re-run the Lovely Tech POS installer (or postgres-setup.ps1) to create a fresh PostgreSQL 18 cluster."
