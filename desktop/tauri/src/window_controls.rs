//! Chunk 10b — custom title bar window controls and one-shot close.
//!
//! The OS title bar is hidden (`decorations: false` in `tauri.conf.json`), so
//! the frontend `TitleBar` drives minimize / maximize / close through these
//! commands. Close always reuses `backend::stop_backend` so the bundled
//! backend child process is terminated before the shell exits.

use tauri::{Emitter, Manager, Window};

use crate::backend;

/// Emitted to the webview whenever the window's maximized state changes.
pub const WINDOW_MAXIMIZED_CHANGED_EVENT: &str = "window-maximized-changed";

/// Pure toggle helper, kept separate so it can be unit tested without a
/// running Tauri event loop.
fn next_maximized_state(currently_maximized: bool) -> bool {
    !currently_maximized
}

/// Notify the frontend so the maximize/restore button icon stays in sync.
pub fn emit_maximized_changed(window: &Window, maximized: bool) {
    if let Err(error) = window.emit(WINDOW_MAXIMIZED_CHANGED_EVENT, maximized) {
        backend::log(&format!(
            "[window] could not emit {WINDOW_MAXIMIZED_CHANGED_EVENT}: {error}"
        ));
    }
}

#[tauri::command]
pub fn window_minimize(window: Window) -> Result<(), String> {
    window
        .minimize()
        .map_err(|error| format!("Could not minimize the window: {error}"))
}

#[tauri::command]
pub fn window_toggle_maximize(window: Window) -> Result<bool, String> {
    let maximized = window
        .is_maximized()
        .map_err(|error| format!("Could not read the window state: {error}"))?;
    let next = next_maximized_state(maximized);
    if next {
        window
            .maximize()
            .map_err(|error| format!("Could not maximize the window: {error}"))?;
    } else {
        window
            .unmaximize()
            .map_err(|error| format!("Could not restore the window: {error}"))?;
    }
    emit_maximized_changed(&window, next);
    Ok(next)
}

#[tauri::command]
pub fn window_is_maximized(window: Window) -> Result<bool, String> {
    window
        .is_maximized()
        .map_err(|error| format!("Could not read the window state: {error}"))
}

/// One-shot close: stop the bundled backend child, close the window, then ask
/// the Tauri event loop to exit with code 0 so no hidden window or background
/// thread can keep an orphan `lovely-tech-pos.exe` alive.
#[tauri::command]
pub fn window_close(window: Window) -> Result<(), String> {
    let app = window.app_handle().clone();
    backend::stop_backend(&app);
    if let Err(error) = window.close() {
        backend::log(&format!("[window] close request failed: {error}"));
    }
    app.exit(0);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn toggle_helper_flips_maximized_state() {
        assert!(next_maximized_state(false));
        assert!(!next_maximized_state(true));
    }

    #[test]
    fn maximized_event_name_is_stable() {
        assert_eq!(
            WINDOW_MAXIMIZED_CHANGED_EVENT,
            "window-maximized-changed"
        );
    }
}
