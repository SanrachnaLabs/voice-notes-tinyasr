use rusqlite::{Connection, DatabaseName, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{io, path::Path, sync::Mutex};
use tauri::{AppHandle, Manager, State, ipc::Response};
use tempfile::NamedTempFile;

use crate::{AppState, failure};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Library {
    revision: i64,
    state: Value,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum AudioEdit {
    Save { id: String },
    Remove { id: String },
}

fn connect(path: &Path) -> Result<Connection, String> {
    let database = Connection::open(path).map_err(failure)?;
    database
        .busy_timeout(std::time::Duration::from_secs(3))
        .map_err(failure)?;
    Ok(database)
}

pub fn initialize(path: &Path) -> Result<(), String> {
    let database = connect(path)?;
    database
        .execute_batch(
            "CREATE TABLE IF NOT EXISTS library (
            id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL, state TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS recording_audio (
            id INTEGER PRIMARY KEY, recording_id TEXT NOT NULL UNIQUE, samples BLOB NOT NULL
        );",
        )
        .map_err(failure)?;
    let empty = json!({"recordings": [], "tags": [], "folders": [], "undoMerge": null});
    database
        .execute(
            "INSERT OR IGNORE INTO library VALUES (1, 0, ?1)",
            [empty.to_string()],
        )
        .map_err(failure)?;
    Ok(())
}

#[tauri::command]
pub fn read_library(state: State<'_, AppState>) -> Result<Library, String> {
    load_library(&state.database)
}

fn load_library(path: &Path) -> Result<Library, String> {
    let (revision, raw): (i64, String) = connect(path)?
        .query_row(
            "SELECT revision, state FROM library WHERE id = 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(failure)?;
    Ok(Library {
        revision,
        state: serde_json::from_str(&raw).map_err(failure)?,
    })
}

#[tauri::command]
pub async fn write_library(
    app: State<'_, AppState>,
    revision: i64,
    state: Value,
    audio: Option<AudioEdit>,
) -> Result<(), String> {
    let path = app.database.clone();
    let draft = app.recorder.draft.clone();
    tauri::async_runtime::spawn_blocking(move || {
        store_library(&path, revision, state, audio, &draft)
    })
    .await
    .map_err(failure)?
}

fn store_library(
    path: &Path,
    revision: i64,
    state: Value,
    audio: Option<AudioEdit>,
    draft: &Mutex<Option<NamedTempFile>>,
) -> Result<(), String> {
    let mut database = connect(path)?;
    let transaction = database.transaction().map_err(failure)?;
    let updated = transaction
        .execute(
            "UPDATE library SET revision = revision + 1, state = ?1 WHERE id = 1 AND revision = ?2",
            params![state.to_string(), revision],
        )
        .map_err(failure)?;
    if updated == 0 {
        return Err("The library changed. Try the action again.".into());
    }
    let mut locked_draft = None;
    match audio {
        Some(AudioEdit::Save { id }) => {
            let guard = draft.lock().map_err(failure)?;
            let mut wav = guard
                .as_ref()
                .ok_or("This draft has no audio.")?
                .reopen()
                .map_err(failure)?;
            let length = i32::try_from(wav.metadata().map_err(failure)?.len()).map_err(failure)?;
            transaction
                .execute(
                    "INSERT INTO recording_audio (recording_id, samples) VALUES (?1, zeroblob(?2))",
                    params![id, length],
                )
                .map_err(failure)?;
            let mut blob = transaction
                .blob_open(
                    DatabaseName::Main,
                    "recording_audio",
                    "samples",
                    transaction.last_insert_rowid(),
                    false,
                )
                .map_err(failure)?;
            io::copy(&mut wav, &mut blob).map_err(failure)?;
            blob.close().map_err(failure)?;
            locked_draft = Some(guard);
        }
        Some(AudioEdit::Remove { id }) => {
            transaction
                .execute("DELETE FROM recording_audio WHERE recording_id = ?1", [id])
                .map_err(failure)?;
        }
        None => {}
    }
    transaction.commit().map_err(failure)?;
    if let Some(mut draft) = locked_draft {
        *draft = None;
    }
    Ok(())
}

#[tauri::command]
pub async fn read_recording_audio(
    state: State<'_, AppState>,
    id: String,
) -> Result<Response, String> {
    let path = state.database.clone();
    tauri::async_runtime::spawn_blocking(move || load_audio(&path, &id).map(Response::new))
        .await
        .map_err(failure)?
}

fn load_audio(path: &Path, id: &str) -> Result<Vec<u8>, String> {
    let audio: Option<Vec<u8>> = connect(path)?
        .query_row(
            "SELECT samples FROM recording_audio WHERE recording_id = ?1",
            [id],
            |row| row.get(0),
        )
        .optional()
        .map_err(failure)?;
    Ok(audio.unwrap_or_default())
}

/// Writes the exported notes to the Downloads folder and returns the file name.
#[tauri::command]
pub fn export_notes(app: AppHandle, name: String, contents: String) -> Result<String, String> {
    let folder = app.path().download_dir().map_err(failure)?;
    write_export(&folder, &name, &contents)?;
    Ok(name)
}

/// Never overwrites, and accepts only a plain `.json` file name.
fn write_export(folder: &Path, name: &str, contents: &str) -> Result<(), String> {
    let plain = name
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.');
    if !plain || name.starts_with('.') || !name.ends_with(".json") {
        return Err("Invalid export file name.".into());
    }
    let mut file = std::fs::File::create_new(folder.join(name)).map_err(failure)?;
    io::Write::write_all(&mut file, contents.as_bytes()).map_err(failure)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn export_stays_in_its_folder_and_never_overwrites() {
        let temp = tempfile::tempdir().unwrap();
        write_export(temp.path(), "notes-1.json", "first").unwrap();
        assert!(write_export(temp.path(), "notes-1.json", "second").is_err());
        assert!(write_export(temp.path(), "../notes.json", "x").is_err());
        let saved = std::fs::read_to_string(temp.path().join("notes-1.json")).unwrap();
        assert_eq!(saved, "first");
    }

    #[test]
    fn audio_and_metadata_save_and_delete_atomically() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("library.sqlite3");
        initialize(&path).unwrap();
        let mut file = NamedTempFile::new_in(temp.path()).unwrap();
        file.write_all(b"sample WAV bytes").unwrap();
        let draft = Mutex::new(Some(file));
        let id = "a recording".to_owned();
        let mut state = json!({"recordings": [{"id": id, "title": "Title", "transcript": "Hello", "duration": 2}], "folders": [], "tags": []});
        store_library(
            &path,
            0,
            state.clone(),
            Some(AudioEdit::Save { id: id.clone() }),
            &draft,
        )
        .unwrap();
        assert!(draft.lock().unwrap().is_none());
        assert_eq!(load_audio(&path, &id).unwrap(), b"sample WAV bytes");
        assert!(
            store_library(
                &path,
                0,
                json!({}),
                Some(AudioEdit::Remove { id: id.clone() }),
                &draft
            )
            .is_err()
        );
        assert_eq!(load_audio(&path, &id).unwrap(), b"sample WAV bytes");
        state["recordings"][0]["duration"] = Value::Null;
        store_library(
            &path,
            1,
            state.clone(),
            Some(AudioEdit::Remove { id: id.clone() }),
            &draft,
        )
        .unwrap();
        assert!(load_audio(&path, &id).unwrap().is_empty());
        assert_eq!(load_library(&path).unwrap().state, state);
    }
}
