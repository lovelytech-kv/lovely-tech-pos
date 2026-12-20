#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::Manager;

mod backend;
mod discovery;
mod mdns_discovery;
mod window_controls;

fn main() {
    let app = tauri::Builder::default()
        // Chunk 30a — per-user CLIENT autostart. On Windows this writes the
        // current user's HKCU\...\Run entry; the SERVER backend uses schtasks.
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        // Chunk 36 — native save dialog + file write for Excel/PDF exports.
        // Printing continues to use window.print(), which Tauri supports on
        // Windows; core:webview:allow-print is granted for command parity.
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .manage(backend::BackendProcess::default())
        .setup(|app| {
            // Chunk 30b — launch the bundled PyInstaller backend before the
            // window loads. Chunk 33 — on a CLIENT this is a no-op; the app
            // discovers the SERVER on the LAN. Failure is non-fatal: the server
            // may already be running from Task Scheduler, and the UI has an
            // offline banner.
            if let Err(error) = backend::start_backend_impl(app.handle()) {
                backend::log(&format!("[backend] startup failed: {error}"));
            }
            Ok(())
        })
        // Chunk 33/34 — tell the frontend whether this PC is the SERVER or a
        // CLIENT. A server-mode marker always resolves to SERVER here, even on
        // the very first launch. discovery.ts reads `window.__LTPOS_ROLE__`,
        // probes loopback immediately for SERVER, and skips the loopback probe
        // on CLIENT machines. Injecting on every page-load event covers both
        // the initial navigation and reloads; the `get_machine_role` command is
        // a fallback if the flag is not set yet.
        .on_page_load(|webview, _payload| {
            let role = backend::machine_role_name();
            let script = format!(
                "window.__LTPOS_ROLE__ = {role:?}; window.dispatchEvent(new Event('ltpos-role-ready'));"
            );
            if let Err(error) = webview.eval(script) {
                backend::log(&format!(
                    "[role] could not inject window.__LTPOS_ROLE__: {error}"
                ));
            }
        })
        // Chunk 10b/14 — custom title bar state + close handling. On SERVER,
        // closing the frontend keeps the bundled backend running for LAN
        // clients; on CLIENT, handle_app_close cleans up cleanly.
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::CloseRequested { api, .. } => {
                if !window_controls::is_close_confirmed() {
                    api.prevent_close();
                    window_controls::emit_close_requested(window);
                    return;
                }
                backend::handle_app_close(window.app_handle());
            }
            tauri::WindowEvent::Resized(_) => {
                if let Ok(maximized) = window.is_maximized() {
                    window_controls::emit_maximized_changed(window, maximized);
                }
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            mdns_discovery::discover_lovely_pos_servers,
            discovery::discover_lan_servers,
            backend::start_backend,
            backend::get_machine_role,
            backend::shutdown_server_backend,
            backend::restart_server_backend,
            backend::backend_status,
            window_controls::window_minimize,
            window_controls::window_toggle_maximize,
            window_controls::window_close,
            window_controls::window_is_maximized
        ])
        .build(tauri::generate_context!())
        .expect("error while building Lovely Tech POS");

    app.run(|app_handle, event| match event {
        tauri::RunEvent::Exit | tauri::RunEvent::ExitRequested { .. } => {
            backend::handle_app_close(app_handle);
        }
        _ => {}
    });
}
