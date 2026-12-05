# Lovely Tech POS — Tauri 2 Windows Client

This is the Windows desktop shell. The frontend is built from `frontend/dist` and talks to the FastAPI server over the configured LAN API base URL.

## Build prerequisites

On the Windows build laptop:

- Node.js 20+ and npm
- Rust stable (MSVC toolchain) and the Visual Studio C++ build tools
- WebView2 runtime (present on current Windows 10/11)
- Tauri CLI (installed locally by `npm install` below)

The cashier/client laptop does not need the development toolchain; it only runs the built EXE.

## Build

```powershell
cd desktop\tauri
npm install
npm run tauri build
```

Tauri runs `beforeBuildCommand` from `tauri.conf.json`
(`cd ../../frontend && npm run build`) before compiling the Rust shell, so
`frontend/dist` is always fresh. The built executable lands in
`desktop/tauri/target/release/`.

## Autostart (Chunk 30a)

The client owns its own per-user startup entry through
`tauri-plugin-autostart` (HKCU of the signed-in user). The SERVER backend is a
Windows Task Scheduler ONLOGON task instead, because a backend running as
SYSTEM cannot use the shop owner's HKCU. The Settings → Windows Startup toggle
drives both.
