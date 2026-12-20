//! Chunk 10b — custom title bar window controls and one-shot close.
//!
//! The OS title bar is hidden (`decorations: false` in `tauri.conf.json`), so
//! the frontend `TitleBar` drives minimize / maximize / close through these
//! commands. Chunk 14: close delegates to `backend::handle_app_close` so a
//! SERVER keeps its backend running for LAN clients while CLIENT exits cleanly.

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{Emitter, Manager, Window};

use crate::backend;

/// Emitted to the webview whenever the window's maximized state changes.
pub const WINDOW_MAXIMIZED_CHANGED_EVENT: &str = "window-maximized-changed";

/// Emitted to the webview when the OS requests window close (e.g. Alt+F4),
/// so the frontend can show its confirmation dialog before closing.
pub const WINDOW_CLOSE_REQUESTED_EVENT: &str = "window-close-requested";

/// One-shot close latch: ensures close/exit executes only once after the user
/// confirms in the UI dialog.
static CLOSE_CONFIRMED: AtomicBool = AtomicBool::new(false);

/// Pure toggle helper, kept separate so it can be unit tested without a
/// running Tauri event loop.
fn next_maximized_state(currently_maximized: bool) -> bool {
    !currently_maximized
}

/// Pure close-confirmation helper, kept separate for unit testing.
fn should_prompt_close(already_confirmed: bool) -> bool {
    !already_confirmed
}

/// Whether the user has confirmed closing the window via `window_close`.
pub fn is_close_confirmed() -> bool {
    CLOSE_CONFIRMED.load(Ordering::SeqCst)
}

/// Notify the frontend so it can show the in-app close confirmation dialog.
pub fn emit_close_requested(window: &Window) {
    if should_prompt_close(is_close_confirmed()) {
        if let Err(error) = window.emit(WINDOW_CLOSE_REQUESTED_EVENT, ()) {
            backend::log(&format!(
                "[window] could not emit {WINDOW_CLOSE_REQUESTED_EVENT}: {error}"
            ));
        }
    }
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

/// One-shot close: delegate backend handling to `backend::handle_app_close`
/// (Chunk 14: SERVER keeps the backend running; CLIENT exits cleanly), close
/// the window, then ask the Tauri event loop to exit with code 0 so no hidden
/// window or background thread can keep an orphan `lovely-tech-pos.exe` alive.
#[tauri::command]
pub fn window_close(window: Window) -> Result<(), String> {
    if CLOSE_CONFIRMED.swap(true, Ordering::SeqCst) {
        return Ok(());
    }
    let app = window.app_handle().clone();
    backend::handle_app_close(&app);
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

    #[test]
    fn close_prompt_helper_allows_prompt_until_confirmed() {
        assert!(should_prompt_close(false));
        assert!(!should_prompt_close(true));
    }

    #[test]
    fn close_requested_event_name_is_stable() {
        assert_eq!(WINDOW_CLOSE_REQUESTED_EVENT, "window-close-requested");
    }
}
