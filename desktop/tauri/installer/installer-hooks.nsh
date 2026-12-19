; Lovely Tech POS — NSIS hooks (Chunk 33; English-only in Chunk 34).
;
; Tauri copies `bundle.resources` into $INSTDIR before NSIS_HOOK_POSTINSTALL.
; At this point the portable PostgreSQL tree is at $INSTDIR\pgsql and the
; PowerShell helper is at $INSTDIR\installer\postgres-setup.ps1.
;
; The role-selection page is English-only: the NSIS default font does not
; render Sinhala, so the UI uses plain ASCII labels.
;   SERVER — the main shop PC. Provision the bundled PostgreSQL cluster,
;            write the server-mode marker and generate the deployment .env.
;   CLIENT — a cashier/till PC. Do NOT touch PostgreSQL, do NOT create the
;            server-mode marker or .env; only write the client-mode marker so
;            the desktop shell never spawns a local backend.
;
; Tauri includes this file before the MUI page list, so the role page is the
; first page shown by the interactive installer. Silent installs (/S) skip it;
; use /SERVER or /CLIENT on the command line (the previous role is preserved
; when neither flag is given).
;
; The hook is idempotent: upgrades keep the existing cluster, database,
; deployment .env and role. Full logging goes to
; C:\ProgramData\LovelyTechPOS\logs\install-postgres.log.

!include "LogicLib.nsh"
!include "nsDialogs.nsh"

; Keep this in sync with postgres-setup.ps1. NSIS has no $COMMONAPPDATA
; constant, and C:\ProgramData is not localised on Windows.
!define LTPOS_DATA_ROOT "C:\ProgramData\LovelyTechPOS"
!define LTPOS_SERVER_MARKER "C:\ProgramData\LovelyTechPOS\server-mode"
!define LTPOS_CLIENT_MARKER "C:\ProgramData\LovelyTechPOS\client-mode"

Var Role
Var RoleDialog
Var RoleServerRadio
Var RoleClientRadio
Var RoleCmdLine
Var RoleOption

; Interactive role page (first page). Runs before MUI_PAGE_WELCOME because the
; hooks file is included ahead of the page list in Tauri's NSIS template.
Page custom RolePage RolePageLeave

Function RolePage
  ; Preserve an existing role on upgrade, otherwise default to SERVER.
  ; A pre-Chunk-33 install has no markers; if it is already installed and has
  ; no server marker, treat it as a CLIENT instead of silently promoting it.
  ; Only initialise once so going Back from the next page keeps the selection.
  ${If} $Role == ""
    StrCpy $Role "SERVER"
    ${If} ${FileExists} "${LTPOS_CLIENT_MARKER}"
      StrCpy $Role "CLIENT"
    ${ElseIf} ${FileExists} "$INSTDIR\uninstall.exe"
      ${IfNot} ${FileExists} "${LTPOS_SERVER_MARKER}"
        StrCpy $Role "CLIENT"
      ${EndIf}
    ${EndIf}
  ${EndIf}

  ; Passive (/P) and update (/UPDATE) installs must not block on a page.
  ; $Role is already resolved above, so POSTINSTALL still sees the right value.
  ${GetParameters} $RoleCmdLine
  ${GetOptions} $RoleCmdLine "/P" $RoleOption
  ${IfNot} ${Errors}
    Abort
  ${EndIf}
  ${GetOptions} $RoleCmdLine "/UPDATE" $RoleOption
  ${IfNot} ${Errors}
    Abort
  ${EndIf}

  !insertmacro MUI_HEADER_TEXT "Select this PC's role" "SERVER = main shop PC. CLIENT = cashier/till PC."

  nsDialogs::Create 1018
  Pop $RoleDialog
  ${If} $RoleDialog == error
    Abort
  ${EndIf}

  ${NSD_CreateLabel} 0 0 100% 24u "Select this PC's role:"
  Pop $0

  ${NSD_CreateRadioButton} 0 28u 100% 32u "SERVER - Main Shop PC (database + all data)"
  Pop $RoleServerRadio

  ${NSD_CreateRadioButton} 0 64u 100% 32u "CLIENT - Cashier/Till PC (LAN)"
  Pop $RoleClientRadio

  ${NSD_CreateLabel} 0 100u 100% 26u "The SERVER stores all data and runs the database. CLIENT PCs connect over the LAN and install no database."
  Pop $0

  ${If} $Role == "CLIENT"
    ${NSD_Check} $RoleClientRadio
  ${Else}
    ${NSD_Check} $RoleServerRadio
  ${EndIf}

  nsDialogs::Show
FunctionEnd

Function RolePageLeave
  ${NSD_GetState} $RoleServerRadio $0
  ; NSD_GetState returns 1 for a checked radio button.
  ${If} $0 == 1
    StrCpy $Role "SERVER"
  ${Else}
    StrCpy $Role "CLIENT"
  ${EndIf}
FunctionEnd

!macro NSIS_HOOK_PREINSTALL
  ; Chunk 14 — on SERVER, closing the frontend leaves the backend running.
  ; Terminate any running backend/app binaries before replacing files during
  ; install/upgrade. Exit codes (e.g. 128 when not running) are ignored.
  DetailPrint "Stopping running Lovely Tech POS processes before install..."
  nsExec::ExecToLog 'taskkill /F /IM lovely-tech-backend.exe'
  Pop $0
  nsExec::ExecToLog 'taskkill /F /IM lovely-tech-pos.exe'
  Pop $0
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; Resolve the role for silent installs where the page never ran.
  ${If} $Role == ""
    StrCpy $Role "SERVER"
    ${GetParameters} $RoleCmdLine
    ${GetOptions} $RoleCmdLine "/CLIENT" $RoleOption
    ${IfNot} ${Errors}
      StrCpy $Role "CLIENT"
    ${EndIf}
    ${GetOptions} $RoleCmdLine "/SERVER" $RoleOption
    ${IfNot} ${Errors}
      StrCpy $Role "SERVER"
    ${Else}
      ${If} ${FileExists} "${LTPOS_CLIENT_MARKER}"
        StrCpy $Role "CLIENT"
      ${EndIf}
    ${EndIf}
  ${EndIf}

  CreateDirectory "${LTPOS_DATA_ROOT}"

  ${If} $Role == "CLIENT"
    DetailPrint "Configuring this PC as a CLIENT (no local database)..."
    ; Chunk 33 — CLIENT: never run postgres-setup.ps1 and never create
    ; server-mode or .env. The client-mode marker makes the desktop shell skip
    ; the embedded backend and lets discovery go straight to the LAN.
    FileOpen $0 "${LTPOS_CLIENT_MARKER}" w
    FileWrite $0 "1"
    FileClose $0
    DetailPrint "CLIENT role configured; the app will discover the SERVER on the LAN."
  ${Else}
    DetailPrint "Configuring this PC as the SERVER (bundled PostgreSQL)..."
    ; A previous CLIENT install must not keep overriding the SERVER role.
    Delete "${LTPOS_CLIENT_MARKER}"
    nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\installer\postgres-setup.ps1" -InstallDir "$INSTDIR"'
    Pop $0
    StrCmp $0 "0" postgres_hook_done
    DetailPrint "PostgreSQL setup returned $0 (see C:\ProgramData\LovelyTechPOS\logs\install-postgres.log)"
    IfSilent postgres_hook_done
    MessageBox MB_ICONEXCLAMATION|MB_OK "PostgreSQL setup did not complete (code $0).$\r$\n$\r$\nLovely Tech POS is installed, but the local server may not start. See C:\ProgramData\LovelyTechPOS\logs\install-postgres.log."
    postgres_hook_done:
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; Chunk 14 — terminate any detached backend or desktop app process before
  ; removing files. Errors (e.g. process already stopped) are ignored.
  DetailPrint "Stopping running Lovely Tech POS processes..."
  nsExec::ExecToLog 'taskkill /F /IM lovely-tech-backend.exe'
  Pop $0
  nsExec::ExecToLog 'taskkill /F /IM lovely-tech-pos.exe'
  Pop $0

  ; The role marker is configuration, not shop data; remove it so a later
  ; install asks again. The database directory is intentionally preserved.
  Delete "${LTPOS_CLIENT_MARKER}"

  DetailPrint "Stopping bundled PostgreSQL service..."
  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\installer\postgres-uninstall.ps1" -InstallDir "$INSTDIR"'
  Pop $0
  DetailPrint "PostgreSQL uninstall returned $0"
!macroend
