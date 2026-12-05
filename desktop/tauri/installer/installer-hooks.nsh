; Lovely Tech POS — NSIS hooks (Chunk 32).
;
; Tauri copies `bundle.resources` into $INSTDIR before NSIS_HOOK_POSTINSTALL.
; At this point the portable PostgreSQL tree is at $INSTDIR\pgsql and the
; PowerShell helper is at $INSTDIR\installer\postgres-setup.ps1.
;
; The hook is idempotent: upgrades keep the existing cluster, database and
; deployment .env. Full logging goes to
; C:\ProgramData\LovelyTechPOS\logs\install-postgres.log.

!macro NSIS_HOOK_POSTINSTALL
  DetailPrint "Configuring bundled PostgreSQL and deployment environment..."
  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\installer\postgres-setup.ps1" -InstallDir "$INSTDIR"'
  Pop $0
  StrCmp $0 "0" postgres_hook_done
  DetailPrint "PostgreSQL setup returned $0 (see C:\ProgramData\LovelyTechPOS\logs\install-postgres.log)"
  IfSilent postgres_hook_done
  MessageBox MB_ICONEXCLAMATION|MB_OK "PostgreSQL setup did not complete (code $0).$\r$\n$\r$\nLovely Tech POS is installed, but the local server may not start. See C:\ProgramData\LovelyTechPOS\logs\install-postgres.log."
  postgres_hook_done:
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  DetailPrint "Stopping bundled PostgreSQL service..."
  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\installer\postgres-uninstall.ps1" -InstallDir "$INSTDIR"'
  Pop $0
  DetailPrint "PostgreSQL uninstall returned $0"
!macroend
