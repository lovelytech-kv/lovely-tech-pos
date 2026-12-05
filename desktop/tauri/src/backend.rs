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

use std::net::{TcpStream, ToSocketAddrs};
use std::path::PathBuf;
use std::process::{Child, Command};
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

enum StartMode {
    Auto,
    Always,
    Never,
}

/// `LTPOS_EMBEDDED_BACKEND`:
/// - `1/true/yes/on`  -> always spawn;
/// - `0/false/no/off` -> never spawn;
/// - unset/anything else -> AUTO: spawn only when a deployment `.env` exists,
///   which keeps CLIENT machines (same installer, no local database) quiet.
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

/// Deployment `.env` the bundled backend will read (same resolution as
/// `backend/run.py`: `LTPOS_ENV_FILE`, else `<LTPOS_INSTALL_DIR>/.env`).
fn deployment_env_file() -> PathBuf {
    if let Ok(path) = std::env::var("LTPOS_ENV_FILE") {
        if !path.trim().is_empty() {
            return PathBuf::from(path);
        }
    }
    let install_dir = std::env::var("LTPOS_INSTALL_DIR")
        .unwrap_or_else(|_| r"C:\ProgramData\LovelyTechPOS".to_string());
    PathBuf::from(install_dir).join(".env")
}

fn deployment_config_present() -> bool {
    deployment_env_file().is_file()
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

    match embedded_start_mode() {
        StartMode::Never => {
            log("[backend] embedded backend disabled by LTPOS_EMBEDDED_BACKEND");
            return Ok(None);
        }
        StartMode::Auto if !deployment_config_present() => {
            log(&format!(
                "[backend] no deployment .env at {}; assuming CLIENT, not starting embedded backend",
                deployment_env_file().display()
            ));
            return Ok(None);
        }
        _ => {}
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

    let child = Command::new(&exe)
        .current_dir(&working_dir)
        .spawn()
        .map_err(|error| format!("Could not start {}: {error}", exe.display()))?;

    let pid = child.id();
    *child_slot = Some(child);
    log(&format!("[backend] started {} (pid {pid})", exe.display()));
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
