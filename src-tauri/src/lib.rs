mod db;

use db::{Collection, Db, DbError, Form, FormPatch};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use tauri::{Manager, State};

type DbState<'a> = State<'a, Mutex<Db>>;
type CmdResult<T> = Result<T, DbError>;

fn with_db<T>(state: &DbState, f: impl FnOnce(&mut Db) -> CmdResult<T>) -> CmdResult<T> {
    let mut db = state.lock().expect("database mutex poisoned");
    f(&mut db)
}

#[tauri::command]
fn list_collections(state: DbState) -> CmdResult<Vec<Collection>> {
    with_db(&state, |db| db.list_collections())
}

#[tauri::command]
fn create_collection(state: DbState, name: String) -> CmdResult<i64> {
    with_db(&state, |db| db.create_collection(&name))
}

#[tauri::command]
fn rename_collection(state: DbState, id: i64, name: String) -> CmdResult<()> {
    with_db(&state, |db| db.rename_collection(id, &name))
}

#[tauri::command]
fn delete_collection(state: DbState, id: i64) -> CmdResult<()> {
    with_db(&state, |db| db.delete_collection(id))
}

#[tauri::command]
fn reorder_collection(state: DbState, collection_id: i64, form_ids: Vec<i64>) -> CmdResult<()> {
    with_db(&state, |db| db.reorder_collection(collection_id, &form_ids))
}

#[tauri::command]
fn list_forms(state: DbState, collection_id: Option<i64>) -> CmdResult<Vec<Form>> {
    with_db(&state, |db| db.list_forms(collection_id))
}

#[tauri::command]
fn get_form(state: DbState, id: i64) -> CmdResult<Form> {
    with_db(&state, |db| db.get_form(id))
}

#[tauri::command]
fn create_form(state: DbState, data: FormPatch, collection_ids: Vec<i64>) -> CmdResult<i64> {
    with_db(&state, |db| db.create_form(&data, &collection_ids))
}

#[tauri::command]
fn update_form(state: DbState, id: i64, data: FormPatch) -> CmdResult<()> {
    with_db(&state, |db| db.update_form(id, &data))
}

#[tauri::command]
fn duplicate_form(state: DbState, id: i64, name: String) -> CmdResult<i64> {
    with_db(&state, |db| db.duplicate_form(id, &name))
}

#[tauri::command]
fn delete_form(state: DbState, id: i64) -> CmdResult<()> {
    with_db(&state, |db| db.delete_form(id))
}

#[tauri::command]
fn set_form_collections(state: DbState, id: i64, collection_ids: Vec<i64>) -> CmdResult<()> {
    with_db(&state, |db| db.set_form_collections(id, &collection_ids))
}

#[tauri::command]
fn get_setting(state: DbState, key: String) -> CmdResult<Option<String>> {
    with_db(&state, |db| db.get_setting(&key))
}

#[tauri::command]
fn set_setting(state: DbState, key: String, value: String) -> CmdResult<()> {
    with_db(&state, |db| db.set_setting(&key, &value))
}

#[tauri::command]
fn assign_forms(state: DbState, form_ids: Vec<i64>, target: i64, mode: String, from: Option<i64>) -> CmdResult<Vec<i64>> {
    with_db(&state, |db| db.assign_forms(&form_ids, target, &mode, from))
}

#[tauri::command]
fn delete_forms(state: DbState, ids: Vec<i64>) -> CmdResult<()> {
    with_db(&state, |db| db.delete_forms(&ids))
}

// ---- backup ---------------------------------------------------------------------

fn backup_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("backups"))
}

/// Saves a copy of the database where the user chose.
#[tauri::command]
fn backup_to(state: DbState, path: String) -> CmdResult<()> {
    with_db(&state, |db| db.backup_to(Path::new(&path)))
}

/// Replaces all data with a backup. The current data is saved to the backup folder first.
#[tauri::command]
fn restore_from(app: tauri::AppHandle, state: DbState, path: String) -> Result<String, String> {
    let dir = backup_dir(&app)?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    with_db(&state, |db| {
        let before = dir.join(format!("before-restore-{}.sqlite3", db.timestamp()?));
        db.backup_to(&before)?;
        db.restore_from(Path::new(&path))?;
        Ok(before.to_string_lossy().into_owned())
    })
    .map_err(|e| e.to_string())
}

/// Folder with the automatic backups (to show it in Finder / Explorer).
#[tauri::command]
fn backup_folder(app: tauri::AppHandle) -> Result<String, String> {
    let dir = backup_dir(&app)?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.to_string_lossy().into_owned())
}

// ---- slicers --------------------------------------------------------------------

#[derive(serde::Serialize)]
struct Slicer {
    id: &'static str,
    name: &'static str,
}

/// (id, display name, macOS app bundle names, Windows exe paths below Program Files)
const SLICERS: &[(&str, &str, &[&str], &[&str])] = &[
    (
        "prusa",
        "PrusaSlicer",
        &["PrusaSlicer.app", "Original Prusa Drivers/PrusaSlicer.app"],
        &["Prusa3D\\PrusaSlicer\\prusa-slicer.exe"],
    ),
    ("bambu", "Bambu Studio", &["BambuStudio.app", "Bambu Studio.app"], &["Bambu Studio\\bambu-studio.exe"]),
    ("orca", "OrcaSlicer", &["OrcaSlicer.app"], &["OrcaSlicer\\orca-slicer.exe"]),
];

fn slicer_path(id: &str) -> Option<PathBuf> {
    let (_, _, mac, win) = SLICERS.iter().find(|s| s.0 == id)?;
    let mut candidates: Vec<PathBuf> = Vec::new();
    if cfg!(target_os = "macos") {
        let mut roots = vec![PathBuf::from("/Applications")];
        if let Some(home) = std::env::var_os("HOME") {
            roots.push(PathBuf::from(home).join("Applications"));
        }
        for r in &roots {
            candidates.extend(mac.iter().map(|m| r.join(m)));
        }
    } else if cfg!(windows) {
        for var in ["ProgramFiles", "ProgramW6432", "LOCALAPPDATA"] {
            if let Some(root) = std::env::var_os(var) {
                let root = PathBuf::from(root);
                candidates.extend(win.iter().map(|w| root.join(w)));
                if var == "LOCALAPPDATA" {
                    candidates.extend(win.iter().map(|w| root.join("Programs").join(w)));
                }
            }
        }
    }
    candidates.into_iter().find(|p| p.exists())
}

/// The slicers that are installed on this computer.
#[tauri::command]
fn installed_slicers() -> Vec<Slicer> {
    SLICERS
        .iter()
        .filter(|s| slicer_path(s.0).is_some())
        .map(|s| Slicer { id: s.0, name: s.1 })
        .collect()
}

/// Writes the STL to a temporary folder and opens it in the slicer.
#[tauri::command]
fn open_in_slicer(app: tauri::AppHandle, slicer: String, file_name: String, data: Vec<u8>) -> Result<(), String> {
    let exe = slicer_path(&slicer).ok_or_else(|| format!("{slicer} is not installed"))?;
    let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("slicer");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    // only the file name, never a path from the frontend
    let name: String = file_name
        .chars()
        .map(|c| if "/\\:*?\"<>|".contains(c) { '_' } else { c })
        .collect();
    let file = dir.join(if name.is_empty() { "rib.stl".to_string() } else { name });
    std::fs::write(&file, data).map_err(|e| format!("{}: {e}", file.display()))?;
    let mut cmd = if cfg!(target_os = "macos") {
        let mut c = Command::new("open");
        c.arg("-a").arg(&exe).arg(&file);
        c
    } else {
        let mut c = Command::new(&exe);
        c.arg(&file);
        c
    };
    cmd.spawn().map_err(|e| format!("{}: {e}", exe.display()))?;
    Ok(())
}

/// Writes an exported file (STL, SVG) to a path the user picked in the save dialog.
#[tauri::command]
fn save_export(path: String, data: Vec<u8>) -> Result<(), String> {
    std::fs::write(&path, data).map_err(|e| format!("{path}: {e}"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let db = Db::open(&dir.join("potteryribs.sqlite3"))?;
            // one automatic backup per day, the last 14 days are kept
            if let Err(e) = db.auto_backup(&dir.join("backups"), 14) {
                eprintln!("automatic backup failed: {e}");
            }
            app.manage(Mutex::new(db));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_collections,
            create_collection,
            rename_collection,
            delete_collection,
            reorder_collection,
            list_forms,
            get_form,
            create_form,
            update_form,
            duplicate_form,
            delete_form,
            set_form_collections,
            assign_forms,
            delete_forms,
            backup_to,
            restore_from,
            backup_folder,
            installed_slicers,
            open_in_slicer,
            get_setting,
            set_setting,
            save_export,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
