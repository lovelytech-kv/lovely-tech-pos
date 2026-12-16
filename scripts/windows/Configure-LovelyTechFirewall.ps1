$ErrorActionPreference = "Stop"
New-NetFirewallRule -DisplayName "Lovely Tech POS FastAPI 8000" -Direction Inbound -Protocol TCP -LocalPort 8000 -Action Allow -Profile Private -ErrorAction SilentlyContinue | Out-Null
New-NetFirewallRule -DisplayName "Lovely Tech POS UDP Discovery 47891" -Direction Inbound -Protocol UDP -LocalPort 47891 -Action Allow -Profile Private -ErrorAction SilentlyContinue | Out-Null
Write-Host "Private-network TCP 8000 and UDP 47891 rules configured."
