//! Chunk 30b — start the bundled FastAPI backend from the desktop shell.
//!
//! The PyInstaller onedir output (`backend/dist/lovely-tech-backend/`) is copied
//! into the installer as a Tauri resource (see `bundle.resources` in
//! `tauri.conf.json`). At runtime it lives at `$RESOURCE/backend/`, next to the
//! client EXE.
//!
//! The backend is only spawned when nothing is already serving the API port.
//! That keeps the ONLOGON Task Scheduler entry created by Chunk 30a and the app
//! from starting two copies on the same SERVER machine. A missing binary or a
//! failed spawn is logged but never blocks the UI: the frontend already has an
//! offline banner and the operator can start the backend manually.

use std::fs;
use std::net::{TcpStream, ToSocketAddrs};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;

use tauri::path::BaseDirectory;
use tauri::{AppHandle, Manager};

/// Resource path of the backend EXE as configured in `bundle.resources`.
const BACKEND_EXE: &str = "backend/lovely-tech-backend.exe";
const DEFAULT_BACKEND_PORT: u16 = 8000;
const PROBE_TIMEOUT: Duration = Duration::from_millis(300);

/// Holds the child process so it can be terminated when the app exits.
#[derive(Default)]
pub struct BackendProcess(pub Mutex<Option<Child>>);

/// Best-effort diagnostic log. A release GUI app has no console, so writing to
/// stderr can fail; that must never panic the desktop shell.
pub fn log(message: &str) {
    use std::io::Write;
    let _ = writeln!(std::io::stderr(), "{message}");
}

fn backend_port() -> u16 {
    std::env::var("LTPOS_PORT")
        .ok()
        .and_then(|value| value.trim().parse::<u16>().ok())
        .unwrap_or(DEFAULT_BACKEND_PORT)
}

#[derive(Clone, Copy)]
enum StartMode {
    Auto,
    Always,
    Never,
}

/// This PC's role, as chosen on the Chunk 33 installer page.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MachineRole {
    Server,
    Client,
}

impl MachineRole {
    pub fn as_str(self) -> &'static str {
        match self {
            MachineRole::Server => "SERVER",
            MachineRole::Client => "CLIENT",
        }
    }
}

/// `LTPOS_EMBEDDED_BACKEND`:
/// - `1/true/yes/on`  -> always spawn (unless the installer wrote a CLIENT marker);
/// - `0/false/no/off` -> never spawn;
/// - unset/anything else -> AUTO: spawn only on a SERVER, which keeps CLIENT
///   machines (same installer, no local database) quiet.
fn embedded_start_mode() -> StartMode {
    match std::env::var("LTPOS_EMBEDDED_BACKEND") {
        Ok(value) => match value.trim().to_ascii_lowercase().as_str() {
            "1" | "true" | "yes" | "on" => StartMode::Always,
            "0" | "false" | "no" | "off" => StartMode::Never,
            _ => StartMode::Auto,
        },
        Err(_) => StartMode::Auto,
    }
}

/// ProgramData root shared by the installer, PostgreSQL service and backend.
fn install_dir() -> PathBuf {
    std::env::var("LTPOS_INSTALL_DIR")
        .map(|value| value.trim().to_string())
        .ok()
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\ProgramData\LovelyTechPOS"))
}

/// Deployment `.env` the bundled backend will read (same resolution as
/// `backend/run.py`: `LTPOS_ENV_FILE`, else `<LTPOS_INSTALL_DIR>/.env`).
fn deployment_env_file() -> PathBuf {
    if let Ok(path) = std::env::var("LTPOS_ENV_FILE") {
        if !path.trim().is_empty() {
            return PathBuf::from(path);
        }
    }
    install_dir().join(".env")
}

/// Durable backend log. The shipped EXE is built with `console=False`, so both
/// the PyInstaller bootloader and the child's redirected stdout/stderr need a
/// file sink for diagnosis on the shop laptop.
fn backend_log_file() -> PathBuf {
    install_dir().join("logs").join("backend.log")
}

/// Opening the same path twice is intentional: stdout and stderr need separate
/// handles so the OS cannot truncate the file when the second stream opens.
fn open_backend_log() -> Option<fs::File> {
    let path = backend_log_file();
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .ok()
}

/// Written by `postgres-setup.ps1` after the bundled cluster is provisioned.
/// On first launch the `.env` may not exist yet; the backend creates it from
/// `db_credentials.json`. The marker keeps AUTO mode from treating that first
/// launch as a CLIENT machine.
fn server_marker_file() -> PathBuf {
    install_dir().join("server-mode")
}

/// Written by the Chunk 33 installer when the operator chooses CLIENT.
fn client_marker_file() -> PathBuf {
    install_dir().join("client-mode")
}

fn deployment_config_present() -> bool {
    deployment_env_file().is_file() || server_marker_file().is_file()
}

/// Resolve this PC's role.
///
/// Chunk 34 precedence:
/// 1. `server-mode` marker. The installer writes this only after the bundled
///    PostgreSQL cluster was provisioned, so it always means SERVER and must
///    win over a stale `client-mode` marker or a leftover env override.
/// 2. `LTPOS_ROLE=SERVER|CLIENT` (explicit override for diagnostics/dev).
/// 3. `client-mode` marker written by the installer for a till PC.
/// 4. Deployment `.env` (a SERVER install may be mid-provisioning).
/// 5. SERVER by default. The installer always writes one of the markers, so an
///    unknown first run means provisioning was interrupted; defaulting to
///    CLIENT there would leave the main shop PC with no backend and no UI.
pub fn machine_role() -> MachineRole {
    if server_marker_file().is_file() {
        return MachineRole::Server;
    }
    if let Ok(value) = std::env::var("LTPOS_ROLE") {
        match value.trim().to_ascii_uppercase().as_str() {
            "SERVER" => return MachineRole::Server,
            "CLIENT" => return MachineRole::Client,
            _ => {}
        }
    }
    if client_marker_file().is_file() {
        return MachineRole::Client;
    }
    if deployment_config_present() {
        return MachineRole::Server;
    }
    MachineRole::Server
}

pub fn machine_role_name() -> &'static str {
    machine_role().as_str()
}

/// Exposed to the webview so `discovery.ts` can skip the loopback probe on a
/// CLIENT when the injected `window.__LTPOS_ROLE__` was not available yet.
#[tauri::command]
pub fn get_machine_role() -> String {
    machine_role_name().to_string()
}

fn probe_backend(host: &str, port: u16) -> bool {
    let address = match (host, port).to_socket_addrs() {
        Ok(mut addresses) => match addresses.next() {
            Some(address) => address,
            None => return false,
        },
        Err(_) => return false,
    };
    TcpStream::connect_timeout(&address, PROBE_TIMEOUT).is_ok()
}

fn backend_already_running(port: u16) -> bool {
    let mut hosts = vec!["127.0.0.1".to_string()];
    if let Ok(configured) = std::env::var("LTPOS_HOST") {
        let configured = configured.trim();
        // Wildcard binds are reachable through loopback; probing them directly
        // is not portable.
        if !configured.is_empty()
            && configured != "0.0.0.0"
            && configured != "::"
            && configured != "127.0.0.1"
        {
            hosts.push(configured.to_string());
        }
    }
    hosts.iter().any(|host| probe_backend(host, port))
}

fn backend_exe_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .resolve(BACKEND_EXE, BaseDirectory::Resource)
        .map_err(|error| format!("Could not resolve the bundled backend path: {error}"))
}

/// Start the bundled backend if it is not already running.
///
/// Returns the spawned PID, an existing PID when this shell already owns the
/// process, or `None` when the start was skipped (already listening/disabled).
#[tauri::command]
pub fn start_backend(app: AppHandle) -> Result<Option<u32>, String> {
    start_backend_impl(&app)
}

/// Shared implementation used by both the command and `main`'s setup hook.
pub fn start_backend_impl(app: &AppHandle) -> Result<Option<u32>, String> {
    let state = app.state::<BackendProcess>();
    let mut child_slot = state
        .0
        .lock()
        .map_err(|_| "Backend process lock is poisoned".to_string())?;

    if let Some(mut child) = child_slot.take() {
        match child.try_wait() {
            Ok(None) => {
                let pid = child.id();
                *child_slot = Some(child);
                return Ok(Some(pid));
            }
            // The process exited; dropping the stale handle is enough.
            _ => {}
        }
    }

    let start_mode = embedded_start_mode();
    // Chunk 34 — a provisioned SERVER must never be left without its local
    // backend. The marker is written by the installer after PostgreSQL is
    // ready, so it also overrides an accidental LTPOS_EMBEDDED_BACKEND=0.
    let provisioned_server = server_marker_file().is_file();
    if matches!(start_mode, StartMode::Never) && !provisioned_server {
        log("[backend] embedded backend disabled by LTPOS_EMBEDDED_BACKEND");
        return Ok(None);
    }

    // Chunk 33 — a CLIENT must be a no-op: the app opens the webview and the
    // frontend discovers the SERVER on the LAN. The explicit client-mode
    // marker always wins, even when a developer sets LTPOS_EMBEDDED_BACKEND=1;
    // without a marker, `Always` remains an escape hatch for dev machines.
    if machine_role() == MachineRole::Client
        && (client_marker_file().is_file() || !matches!(start_mode, StartMode::Always))
    {
        log(&format!(
            "[backend] machine role is CLIENT (client marker: {}); not starting the embedded backend",
            client_marker_file().display()
        ));
        return Ok(None);
    }

    let port = backend_port();
    if backend_already_running(port) {
        log(&format!(
            "[backend] API port {port} is already serving; not spawning a second backend"
        ));
        return Ok(None);
    }

    let exe = backend_exe_path(app)?;
    if !exe.is_file() {
        return Err(format!(
            "Bundled backend not found at {}. Reinstall the app or set LTPOS_EMBEDDED_BACKEND=0.",
            exe.display()
        ));
    }

    let working_dir = exe
        .parent()
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    // <install>/backend/lovely-tech-backend.exe -> <install> (holds pgsql/)
    let app_install_dir = working_dir
        .parent()
        .map(PathBuf::from)
        .unwrap_or_else(|| working_dir.clone());

    // Chunk 32 — pass the installer-created deployment environment explicitly
    // so the bundled backend resolves the same ProgramData path regardless of
    // the working directory or the desktop shell's process environment.
    let log_path = backend_log_file();
    let mut command = Command::new(&exe);
    command
        .current_dir(&working_dir)
        .env("LTPOS_ENV_FILE", deployment_env_file())
        .env("LTPOS_INSTALL_DIR", install_dir())
        .env("LTPOS_APP_DIR", app_install_dir)
        .env("LTPOS_BACKEND_LOG", &log_path)
        // Chunk 35 — lets run.py notice an ungraceful shell crash and exit
        // instead of leaving an orphaned API server behind.
        .env("LTPOS_PARENT_PID", std::process::id().to_string());

    // Chunk 35 — console=False already builds a GUI-subsystem EXE; this flag
    // remains a belt-and-braces guard for anyone building with console=True.
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }

    // Bootloader failures happen before Python configures logging, so give the
    // child real stdout/stderr handles instead of inheriting the GUI shell's
    // absent console.
    match open_backend_log() {
        Some(file) => {
            command.stdout(Stdio::from(file));
        }
        None => {
            command.stdout(Stdio::null());
        }
    }
    match open_backend_log() {
        Some(file) => {
            command.stderr(Stdio::from(file));
        }
        None => {
            command.stderr(Stdio::null());
        }
    }

    let child = command
        .spawn()
        .map_err(|error| format!("Could not start {}: {error}", exe.display()))?;

    let pid = child.id();
    *child_slot = Some(child);
    log(&format!(
        "[backend] started {} (pid {pid}); log {}",
        exe.display(),
        log_path.display()
    ));
    Ok(Some(pid))
}

/// Stop the child process owned by this shell, if any.
pub fn stop_backend(app: &AppHandle) {
    let Some(state) = app.try_state::<BackendProcess>() else {
        return;
    };
    let Ok(mut child_slot) = state.0.lock() else {
        return;
    };
    if let Some(mut child) = child_slot.take() {
        let _ = child.kill();
        let _ = child.wait();
    }
}
