#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod mdns_discovery;

fn main() {
    tauri::Builder::default()
        // Chunk 30a — per-user CLIENT autostart. On Windows this writes the
        // current user's HKCU\...\Run entry; the SERVER backend uses schtasks.
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .invoke_handler(tauri::generate_handler![mdns_discovery::discover_lovely_pos_servers])
        .run(tauri::generate_context!())
        .expect("error while running Lovely Tech POS");
}