//! Finds Path of Building (PoE2) build files on disk, so the Gear tab can pick
//! up your character as soon as PoB imports and saves it.
//!
//! PoB keeps builds in `Documents/Path of Building (PoE2)/Builds` unless its
//! Settings.xml points elsewhere (`buildPath`).

use tauri::{AppHandle, Manager};

#[derive(serde::Serialize)]
pub struct PobBuildFile {
    path: String,
    /// Epoch ms.
    modified: u64,
    size: u64,
}

/// The PoB (PoE2) builds folder, if PoB is installed for this user.
#[tauri::command]
pub fn pob_builds_folder(app: AppHandle) -> Option<String> {
    let user = app.path().document_dir().ok()?.join("Path of Building (PoE2)");
    if let Ok(settings) = std::fs::read_to_string(user.join("Settings.xml")) {
        if let Some(start) = settings.find("buildPath=\"") {
            let rest = &settings[start + 11..];
            if let Some(end) = rest.find('"') {
                let p = std::path::PathBuf::from(&rest[..end]);
                if p.is_dir() {
                    return Some(p.to_string_lossy().into_owned());
                }
            }
        }
    }
    let builds = user.join("Builds");
    builds.is_dir().then(|| builds.to_string_lossy().into_owned())
}

/// Every `.xml` build under `dir` (and up to two folder levels below), newest first.
#[tauri::command]
pub async fn list_pob_builds(dir: String) -> Result<Vec<PobBuildFile>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut out = Vec::new();
        walk(std::path::Path::new(&dir), 0, &mut out)?;
        out.sort_by(|a, b| b.modified.cmp(&a.modified));
        Ok(out)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn walk(dir: &std::path::Path, depth: u32, out: &mut Vec<PobBuildFile>) -> Result<(), String> {
    use std::time::UNIX_EPOCH;
    let entries = std::fs::read_dir(dir).map_err(|e| e.to_string())?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if depth < 2 {
                let _ = walk(&path, depth + 1, out);
            }
            continue;
        }
        let is_xml = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("xml"))
            .unwrap_or(false);
        if !is_xml {
            continue;
        }
        let meta = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        let modified = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        out.push(PobBuildFile { path: path.to_string_lossy().into_owned(), modified, size: meta.len() });
    }
    Ok(())
}
