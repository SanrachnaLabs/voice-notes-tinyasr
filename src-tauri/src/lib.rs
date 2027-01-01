mod library;
mod packs;
mod recorder;

use std::{fs, path::PathBuf};
use tauri::Manager;

struct AppState {
    database: PathBuf,
    drafts: PathBuf,
    packs: PathBuf,
    recorder: recorder::Recorder,
}

fn failure(error: impl std::fmt::Display) -> String {
    error.to_string()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let data = app.path().app_local_data_dir()?;
            let drafts = data.join("drafts");
            let packs = data.join("packs");
            fs::create_dir_all(&drafts)?;
            fs::create_dir_all(&packs)?;
            let database = data.join("library.sqlite3");
            library::initialize(&database).map_err(std::io::Error::other)?;
            app.manage(AppState {
                database,
                drafts,
                packs,
                recorder: recorder::Recorder::default(),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            recorder::start_recording,
            recorder::stop_recording,
            recorder::discard_draft,
            library::read_library,
            library::write_library,
            library::read_recording_audio,
            library::export_notes,
            packs::list_packs,
            packs::download_pack,
            packs::remove_pack,
        ])
        .run(tauri::generate_context!())
        .expect("could not start TinyASR");
}
