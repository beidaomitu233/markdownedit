// Prevents an additional console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;

use commands::{file_ops, search, updater, watcher};
use updater::PendingUpdate;
use watcher::WatcherState;

fn main() {
    tauri::Builder::default()
        .manage(WatcherState::default())
        .manage(PendingUpdate::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            file_ops::read_dir,
            file_ops::get_path_info,
            file_ops::read_file,
            file_ops::read_binary_file,
            file_ops::write_file,
            file_ops::create_file,
            file_ops::create_dir,
            file_ops::rename_entry,
            file_ops::delete_entry,
            search::search_in_files,
            watcher::watch_directory,
            watcher::unwatch_directory,
            updater::get_app_version,
            updater::get_updater_configuration,
            updater::fetch_update,
            updater::install_update,
            updater::restart_app,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
