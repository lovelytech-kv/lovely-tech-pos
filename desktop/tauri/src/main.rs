#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod backend;
mod mdns_discovery;

fn main() {
    let app = tauri::Builder::default()
        // Chunk 30a — per-user CLIENT autostart. On Windows this writes the
        // current user's HKCU\...\Run entry; the SERVER backend uses schtasks.
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .manage(backend::BackendProcess::default())
        .setup(|app| {
            // Chunk 30b — launch the bundled PyInstaller backend before the
            // window loads. Failure is non-fatal: the server may already be
            // running from Task Scheduler, and the UI has an offline banner.
            if let Err(error) = backend::start_backend_impl(app.handle()) {
                backend::log(&format!("[backend] startup failed: {error}"));
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            mdns_discovery::discover_lovely_pos_servers,
            backend::start_backend
        ])
        .build(tauri::generate_context!())
        .expect("error while building Lovely Tech POS");

    app.run(|app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            backend::stop_backend(app_handle);
        }
    });
}
