use flate2::read::GzDecoder;
use serde::Serialize;
use std::{
    fs,
    io::{self, Read},
    path::{Path, PathBuf},
    sync::OnceLock,
    time::Duration,
};
use tauri::{State, ipc::Channel};
use tempfile::NamedTempFile;
use tinyasr::{Files, Models};

use crate::{AppState, failure};

const ENGLISH: &str = "en-ru-uk";
const ENGLISH_BYTES: &[u8] = include_bytes!("../../models/en-ru-uk.tzf.gz");
const VAD_BYTES: &[u8] = include_bytes!("../../models/silero_vad.onnx.gz");

#[derive(Clone, serde::Deserialize, Serialize)]
pub struct Pack {
    pub id: String,
    pub name: String,
    pub languages: Vec<String>,
    pub size: u64,
    #[serde(skip_serializing)]
    url: String,
}

#[derive(Serialize)]
pub struct PackStatus {
    #[serde(flatten)]
    pack: Pack,
    installed: bool,
    bundled: bool,
}

fn catalog() -> &'static [Pack] {
    static CATALOG: OnceLock<Vec<Pack>> = OnceLock::new();
    CATALOG.get_or_init(|| {
        serde_json::from_str(include_str!("../packs.json")).expect("valid pack catalog")
    })
}

fn pack_by_id(id: &str) -> Result<&'static Pack, String> {
    catalog()
        .iter()
        .find(|pack| pack.id == id)
        .ok_or_else(|| "Unknown language pack.".into())
}

fn decoded_path(root: &Path, pack: &Pack) -> PathBuf {
    root.join(format!("{}.tzf", pack.id))
}

pub fn load(root: &Path, id: &str, lang: &str) -> Result<Models, String> {
    let pack = pack_by_id(id)?;
    if !pack.languages.iter().any(|code| code == lang) {
        return Err("This language is not in the selected pack.".into());
    }
    let vad = root.join("silero-vad.onnx");
    if !vad.exists() {
        let mut temporary = NamedTempFile::new_in(root).map_err(failure)?;
        io::copy(&mut GzDecoder::new(VAD_BYTES), &mut temporary).map_err(failure)?;
        temporary.persist(&vad).map_err(failure)?;
    }
    if id == ENGLISH {
        let mut weights = Vec::new();
        GzDecoder::new(ENGLISH_BYTES)
            .read_to_end(&mut weights)
            .map_err(failure)?;
        let vad = fs::read(vad).map_err(failure)?;
        return Models::load(Files {
            asr: &weights,
            vad: &vad,
        })
        .map_err(failure);
    }
    Models::load_file(decoded_path(root, pack), vad).map_err(failure)
}

#[tauri::command]
pub fn list_packs(state: State<'_, AppState>) -> Vec<PackStatus> {
    catalog()
        .iter()
        .map(|pack| {
            let bundled = pack.id == ENGLISH;
            PackStatus {
                pack: pack.clone(),
                installed: bundled || decoded_path(&state.packs, pack).is_file(),
                bundled,
            }
        })
        .collect()
}

#[tauri::command]
pub async fn download_pack(
    state: State<'_, AppState>,
    id: String,
    progress: Channel<u64>,
) -> Result<(), String> {
    let pack = pack_by_id(&id)?;
    let root = state.packs.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if pack.id == ENGLISH || decoded_path(&root, pack).is_file() {
            return Ok(());
        }
        let config = ureq::Agent::config_builder()
            .timeout_global(Some(Duration::from_secs(180)))
            .build();
        let mut response = ureq::Agent::new_with_config(config)
            .get(&pack.url)
            .call()
            .map_err(failure)?;
        let mut source = response.body_mut().as_reader();
        let mut compressed = NamedTempFile::new_in(&root).map_err(failure)?;
        let mut received = 0;
        let mut buffer = [0; 32 * 1024];
        loop {
            let n = source.read(&mut buffer).map_err(failure)?;
            if n == 0 {
                break;
            }
            received += n as u64;
            if received > pack.size {
                return Err("The pack exceeded its expected size.".into());
            }
            io::Write::write_all(&mut compressed, &buffer[..n]).map_err(failure)?;
            progress.send(received).map_err(failure)?;
        }
        if received != pack.size {
            return Err("The pack download was incomplete.".into());
        }
        let mut decoder = GzDecoder::new(compressed.reopen().map_err(failure)?);
        let mut decoded = NamedTempFile::new_in(&root).map_err(failure)?;
        io::copy(&mut decoder, &mut decoded).map_err(failure)?;
        decoded
            .persist(decoded_path(&root, pack))
            .map_err(failure)?;
        Ok(())
    })
    .await
    .map_err(failure)?
}

#[tauri::command]
pub fn remove_pack(state: State<'_, AppState>, id: String) -> Result<(), String> {
    let pack = pack_by_id(&id)?;
    if pack.id == ENGLISH {
        return Err("The English pack is built in.".into());
    }
    match fs::remove_file(decoded_path(&state.packs, pack)) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(failure(error)),
    }
}
