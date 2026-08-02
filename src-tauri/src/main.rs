// Prevents additional console window on Windows in release
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;

use commands::{file_ops, search, watcher};
use watcher::WatcherState;

fn main() {
    tauri::Builder::default()
        .manage(WatcherState::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .invoke_handler(tauri::generate_handler![
            file_ops::read_dir,
            file_ops::read_file,
            file_ops::write_file,
            file_ops::create_file,
            file_ops::create_dir,
            file_ops::rename_entry,
            file_ops::delete_entry,
            search::search_in_files,
            watcher::watch_directory,
            watcher::unwatch_directory,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
