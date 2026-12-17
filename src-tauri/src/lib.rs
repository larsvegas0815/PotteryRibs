mod db;

use db::{Collection, Db, DbError, Form, FormPatch};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State};

// ---- open databases -------------------------------------------------------------
//
// Any number of database files can be open, the app's own one (in the app data folder) included;
// each can be closed. The list of open files is kept in `open-databases.json` in the app config
// folder and opened again at the next start. A file that cannot be reached then (a NAS that is not
// mounted yet) stays in the list, shown as unavailable, and can be connected later. The frontend
// addresses the files by an id that is valid while the app runs.
//
// Files are opened on a background thread, never while the global lock is held: a NAS that does
// not answer can block a file access for minutes, and the window must appear and stay usable.
// When a file is ready (or failed) the frontend gets a `databases-changed` event.

struct Entry {
    id: u32,
    path: PathBuf,
    /// None: not open (yet)
    db: Option<Db>,
    /// being opened on a background thread
    connecting: bool,
}

struct Dbs {
    list: Vec<Entry>,
    next_id: u32,
    /// where the list of open files is kept
    list_file: PathBuf,
    /// the app's own database file
    main_path: PathBuf,
    backups_root: PathBuf,
}

fn same_file(a: &Path, b: &Path) -> bool {
    let canon = |p: &Path| std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    a == b || canon(a) == canon(b)
}

impl Dbs {
    fn get(&mut self, id: u32) -> CmdResult<&mut Db> {
        let e = self
            .list
            .iter_mut()
            .find(|d| d.id == id)
            .ok_or_else(|| DbError::NotFound(format!("database {id}")))?;
        let path = e.path.display().to_string();
        e.db.as_mut().ok_or(DbError::Invalid(format!("{path} is not open")))
    }

    fn save_list(&self) {
        let paths: Vec<String> = self.list.iter().map(|d| d.path.to_string_lossy().into_owned()).collect();
        if let Ok(json) = serde_json::to_string_pretty(&paths)
            && let Err(e) = std::fs::write(&self.list_file, json)
        {
            eprintln!("could not save the list of databases: {e}");
        }
    }

    /// Adds a file to the list (or finds it there), not opened yet. Returns its id.
    fn add_pending(&mut self, path: &Path) -> u32 {
        if let Some(e) = self.list.iter().find(|d| same_file(&d.path, path)) {
            return e.id;
        }
        let id = self.next_id;
        self.next_id += 1;
        self.list.push(Entry { id, path: path.to_path_buf(), db: None, connecting: false });
        id
    }

    /// What a background thread needs to open the file with this id; marks it as connecting.
    fn start_connect(&mut self, id: u32) -> Option<Opener> {
        let main_path = self.main_path.clone();
        let backups_root = self.backups_root.clone();
        let e = self.list.iter_mut().find(|d| d.id == id && d.db.is_none() && !d.connecting)?;
        e.connecting = true;
        Some(Opener { id, path: e.path.clone(), main_path, backups_root })
    }

    /// Result of a background open; the file may have been closed in the meantime.
    fn finish_connect(&mut self, id: u32, db: Option<Db>) {
        if let Some(e) = self.list.iter_mut().find(|d| d.id == id) {
            e.connecting = false;
            e.db = db;
        }
    }

    fn backup_dir_for(&self, path: &Path) -> PathBuf {
        backup_dir_for(path, &self.main_path, &self.backups_root)
    }
}

/// Backups of the app's own database go to backups/, those of other files to backups/<file name>/.
fn backup_dir_for(path: &Path, main_path: &Path, backups_root: &Path) -> PathBuf {
    if same_file(path, main_path) {
        return backups_root.to_path_buf();
    }
    let stem: String = path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "database".into())
        .chars()
        .map(|c| if c.is_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect();
    backups_root.join(stem)
}

/// Everything needed to open one file away from the lock.
struct Opener {
    id: u32,
    path: PathBuf,
    main_path: PathBuf,
    backups_root: PathBuf,
}

impl Opener {
    /// Opens the file. Files on a network share (NAS) are used with a rollback journal: SQLite's
    /// write-ahead log needs shared memory, which network file systems do not offer reliably.
    fn open(&self) -> CmdResult<Db> {
        let path = &self.path;
        let local = same_file(path, &self.main_path);
        if !local {
            if !path.exists() {
                return Err(DbError::NotFound(path.display().to_string()));
            }
            Db::check_file(path)?;
        }
        let db = Db::open(path, local)?;
        if let Err(e) = db.auto_backup(&backup_dir_for(path, &self.main_path, &self.backups_root), 14) {
            eprintln!("automatic backup of {} failed: {e}", path.display());
        }
        Ok(db)
    }
}

/// Opens each file on its own background thread and tells the frontend when one is done, so a
/// network drive that hangs (or waits for macOS to allow access) does not hold up local files.
fn connect_in_background(app: AppHandle, openers: Vec<Opener>) {
    for o in openers {
        let app = app.clone();
        std::thread::spawn(move || {
            let db = match o.open() {
                Ok(db) => Some(db),
                Err(e) => {
                    eprintln!("could not open {}: {e}", o.path.display());
                    None
                }
            };
            let state = app.state::<Mutex<Dbs>>();
            state.lock().expect("database mutex poisoned").finish_connect(o.id, db);
            let _ = app.emit("databases-changed", ());
        });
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
    /// file name without extension ("PotteryRibs" for the app's own database)
    name: String,
    /// false: not open (not reachable, or still connecting)
    available: bool,
    /// being opened right now
    connecting: bool,
}

#[tauri::command(async)]
fn list_databases(state: DbState) -> Vec<DatabaseInfo> {
    let dbs = state.lock().expect("database mutex poisoned");
    dbs.list
        .iter()
        .map(|d| DatabaseInfo {
            id: d.id,
            path: d.path.to_string_lossy().into_owned(),
            name: if same_file(&d.path, &dbs.main_path) {
                "PotteryRibs".into()
            } else {
                d.path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default()
            },
            available: d.db.is_some(),
            connecting: d.connecting,
        })
        .collect()
}

/// Opens an existing database file, or creates a new one at `path`.
#[tauri::command(async)]
fn open_database(state: DbState, path: String, create: bool) -> CmdResult<u32> {
    let p = Path::new(&path);
    if create {
        if p.exists() {
            std::fs::remove_file(p).map_err(|e| DbError::Invalid(format!("{path}: {e}")))?;
        }
        // an empty file, so that connect() accepts it; Db::open creates the tables
        Db::open(p, false)?;
    } else if !p.exists() {
        return Err(DbError::NotFound(path));
    } else {
        Db::check_file(p)?;
    }
    // the file is opened without holding the lock: other databases stay usable meanwhile
    let (id, opener) = {
        let mut dbs = state.lock().expect("database mutex poisoned");
        let id = dbs.add_pending(p);
        dbs.save_list();
        (id, dbs.start_connect(id))
    };
    if let Some(o) = opener {
        let result = o.open();
        let mut dbs = state.lock().expect("database mutex poisoned");
        match result {
            Ok(db) => dbs.finish_connect(id, Some(db)),
            Err(e) => {
                dbs.finish_connect(id, None);
                return Err(e);
            }
        }
    }
    Ok(id)
}

/// Tries again (in the background) to open a database that was not reachable.
#[tauri::command(async)]
fn reconnect_database(app: AppHandle, state: DbState, id: u32) {
    let opener = state.lock().expect("database mutex poisoned").start_connect(id);
    connect_in_background(app, opener.into_iter().collect());
}

/// Closes a database (any of them); the file stays where it is.
#[tauri::command(async)]
fn close_database(state: DbState, id: u32) -> CmdResult<()> {
    let mut dbs = state.lock().expect("database mutex poisoned");
    dbs.list.retain(|d| d.id != id);
    dbs.save_list();
    Ok(())
}

// ---- app settings ---------------------------------------------------------------
//
// Settings (the language) belong to the app, not to a database: settings.json in the config folder.

struct Settings(PathBuf);

fn read_settings(file: &Path) -> serde_json::Map<String, serde_json::Value> {
    std::fs::read_to_string(file)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

#[tauri::command(async)]
fn get_setting(settings: State<Settings>, key: String) -> Option<String> {
    read_settings(&settings.0).get(&key).and_then(|v| v.as_str()).map(str::to_owned)
}

#[tauri::command(async)]
fn set_setting(settings: State<Settings>, key: String, value: String) -> Result<(), String> {
    let mut all = read_settings(&settings.0);
    all.insert(key, serde_json::Value::String(value));
    let json = serde_json::to_string_pretty(&all).map_err(|e| e.to_string())?;
    std::fs::write(&settings.0, json).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn list_collections(state: DbState, db: u32) -> CmdResult<Vec<Collection>> {
    with_db(&state, db, |d| d.list_collections())
}

#[tauri::command(async)]
fn create_collection(state: DbState, db: u32, name: String) -> CmdResult<i64> {
    with_db(&state, db, |d| d.create_collection(&name))
}

#[tauri::command(async)]
fn rename_collection(state: DbState, db: u32, id: i64, name: String) -> CmdResult<()> {
    with_db(&state, db, |d| d.rename_collection(id, &name))
}

#[tauri::command(async)]
fn delete_collection(state: DbState, db: u32, id: i64) -> CmdResult<()> {
    with_db(&state, db, |d| d.delete_collection(id))
}

#[tauri::command(async)]
fn reorder_collection(state: DbState, db: u32, collection_id: i64, form_ids: Vec<i64>) -> CmdResult<()> {
    with_db(&state, db, |d| d.reorder_collection(collection_id, &form_ids))
}

#[tauri::command(async)]
fn list_forms(state: DbState, db: u32, collection_id: Option<i64>) -> CmdResult<Vec<Form>> {
    with_db(&state, db, |d| d.list_forms(collection_id))
}

#[tauri::command(async)]
fn get_form(state: DbState, db: u32, id: i64) -> CmdResult<Form> {
    with_db(&state, db, |d| d.get_form(id))
}

#[tauri::command(async)]
fn create_form(state: DbState, db: u32, data: FormPatch, collection_ids: Vec<i64>) -> CmdResult<i64> {
    with_db(&state, db, |d| d.create_form(&data, &collection_ids))
}

#[tauri::command(async)]
fn update_form(state: DbState, db: u32, id: i64, data: FormPatch) -> CmdResult<()> {
    with_db(&state, db, |d| d.update_form(id, &data))
}

#[tauri::command(async)]
fn duplicate_form(state: DbState, db: u32, id: i64, name: String) -> CmdResult<i64> {
    with_db(&state, db, |d| d.duplicate_form(id, &name))
}

#[tauri::command(async)]
fn delete_form(state: DbState, db: u32, id: i64) -> CmdResult<()> {
    with_db(&state, db, |d| d.delete_form(id))
}

#[tauri::command(async)]
fn set_form_collections(state: DbState, db: u32, id: i64, collection_ids: Vec<i64>) -> CmdResult<()> {
    with_db(&state, db, |d| d.set_form_collections(id, &collection_ids))
}

#[tauri::command(async)]
fn assign_forms(state: DbState, db: u32, form_ids: Vec<i64>, target: i64, mode: String, from: Option<i64>) -> CmdResult<Vec<i64>> {
    with_db(&state, db, |d| d.assign_forms(&form_ids, target, &mode, from))
}

#[tauri::command(async)]
fn delete_forms(state: DbState, db: u32, ids: Vec<i64>) -> CmdResult<()> {
    with_db(&state, db, |d| d.delete_forms(&ids))
}

// ---- between databases ----------------------------------------------------------

/// Copies a collection with its forms into another database (`move`: and deletes it in the source,
/// with the forms that are in no other collection there). Returns the new collection's id.
#[tauri::command(async)]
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
#[tauri::command(async)]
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
#[tauri::command(async)]
fn backup_to(state: DbState, db: u32, path: String) -> CmdResult<()> {
    with_db(&state, db, |d| d.backup_to(Path::new(&path)))
}

/// Replaces all data with a backup. The current data is saved to the backup folder first.
#[tauri::command(async)]
fn restore_from(state: DbState, db: u32, path: String) -> Result<String, String> {
    let mut dbs = state.lock().expect("database mutex poisoned");
    let dir = {
        let d = dbs.list.iter().find(|d| d.id == db).ok_or("database not open")?;
        dbs.backup_dir_for(&d.path)
    };
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let d = dbs.get(db).map_err(|e| e.to_string())?;
    let before = dir.join(format!("before-restore-{}.sqlite3", d.timestamp().map_err(|e| e.to_string())?));
    d.backup_to(&before).map_err(|e| e.to_string())?;
    d.restore_from(Path::new(&path)).map_err(|e| e.to_string())?;
    Ok(before.to_string_lossy().into_owned())
}

/// Folder with the automatic backups of a database (to show it in Finder / Explorer).
#[tauri::command(async)]
fn backup_folder(state: DbState, db: u32) -> Result<String, String> {
    let dbs = state.lock().expect("database mutex poisoned");
    let d = dbs.list.iter().find(|d| d.id == db).ok_or("database not open")?;
    let dir = dbs.backup_dir_for(&d.path);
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
#[tauri::command(async)]
fn installed_slicers() -> Vec<Slicer> {
    SLICERS
        .iter()
        .filter(|s| slicer_path(s.0).is_some())
        .map(|s| Slicer { id: s.0, name: s.1 })
        .collect()
}

/// Writes the STL to a temporary folder and opens it in the slicer.
#[tauri::command(async)]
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
#[tauri::command(async)]
fn save_export(path: String, data: Vec<u8>) -> Result<(), String> {
    std::fs::write(&path, data).map_err(|e| format!("{path}: {e}"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        // size, position and maximised state of the window are restored at the next start
        .plugin(tauri_plugin_window_state::Builder::default().build());
    // update check at start (src/lib/components/UpdateDialog.svelte): latest.json of the newest
    // GitHub release, signed with the updater key (public key in tauri.conf.json)
    #[cfg(desktop)]
    let builder = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init());
    builder
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let config = app.path().app_config_dir()?;
            std::fs::create_dir_all(&config)?;
            let main_path = dir.join("potteryribs.sqlite3");
            let mut dbs = Dbs {
                list: Vec::new(),
                next_id: 0,
                list_file: config.join("open-databases.json"),
                main_path: main_path.clone(),
                backups_root: dir.join("backups"),
            };
            let read_list = |f: &Path| -> Option<Vec<String>> {
                std::fs::read_to_string(f).ok().and_then(|s| serde_json::from_str(&s).ok())
            };
            // the files that were open last time; before this list existed the app's own database
            // was always open and databases.json held the other files
            let paths = read_list(&dbs.list_file).unwrap_or_else(|| {
                let mut v = vec![main_path.to_string_lossy().into_owned()];
                v.extend(read_list(&config.join("databases.json")).unwrap_or_default());
                v
            });
            for p in paths {
                dbs.add_pending(Path::new(&p));
            }
            dbs.save_list();
            // opened in the background, so that the window shows even when a NAS does not answer
            let ids: Vec<u32> = dbs.list.iter().map(|d| d.id).collect();
            let openers: Vec<Opener> = ids.into_iter().filter_map(|id| dbs.start_connect(id)).collect();

            // the language used to be kept in the app's own database
            let settings = config.join("settings.json");
            if !settings.exists()
                && main_path.exists()
                && let Ok(db) = Db::open(&main_path, true)
                && let Ok(Some(locale)) = db.get_setting("locale")
            {
                let _ = std::fs::write(&settings, serde_json::json!({ "locale": locale }).to_string());
            }
            app.manage(Settings(settings));
            app.manage(Mutex::new(dbs));
            connect_in_background(app.handle().clone(), openers);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_databases,
            open_database,
            close_database,
            reconnect_database,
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
