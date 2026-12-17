mod db;

use db::{Collection, Db, DbError, Form, FormPatch};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use tauri::{Manager, State};

// ---- open databases -------------------------------------------------------------
//
// The app's own database (in the app data folder) is always open; more database files can be
// opened next to it. Their paths are remembered in `databases.json` in the app config folder and
// opened again at the next start. The frontend addresses them by an id that is valid while the
// app runs; the app's own database has id 0.

struct OpenDb {
    id: u32,
    path: PathBuf,
    db: Db,
}

struct Dbs {
    list: Vec<OpenDb>,
    next_id: u32,
    /// where the list of opened files is kept
    config_file: PathBuf,
    backups_root: PathBuf,
}

impl Dbs {
    fn get(&mut self, id: u32) -> CmdResult<&mut Db> {
        self.list
            .iter_mut()
            .find(|d| d.id == id)
            .map(|d| &mut d.db)
            .ok_or_else(|| DbError::NotFound(format!("database {id}")))
    }

    fn save_list(&self) {
        let paths: Vec<String> = self.list.iter().skip(1).map(|d| d.path.to_string_lossy().into_owned()).collect();
        if let Ok(json) = serde_json::to_string_pretty(&paths)
            && let Err(e) = std::fs::write(&self.config_file, json)
        {
            eprintln!("could not save the list of databases: {e}");
        }
    }

    /// Opens (or creates) a database file. A file that is open already keeps its id.
    fn open(&mut self, path: &Path) -> CmdResult<u32> {
        let canon = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
        if let Some(d) = self.list.iter().find(|d| std::fs::canonicalize(&d.path).unwrap_or_else(|_| d.path.clone()) == canon) {
            return Ok(d.id);
        }
        let db = Db::open(path)?;
        let id = self.next_id;
        self.next_id += 1;
        if let Err(e) = db.auto_backup(&self.backup_dir_for(path, id), 14) {
            eprintln!("automatic backup of {} failed: {e}", path.display());
        }
        self.list.push(OpenDb { id, path: path.to_path_buf(), db });
        Ok(id)
    }

    /// Backups of the app's own database go to backups/, those of other files to backups/<file name>/.
    fn backup_dir_for(&self, path: &Path, id: u32) -> PathBuf {
        if id == 0 {
            return self.backups_root.clone();
        }
        let stem: String = path
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| "database".into())
            .chars()
            .map(|c| if c.is_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
            .collect();
        self.backups_root.join(stem)
    }
}

type DbState<'a> = State<'a, Mutex<Dbs>>;
type CmdResult<T> = Result<T, DbError>;

fn with_db<T>(state: &DbState, id: u32, f: impl FnOnce(&mut Db) -> CmdResult<T>) -> CmdResult<T> {
    let mut dbs = state.lock().expect("database mutex poisoned");
    f(dbs.get(id)?)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DatabaseInfo {
    id: u32,
    path: String,
    /// file name without extension
    name: String,
    /// the app's own database: cannot be closed
    main: bool,
}

#[tauri::command]
fn list_databases(state: DbState) -> Vec<DatabaseInfo> {
    let dbs = state.lock().expect("database mutex poisoned");
    dbs.list
        .iter()
        .map(|d| DatabaseInfo {
            id: d.id,
            path: d.path.to_string_lossy().into_owned(),
            name: if d.id == 0 {
                "PotteryRibs".into()
            } else {
                d.path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default()
            },
            main: d.id == 0,
        })
        .collect()
}

/// Opens an existing database file, or creates a new one at `path`.
#[tauri::command]
fn open_database(state: DbState, path: String, create: bool) -> CmdResult<u32> {
    let p = Path::new(&path);
    if create {
        if p.exists() {
            std::fs::remove_file(p).map_err(|e| DbError::Invalid(format!("{path}: {e}")))?;
        }
    } else if !p.exists() {
        return Err(DbError::NotFound(path));
    } else {
        Db::check_file(p)?;
    }
    let mut dbs = state.lock().expect("database mutex poisoned");
    let id = dbs.open(p)?;
    dbs.save_list();
    Ok(id)
}

#[tauri::command]
fn close_database(state: DbState, id: u32) -> CmdResult<()> {
    if id == 0 {
        return Err(DbError::Invalid("the app's own database cannot be closed".into()));
    }
    let mut dbs = state.lock().expect("database mutex poisoned");
    dbs.list.retain(|d| d.id != id);
    dbs.save_list();
    Ok(())
}

#[tauri::command]
fn list_collections(state: DbState, db: u32) -> CmdResult<Vec<Collection>> {
    with_db(&state, db, |d| d.list_collections())
}

#[tauri::command]
fn create_collection(state: DbState, db: u32, name: String) -> CmdResult<i64> {
    with_db(&state, db, |d| d.create_collection(&name))
}

#[tauri::command]
fn rename_collection(state: DbState, db: u32, id: i64, name: String) -> CmdResult<()> {
    with_db(&state, db, |d| d.rename_collection(id, &name))
}

#[tauri::command]
fn delete_collection(state: DbState, db: u32, id: i64) -> CmdResult<()> {
    with_db(&state, db, |d| d.delete_collection(id))
}

#[tauri::command]
fn reorder_collection(state: DbState, db: u32, collection_id: i64, form_ids: Vec<i64>) -> CmdResult<()> {
    with_db(&state, db, |d| d.reorder_collection(collection_id, &form_ids))
}

#[tauri::command]
fn list_forms(state: DbState, db: u32, collection_id: Option<i64>) -> CmdResult<Vec<Form>> {
    with_db(&state, db, |d| d.list_forms(collection_id))
}

#[tauri::command]
fn get_form(state: DbState, db: u32, id: i64) -> CmdResult<Form> {
    with_db(&state, db, |d| d.get_form(id))
}

#[tauri::command]
fn create_form(state: DbState, db: u32, data: FormPatch, collection_ids: Vec<i64>) -> CmdResult<i64> {
    with_db(&state, db, |d| d.create_form(&data, &collection_ids))
}

#[tauri::command]
fn update_form(state: DbState, db: u32, id: i64, data: FormPatch) -> CmdResult<()> {
    with_db(&state, db, |d| d.update_form(id, &data))
}

#[tauri::command]
fn duplicate_form(state: DbState, db: u32, id: i64, name: String) -> CmdResult<i64> {
    with_db(&state, db, |d| d.duplicate_form(id, &name))
}

#[tauri::command]
fn delete_form(state: DbState, db: u32, id: i64) -> CmdResult<()> {
    with_db(&state, db, |d| d.delete_form(id))
}

#[tauri::command]
fn set_form_collections(state: DbState, db: u32, id: i64, collection_ids: Vec<i64>) -> CmdResult<()> {
    with_db(&state, db, |d| d.set_form_collections(id, &collection_ids))
}

/// App settings (language, ...) live in the app's own database.
#[tauri::command]
fn get_setting(state: DbState, key: String) -> CmdResult<Option<String>> {
    with_db(&state, 0, |d| d.get_setting(&key))
}

#[tauri::command]
fn set_setting(state: DbState, key: String, value: String) -> CmdResult<()> {
    with_db(&state, 0, |d| d.set_setting(&key, &value))
}

#[tauri::command]
fn assign_forms(state: DbState, db: u32, form_ids: Vec<i64>, target: i64, mode: String, from: Option<i64>) -> CmdResult<Vec<i64>> {
    with_db(&state, db, |d| d.assign_forms(&form_ids, target, &mode, from))
}

#[tauri::command]
fn delete_forms(state: DbState, db: u32, ids: Vec<i64>) -> CmdResult<()> {
    with_db(&state, db, |d| d.delete_forms(&ids))
}

// ---- between databases ----------------------------------------------------------

/// Copies a collection with its forms into another database (`move`: and deletes it in the source,
/// with the forms that are in no other collection there). Returns the new collection's id.
#[tauri::command]
fn transfer_collection(state: DbState, from: u32, collection_id: i64, to: u32, mode: String) -> CmdResult<i64> {
    if from == to {
        return Err(DbError::Invalid("same database".into()));
    }
    let mut dbs = state.lock().expect("database mutex poisoned");
    let src = dbs.get(from)?;
    let name = src
        .list_collections()?
        .into_iter()
        .find(|c| c.id == collection_id)
        .ok_or_else(|| DbError::NotFound(format!("collection {collection_id}")))?
        .name;
    let forms = src.list_forms(Some(collection_id))?;
    let dst = dbs.get(to)?;
    let new_id = dst.create_collection(&name)?;
    dst.import_forms(&forms, new_id)?;
    if mode == "move" {
        dbs.get(from)?.delete_collection(collection_id)?;
    }
    Ok(new_id)
}

/// Copies forms into a collection of another database (`move`: and takes them out of the source
/// collection; a form that is then in no collection any more is deleted there).
#[tauri::command]
fn transfer_forms(
    state: DbState,
    from: u32,
    form_ids: Vec<i64>,
    source_collection: Option<i64>,
    to: u32,
    target: i64,
    mode: String,
) -> CmdResult<Vec<i64>> {
    if from == to {
        return Err(DbError::Invalid("same database".into()));
    }
    let mut dbs = state.lock().expect("database mutex poisoned");
    let src = dbs.get(from)?;
    let forms = form_ids.iter().map(|&id| src.get_form(id)).collect::<CmdResult<Vec<_>>>()?;
    let ids = dbs.get(to)?.import_forms(&forms, target)?;
    if mode == "move"
        && let Some(cid) = source_collection
    {
        dbs.get(from)?.remove_from_collection(&form_ids, cid)?;
    }
    Ok(ids)
}

// ---- backup ---------------------------------------------------------------------

/// Saves a copy of the database where the user chose.
#[tauri::command]
fn backup_to(state: DbState, db: u32, path: String) -> CmdResult<()> {
    with_db(&state, db, |d| d.backup_to(Path::new(&path)))
}

/// Replaces all data with a backup. The current data is saved to the backup folder first.
#[tauri::command]
fn restore_from(state: DbState, db: u32, path: String) -> Result<String, String> {
    let mut dbs = state.lock().expect("database mutex poisoned");
    let dir = {
        let d = dbs.list.iter().find(|d| d.id == db).ok_or("database not open")?;
        dbs.backup_dir_for(&d.path, db)
    };
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let d = dbs.get(db).map_err(|e| e.to_string())?;
    let before = dir.join(format!("before-restore-{}.sqlite3", d.timestamp().map_err(|e| e.to_string())?));
    d.backup_to(&before).map_err(|e| e.to_string())?;
    d.restore_from(Path::new(&path)).map_err(|e| e.to_string())?;
    Ok(before.to_string_lossy().into_owned())
}

/// Folder with the automatic backups of a database (to show it in Finder / Explorer).
#[tauri::command]
fn backup_folder(state: DbState, db: u32) -> Result<String, String> {
    let dbs = state.lock().expect("database mutex poisoned");
    let d = dbs.list.iter().find(|d| d.id == db).ok_or("database not open")?;
    let dir = dbs.backup_dir_for(&d.path, db);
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
            let config = app.path().app_config_dir()?;
            std::fs::create_dir_all(&config)?;
            let mut dbs = Dbs {
                list: Vec::new(),
                next_id: 0,
                config_file: config.join("databases.json"),
                backups_root: dir.join("backups"),
            };
            // the app's own database, id 0 (one automatic backup per day, 14 days kept)
            dbs.open(&dir.join("potteryribs.sqlite3"))?;
            // the files that were open last time; missing or broken ones are left out
            let saved: Vec<String> = std::fs::read_to_string(&dbs.config_file)
                .ok()
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default();
            for p in saved {
                let path = PathBuf::from(&p);
                if !path.exists() || Db::check_file(&path).is_err() {
                    eprintln!("not reopening {p}");
                    continue;
                }
                if let Err(e) = dbs.open(&path) {
                    eprintln!("could not open {p}: {e}");
                }
            }
            dbs.save_list();
            app.manage(Mutex::new(dbs));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_databases,
            open_database,
            close_database,
            transfer_collection,
            transfer_forms,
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
