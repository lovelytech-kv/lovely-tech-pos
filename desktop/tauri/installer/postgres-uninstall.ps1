<#
.SYNOPSIS
    Stop and unregister the bundled PostgreSQL service during uninstall.

.DESCRIPTION
    Shop data in C:\ProgramData\LovelyTechPOS\pgsql-data is intentionally kept.
    Uninstallers must never destroy a business database; an operator can remove
    the folder after taking a backup.
#>
param(
    [Parameter(Mandatory = $true)]
    [string]$InstallDir
)

$ErrorActionPreference = "Continue"

$DataRoot = "C:\ProgramData\LovelyTechPOS"
$LogDir = Join-Path $DataRoot "logs"
$LogFile = Join-Path $LogDir "uninstall-postgres.log"
$ServiceName = "LovelyTechPOSPostgres"
$FirewallRule = "Lovely Tech POS API"
$FirewallUdpRule = "Lovely Tech POS UDP Discovery"
$DataDir = Join-Path $DataRoot "pgsql-data"

New-Item -ItemType Directory -Force -Path $LogDir | Out-Null

function Write-Log {
    param([string]$Message)
    Add-Content -LiteralPath $LogFile -Value ("[{0}] {1}" -f (Get-Date).ToString("s"), $Message) -Encoding UTF8
}

try {
    $pgHome = Join-Path $InstallDir "pgsql"
    $pgCtl = Join-Path $pgHome "bin\pg_ctl.exe"

    $service = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
    if ($service) {
        if ($service.Status -eq "Running") {
            Write-Log "Stopping $ServiceName"
            Stop-Service -Name $ServiceName -Force -ErrorAction SilentlyContinue
        }
        if (Test-Path -LiteralPath $pgCtl) {
            Write-Log "Unregistering $ServiceName"
            & $pgCtl unregister -N $ServiceName 2>&1 | ForEach-Object { Write-Log $_ }
        } else {
            & sc.exe delete $ServiceName 2>&1 | ForEach-Object { Write-Log $_ }
        }
    }

    try {
        $rule = Get-NetFirewallRule -DisplayName $FirewallRule -ErrorAction SilentlyContinue
        if ($rule) {
            Remove-NetFirewallRule -DisplayName $FirewallRule -ErrorAction SilentlyContinue
            Write-Log "Removed firewall rule $FirewallRule"
        }
        $udpRule = Get-NetFirewallRule -DisplayName $FirewallUdpRule -ErrorAction SilentlyContinue
        if ($udpRule) {
            Remove-NetFirewallRule -DisplayName $FirewallUdpRule -ErrorAction SilentlyContinue
            Write-Log "Removed firewall rule $FirewallUdpRule"
        }
    } catch {
        Write-Log "Could not remove firewall rule: $($_.Exception.Message)"
    }

    Write-Log "Uninstall complete. Shop data preserved at $DataDir"
} catch {
    Write-Log "ERROR: $($_.Exception.Message)"
}
