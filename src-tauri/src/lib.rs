mod db;

use db::{Collection, Db, DbError, Form, FormPatch};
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
            get_setting,
            set_setting,
            save_export,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
