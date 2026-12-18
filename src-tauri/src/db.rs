//! Local SQLite storage for collections and forms.
//!
//! The vessel profile and the rib settings are stored as JSON documents that the
//! frontend's geometry core owns (they carry their own `version` field). The database
//! only cares about names, status, timestamps and which collections a form belongs to.
//! A form can be in any number of collections (n:m via `collection_forms`).

use rusqlite::{params, Connection, OpenFlags, OptionalExtension, MAIN_DB};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Debug, thiserror::Error)]
pub enum DbError {
    #[error(transparent)]
    Sqlite(#[from] rusqlite::Error),
    #[error("not found: {0}")]
    NotFound(String),
    #[error("invalid value: {0}")]
    Invalid(String),
}

impl Serialize for DbError {
    fn serialize<S: serde::Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        s.serialize_str(&self.to_string())
    }
}

pub type Result<T> = std::result::Result<T, DbError>;

/// Schema migrations, applied in order. `PRAGMA user_version` holds how many have run.
/// Never edit a migration that has shipped: append a new one instead.
const MIGRATIONS: &[&str] = &[
    // 1: initial schema
    r#"
    CREATE TABLE collections (
        id          INTEGER PRIMARY KEY,
        name        TEXT NOT NULL,
        created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );

    CREATE TABLE forms (
        id          INTEGER PRIMARY KEY,
        name        TEXT NOT NULL,
        status      TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'testing', 'production')),
        -- vessel geometry (fired size, mm), owned by the frontend geometry core
        profile     TEXT NOT NULL DEFAULT '{}',
        -- rib export settings (bevel, bat locator, thickness, ...)
        rib         TEXT NOT NULL DEFAULT '{}',
        -- glaze for the 3D preview: finish (matte/satin/gloss) and colour
        glaze       TEXT NOT NULL DEFAULT '{}',
        notes       TEXT NOT NULL DEFAULT '',
        -- id in the old potteryribs.com database, set by the importer
        legacy_id   INTEGER UNIQUE,
        created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );

    CREATE TABLE collection_forms (
        collection_id INTEGER NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
        form_id       INTEGER NOT NULL REFERENCES forms(id) ON DELETE CASCADE,
        position      INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (collection_id, form_id)
    );
    CREATE INDEX collection_forms_form ON collection_forms(form_id);

    CREATE TABLE settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );
    "#,
    // 2: collections imported from the old web app keep their old id, so the import can be repeated
    r#"
    ALTER TABLE collections ADD COLUMN legacy_id INTEGER;
    CREATE UNIQUE INDEX collections_legacy_id ON collections(legacy_id);
    "#,
];

pub const STATUSES: &[&str] = &["draft", "testing", "production"];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Collection {
    pub id: i64,
    pub name: String,
    pub form_count: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Form {
    pub id: i64,
    pub name: String,
    pub status: String,
    pub profile: String,
    pub rib: String,
    pub glaze: String,
    pub notes: String,
    pub collection_ids: Vec<i64>,
    pub created_at: String,
    pub updated_at: String,
}

/// Fields of a form that the frontend may change. `None` keeps the stored value.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FormPatch {
    pub name: Option<String>,
    pub status: Option<String>,
    pub profile: Option<String>,
    pub rib: Option<String>,
    pub glaze: Option<String>,
    pub notes: Option<String>,
}

/// The tool settings without the export history: a duplicate is a new form, its tools start at v1.
/// Text that is not a JSON object is kept as it is.
fn without_rib_versions(rib: &str) -> String {
    match serde_json::from_str::<serde_json::Value>(rib) {
        Ok(serde_json::Value::Object(mut m)) => {
            m.remove("exports");
            m.remove("handleExports");
            serde_json::Value::Object(m).to_string()
        }
        _ => rib.to_string(),
    }
}

pub struct Db {
    conn: Connection,
}

impl Db {
    /// `wal`: write-ahead log, for files on a local disk. Files on a network share use a rollback
    /// journal (SQLite's WAL needs shared memory, which network file systems do not offer reliably).
    pub fn open(path: &Path, wal: bool) -> Result<Self> {
        Self::init(Connection::open(path)?, wal)
    }

    #[cfg(test)]
    pub fn open_in_memory() -> Result<Self> {
        Self::init(Connection::open_in_memory()?, false)
    }

    fn init(conn: Connection, wal: bool) -> Result<Self> {
        conn.pragma_update(None, "foreign_keys", true)?;
        conn.pragma_update(None, "journal_mode", if wal { "WAL" } else { "DELETE" })?;
        let mut db = Db { conn };
        db.migrate()?;
        Ok(db)
    }

    fn migrate(&mut self) -> Result<()> {
        let done: i64 = self.conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        for (i, sql) in MIGRATIONS.iter().enumerate().skip(done as usize) {
            let tx = self.conn.transaction()?;
            tx.execute_batch(sql)?;
            tx.pragma_update(None, "user_version", (i + 1) as i64)?;
            tx.commit()?;
        }
        Ok(())
    }

    // ---- collections ----------------------------------------------------------------

    pub fn list_collections(&self) -> Result<Vec<Collection>> {
        let mut stmt = self.conn.prepare(
            "SELECT c.id, c.name, COUNT(cf.form_id), c.created_at, c.updated_at
             FROM collections c LEFT JOIN collection_forms cf ON cf.collection_id = c.id
             GROUP BY c.id ORDER BY c.name COLLATE NOCASE, c.id",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(Collection {
                id: r.get(0)?,
                name: r.get(1)?,
                form_count: r.get(2)?,
                created_at: r.get(3)?,
                updated_at: r.get(4)?,
            })
        })?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    pub fn create_collection(&self, name: &str) -> Result<i64> {
        let name = clean_name(name)?;
        self.conn.execute("INSERT INTO collections (name) VALUES (?1)", [name])?;
        Ok(self.conn.last_insert_rowid())
    }

    pub fn rename_collection(&self, id: i64, name: &str) -> Result<()> {
        let name = clean_name(name)?;
        let n = self.conn.execute(
            "UPDATE collections SET name = ?1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?2",
            params![name, id],
        )?;
        expect_one(n, "collection", id)
    }

    /// Deletes the collection. Forms that are in no other collection are deleted with it,
    /// forms that are also in another collection stay there.
    pub fn delete_collection(&mut self, id: i64) -> Result<()> {
        let tx = self.conn.transaction()?;
        tx.execute(
            "DELETE FROM forms WHERE id IN (
                 SELECT form_id FROM collection_forms WHERE collection_id = ?1
                 AND form_id NOT IN (SELECT form_id FROM collection_forms WHERE collection_id <> ?1))",
            [id],
        )?;
        let n = tx.execute("DELETE FROM collections WHERE id = ?1", [id])?;
        expect_one(n, "collection", id)?;
        tx.commit()?;
        Ok(())
    }

    // ---- forms ----------------------------------------------------------------------

    /// Forms of one collection in their order there, or all forms by name when `collection_id` is `None`.
    pub fn list_forms(&self, collection_id: Option<i64>) -> Result<Vec<Form>> {
        let ids: Vec<i64> = match collection_id {
            Some(cid) => {
                let mut stmt = self.conn.prepare(
                    "SELECT f.id FROM forms f JOIN collection_forms cf ON cf.form_id = f.id
                     WHERE cf.collection_id = ?1 ORDER BY cf.position, f.name COLLATE NOCASE, f.id",
                )?;
                let rows = stmt.query_map([cid], |r| r.get(0))?;
                rows.collect::<std::result::Result<_, _>>()?
            }
            None => {
                let mut stmt = self.conn.prepare("SELECT id FROM forms ORDER BY name COLLATE NOCASE, id")?;
                let rows = stmt.query_map([], |r| r.get(0))?;
                rows.collect::<std::result::Result<_, _>>()?
            }
        };
        ids.into_iter().map(|id| self.get_form(id)).collect()
    }

    pub fn get_form(&self, id: i64) -> Result<Form> {
        let form = self
            .conn
            .query_row(
                "SELECT id, name, status, profile, rib, glaze, notes, created_at, updated_at FROM forms WHERE id = ?1",
                [id],
                |r| {
                    Ok(Form {
                        id: r.get(0)?,
                        name: r.get(1)?,
                        status: r.get(2)?,
                        profile: r.get(3)?,
                        rib: r.get(4)?,
                        glaze: r.get(5)?,
                        notes: r.get(6)?,
                        collection_ids: Vec::new(),
                        created_at: r.get(7)?,
                        updated_at: r.get(8)?,
                    })
                },
            )
            .optional()?
            .ok_or_else(|| DbError::NotFound(format!("form {id}")))?;
        let mut stmt = self
            .conn
            .prepare("SELECT collection_id FROM collection_forms WHERE form_id = ?1 ORDER BY collection_id")?;
        let collection_ids = stmt
            .query_map([id], |r| r.get(0))?
            .collect::<std::result::Result<_, _>>()?;
        Ok(Form { collection_ids, ..form })
    }

    /// Creates a form with the given data in the given collections (at the end of each).
    pub fn create_form(&mut self, patch: &FormPatch, collection_ids: &[i64]) -> Result<i64> {
        let name = clean_name(patch.name.as_deref().unwrap_or("Untitled"))?;
        let status = clean_status(patch.status.as_deref().unwrap_or("draft"))?;
        let tx = self.conn.transaction()?;
        tx.execute(
            "INSERT INTO forms (name, status, profile, rib, glaze, notes) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                name,
                status,
                patch.profile.as_deref().unwrap_or("{}"),
                patch.rib.as_deref().unwrap_or("{}"),
                patch.glaze.as_deref().unwrap_or("{}"),
                patch.notes.as_deref().unwrap_or(""),
            ],
        )?;
        let id = tx.last_insert_rowid();
        for cid in collection_ids {
            add_to_collection(&tx, id, *cid)?;
        }
        tx.commit()?;
        Ok(id)
    }

    pub fn update_form(&self, id: i64, patch: &FormPatch) -> Result<()> {
        let name = patch.name.as_deref().map(clean_name).transpose()?;
        let status = patch.status.as_deref().map(clean_status).transpose()?;
        let n = self.conn.execute(
            "UPDATE forms SET
                name    = COALESCE(?2, name),
                status  = COALESCE(?3, status),
                profile = COALESCE(?4, profile),
                rib     = COALESCE(?5, rib),
                glaze   = COALESCE(?6, glaze),
                notes   = COALESCE(?7, notes),
                updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
             WHERE id = ?1",
            params![id, name, status, patch.profile, patch.rib, patch.glaze, patch.notes],
        )?;
        expect_one(n, "form", id)
    }

    /// Copies a form (geometry, rib, glaze, notes) under a new name into the same collections.
    pub fn duplicate_form(&mut self, id: i64, name: &str) -> Result<i64> {
        let src = self.get_form(id)?;
        let patch = FormPatch {
            name: Some(name.to_string()),
            status: Some("draft".into()),
            profile: Some(src.profile),
            rib: Some(without_rib_versions(&src.rib)),
            glaze: Some(src.glaze),
            notes: Some(src.notes),
        };
        self.create_form(&patch, &src.collection_ids)
    }

    pub fn delete_form(&self, id: i64) -> Result<()> {
        let n = self.conn.execute("DELETE FROM forms WHERE id = ?1", [id])?;
        expect_one(n, "form", id)
    }

    /// Puts the form into exactly these collections. Existing memberships keep their position.
    pub fn set_form_collections(&mut self, id: i64, collection_ids: &[i64]) -> Result<()> {
        let tx = self.conn.transaction()?;
        let exists: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM forms WHERE id = ?1)", [id], |r| r.get(0))?;
        if !exists {
            return Err(DbError::NotFound(format!("form {id}")));
        }
        let keep = collection_ids.iter().map(|c| c.to_string()).collect::<Vec<_>>().join(",");
        tx.execute(
            &format!("DELETE FROM collection_forms WHERE form_id = ?1 AND collection_id NOT IN ({keep})"),
            [id],
        )?;
        for cid in collection_ids {
            add_to_collection(&tx, id, *cid)?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Sets the order of the forms within a collection; ids not in the collection are ignored.
    pub fn reorder_collection(&mut self, collection_id: i64, form_ids: &[i64]) -> Result<()> {
        let tx = self.conn.transaction()?;
        for (pos, fid) in form_ids.iter().enumerate() {
            tx.execute(
                "UPDATE collection_forms SET position = ?1 WHERE collection_id = ?2 AND form_id = ?3",
                params![pos as i64, collection_id, fid],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Puts several forms into another collection in one go.
    /// `link`: the same form is then in both collections. `move`: like link, and the form leaves `from`.
    /// `copy`: an independent copy (same name and status) goes into the target. Returns the ids now in the target.
    pub fn assign_forms(&mut self, form_ids: &[i64], target: i64, mode: &str, from: Option<i64>) -> Result<Vec<i64>> {
        if !["link", "move", "copy"].contains(&mode) {
            return Err(DbError::Invalid(format!("mode {mode}")));
        }
        let tx = self.conn.transaction()?;
        let mut out = Vec::with_capacity(form_ids.len());
        for &id in form_ids {
            let fid = if mode == "copy" {
                let n = tx.execute(
                    "INSERT INTO forms (name, status, profile, rib, glaze, notes)
                     SELECT name, status, profile, rib, glaze, notes FROM forms WHERE id = ?1",
                    [id],
                )?;
                expect_one(n, "form", id)?;
                tx.last_insert_rowid()
            } else {
                id
            };
            add_to_collection(&tx, fid, target)?;
            if mode == "move"
                && let Some(from) = from.filter(|&f| f != target)
            {
                tx.execute(
                    "DELETE FROM collection_forms WHERE form_id = ?1 AND collection_id = ?2",
                    params![fid, from],
                )?;
            }
            out.push(fid);
        }
        tx.commit()?;
        Ok(out)
    }

    /// Inserts forms from another database (all their data) into one collection. Returns the new ids.
    pub fn import_forms(&mut self, forms: &[Form], collection_id: i64) -> Result<Vec<i64>> {
        let tx = self.conn.transaction()?;
        let mut ids = Vec::with_capacity(forms.len());
        for f in forms {
            let status = clean_status(&f.status)?;
            tx.execute(
                "INSERT INTO forms (name, status, profile, rib, glaze, notes, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![f.name, status, f.profile, f.rib, f.glaze, f.notes, f.created_at, f.updated_at],
            )?;
            let id = tx.last_insert_rowid();
            add_to_collection(&tx, id, collection_id)?;
            ids.push(id);
        }
        tx.commit()?;
        Ok(ids)
    }

    /// Takes forms out of a collection; forms that are then in no collection are deleted.
    pub fn remove_from_collection(&mut self, form_ids: &[i64], collection_id: i64) -> Result<()> {
        let tx = self.conn.transaction()?;
        for id in form_ids {
            tx.execute(
                "DELETE FROM collection_forms WHERE form_id = ?1 AND collection_id = ?2",
                params![id, collection_id],
            )?;
            tx.execute(
                "DELETE FROM forms WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM collection_forms WHERE form_id = ?1)",
                [id],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn delete_forms(&mut self, ids: &[i64]) -> Result<()> {
        let tx = self.conn.transaction()?;
        for id in ids {
            tx.execute("DELETE FROM forms WHERE id = ?1", [id])?;
        }
        tx.commit()?;
        Ok(())
    }

    // ---- backup ---------------------------------------------------------------------

    /// Writes a consistent copy of the whole database to `path` (overwrites it).
    pub fn backup_to(&self, path: &Path) -> Result<()> {
        if path.exists() {
            std::fs::remove_file(path).map_err(|e| DbError::Invalid(format!("{}: {e}", path.display())))?;
        }
        self.conn.execute("VACUUM INTO ?1", [path.to_string_lossy()])?;
        Ok(())
    }

    /// Checks that a file is a PotteryRibs database this version can read.
    pub fn check_file(path: &Path) -> Result<()> {
        let src = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(|_| DbError::Invalid("not a PotteryRibs database".into()))?;
        let tables: i64 = src
            .query_row(
                "SELECT count(*) FROM sqlite_master WHERE type = 'table'
                 AND name IN ('forms', 'collections', 'collection_forms', 'settings')",
                [],
                |r| r.get(0),
            )
            .map_err(|_| DbError::Invalid("not a PotteryRibs database".into()))?;
        let version: i64 = src.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if tables != 4 {
            return Err(DbError::Invalid("not a PotteryRibs database".into()));
        }
        if version as usize > MIGRATIONS.len() {
            return Err(DbError::Invalid("the file was made by a newer PotteryRibs".into()));
        }
        Ok(())
    }

    /// Replaces all data with the content of a backup file, after checking that it is one.
    pub fn restore_from(&mut self, path: &Path) -> Result<()> {
        Self::check_file(path)?;
        self.conn.restore(MAIN_DB, path, None::<fn(rusqlite::backup::Progress)>)?;
        self.migrate()
    }

    /// Daily automatic backup into `dir` (one file per day, the newest `keep` are kept).
    /// Returns the file written, or `None` if today's backup exists already.
    pub fn auto_backup(&self, dir: &Path, keep: usize) -> Result<Option<std::path::PathBuf>> {
        let io = |e: std::io::Error| DbError::Invalid(format!("{}: {e}", dir.display()));
        std::fs::create_dir_all(dir).map_err(io)?;
        let today: String = self.conn.query_row("SELECT strftime('%Y-%m-%d', 'now', 'localtime')", [], |r| r.get(0))?;
        let file = dir.join(format!("auto-{today}.sqlite3"));
        if file.exists() {
            return Ok(None);
        }
        self.backup_to(&file)?;
        let mut autos: Vec<_> = std::fs::read_dir(dir)
            .map_err(io)?
            .filter_map(|e| e.ok().map(|e| e.path()))
            .filter(|p| {
                p.file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.starts_with("auto-") && n.ends_with(".sqlite3"))
            })
            .collect();
        autos.sort(); // the date in the name sorts chronologically
        let excess = autos.len().saturating_sub(keep);
        for old in &autos[..excess] {
            let _ = std::fs::remove_file(old);
        }
        Ok(Some(file))
    }

    /// Local timestamp for backup file names.
    pub fn timestamp(&self) -> Result<String> {
        Ok(self
            .conn
            .query_row("SELECT strftime('%Y-%m-%d-%H%M%S', 'now', 'localtime')", [], |r| r.get(0))?)
    }

    // ---- settings -------------------------------------------------------------------

    /// Settings used to be kept in the database (now settings.json); read once to take them over.
    pub fn get_setting(&self, key: &str) -> Result<Option<String>> {
        Ok(self
            .conn
            .query_row("SELECT value FROM settings WHERE key = ?1", [key], |r| r.get(0))
            .optional()?)
    }

}

fn add_to_collection(conn: &Connection, form_id: i64, collection_id: i64) -> Result<()> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM collections WHERE id = ?1)",
        [collection_id],
        |r| r.get(0),
    )?;
    if !exists {
        return Err(DbError::NotFound(format!("collection {collection_id}")));
    }
    conn.execute(
        "INSERT OR IGNORE INTO collection_forms (collection_id, form_id, position)
         VALUES (?1, ?2, (SELECT COALESCE(MAX(position) + 1, 0) FROM collection_forms WHERE collection_id = ?1))",
        params![collection_id, form_id],
    )?;
    Ok(())
}

fn clean_name(name: &str) -> Result<&str> {
    let name = name.trim();
    if name.is_empty() {
        return Err(DbError::Invalid("name must not be empty".into()));
    }
    Ok(name)
}

fn clean_status(status: &str) -> Result<&str> {
    if STATUSES.contains(&status) {
        Ok(status)
    } else {
        Err(DbError::Invalid(format!("status {status}")))
    }
}

fn expect_one(n: usize, what: &str, id: i64) -> Result<()> {
    if n == 0 {
        Err(DbError::NotFound(format!("{what} {id}")))
    } else {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn named(name: &str) -> FormPatch {
        FormPatch { name: Some(name.into()), ..Default::default() }
    }

    #[test]
    fn assigns_forms_by_link_move_and_copy() {
        let mut db = Db::open_in_memory().unwrap();
        let a = db.create_collection("A").unwrap();
        let b = db.create_collection("B").unwrap();
        let c = db.create_collection("C").unwrap();
        let f = db.create_form(&named("Mug"), &[a]).unwrap();
        let g = db.create_form(&named("Bowl"), &[a]).unwrap();

        db.assign_forms(&[f], b, "link", Some(a)).unwrap();
        assert_eq!(db.get_form(f).unwrap().collection_ids, vec![a, b]);

        db.assign_forms(&[g], c, "move", Some(a)).unwrap();
        assert_eq!(db.get_form(g).unwrap().collection_ids, vec![c]);

        let copies = db.assign_forms(&[f, g], c, "copy", Some(a)).unwrap();
        assert_eq!(copies.len(), 2);
        assert!(!copies.contains(&f));
        let copy = db.get_form(copies[0]).unwrap();
        assert_eq!(copy.name, "Mug");
        assert_eq!(copy.collection_ids, vec![c]);
        // the original stays untouched
        assert_eq!(db.get_form(f).unwrap().collection_ids, vec![a, b]);

        assert!(db.assign_forms(&[f], 999, "link", None).is_err());
        assert!(db.assign_forms(&[f], b, "teleport", None).is_err());
    }

    #[test]
    fn imports_forms_and_removes_them_from_a_collection() {
        let mut a = Db::open_in_memory().unwrap();
        let mut b = Db::open_in_memory().unwrap();
        let ca = a.create_collection("A").unwrap();
        let ca2 = a.create_collection("A2").unwrap();
        let only = a.create_form(&named("Only here"), &[ca]).unwrap();
        let shared = a.create_form(&named("Shared"), &[ca, ca2]).unwrap();
        let forms = a.list_forms(Some(ca)).unwrap();

        let cb = b.create_collection("B").unwrap();
        let ids = b.import_forms(&forms, cb).unwrap();
        assert_eq!(ids.len(), 2);
        let names: Vec<_> = b.list_forms(Some(cb)).unwrap().into_iter().map(|f| f.name).collect();
        assert_eq!(names, vec!["Only here", "Shared"]);

        a.remove_from_collection(&[only, shared], ca).unwrap();
        assert!(a.get_form(only).is_err());
        assert_eq!(a.get_form(shared).unwrap().collection_ids, vec![ca2]);
    }

    #[test]
    fn backup_and_restore() {
        let dir = std::env::temp_dir().join(format!("potteryribs-backup-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let mut db = Db::open_in_memory().unwrap();
        let a = db.create_collection("A").unwrap();
        db.create_form(&named("Mug"), &[a]).unwrap();
        let file = dir.join("copy.sqlite3");
        db.backup_to(&file).unwrap();

        db.delete_collection(a).unwrap();
        assert!(db.list_collections().unwrap().is_empty());
        db.restore_from(&file).unwrap();
        assert_eq!(db.list_collections().unwrap()[0].form_count, 1);

        // anything else is refused and changes nothing
        let junk = dir.join("junk.sqlite3");
        std::fs::write(&junk, b"hello").unwrap();
        assert!(db.restore_from(&junk).is_err());
        assert_eq!(db.list_collections().unwrap().len(), 1);

        // one automatic backup per day
        let autos = dir.join("auto");
        assert!(db.auto_backup(&autos, 3).unwrap().is_some());
        assert!(db.auto_backup(&autos, 3).unwrap().is_none());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn migrations_are_idempotent() {
        let dir = std::env::temp_dir().join(format!("potteryribs-test-{}.sqlite3", std::process::id()));
        let _ = std::fs::remove_file(&dir);
        {
            let db = Db::open(&dir, true).unwrap();
            db.create_collection("Mugs").unwrap();
        }
        let db = Db::open(&dir, true).unwrap();
        assert_eq!(db.list_collections().unwrap().len(), 1);
        drop(db);
        for ext in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{ext}", dir.display()));
        }
    }

    #[test]
    fn form_in_several_collections() {
        let mut db = Db::open_in_memory().unwrap();
        let mugs = db.create_collection("Mugs").unwrap();
        let blue = db.create_collection("Blue series").unwrap();
        let f = db.create_form(&named("Large Mug"), &[mugs, blue]).unwrap();

        assert_eq!(db.get_form(f).unwrap().collection_ids, vec![mugs, blue]);
        assert_eq!(db.list_forms(Some(mugs)).unwrap().len(), 1);
        assert_eq!(db.list_forms(Some(blue)).unwrap().len(), 1);
        let counts: Vec<i64> = db.list_collections().unwrap().iter().map(|c| c.form_count).collect();
        assert_eq!(counts, vec![1, 1]);

        db.set_form_collections(f, &[blue]).unwrap();
        assert_eq!(db.get_form(f).unwrap().collection_ids, vec![blue]);
        assert!(db.list_forms(Some(mugs)).unwrap().is_empty());
    }

    #[test]
    fn deleting_a_collection_keeps_shared_forms() {
        let mut db = Db::open_in_memory().unwrap();
        let a = db.create_collection("A").unwrap();
        let b = db.create_collection("B").unwrap();
        let only_a = db.create_form(&named("only a"), &[a]).unwrap();
        let shared = db.create_form(&named("shared"), &[a, b]).unwrap();

        db.delete_collection(a).unwrap();
        assert!(matches!(db.get_form(only_a), Err(DbError::NotFound(_))));
        assert_eq!(db.get_form(shared).unwrap().collection_ids, vec![b]);
    }

    #[test]
    fn update_and_duplicate() {
        let mut db = Db::open_in_memory().unwrap();
        let c = db.create_collection("C").unwrap();
        let f = db.create_form(&named("Bowl"), &[c]).unwrap();
        db.update_form(
            f,
            &FormPatch {
                profile: Some(r#"{"version":1}"#.into()),
                rib: Some(r#"{"thickness":4,"exports":[{"version":1}],"handleExports":{"die":[]}}"#.into()),
                status: Some("production".into()),
                ..Default::default()
            },
        )
        .unwrap();
        let form = db.get_form(f).unwrap();
        assert_eq!(form.name, "Bowl");
        assert_eq!(form.status, "production");
        assert_eq!(form.profile, r#"{"version":1}"#);

        let copy = db.duplicate_form(f, "Bowl copy").unwrap();
        let copy = db.get_form(copy).unwrap();
        assert_eq!(copy.profile, form.profile);
        assert_eq!(copy.status, "draft");
        assert_eq!(copy.collection_ids, vec![c]);
        // a duplicate is a new form: its rib starts again at v1
        assert_eq!(copy.rib, r#"{"thickness":4}"#);
    }

    #[test]
    fn ordering_within_collection() {
        let mut db = Db::open_in_memory().unwrap();
        let c = db.create_collection("C").unwrap();
        let x = db.create_form(&named("x"), &[c]).unwrap();
        let y = db.create_form(&named("y"), &[c]).unwrap();
        let z = db.create_form(&named("z"), &[c]).unwrap();
        db.reorder_collection(c, &[z, x, y]).unwrap();
        let names: Vec<String> = db.list_forms(Some(c)).unwrap().into_iter().map(|f| f.name).collect();
        assert_eq!(names, vec!["z", "x", "y"]);
    }

    #[test]
    fn rejects_bad_input() {
        let mut db = Db::open_in_memory().unwrap();
        assert!(matches!(db.create_collection("  "), Err(DbError::Invalid(_))));
        let c = db.create_collection("C").unwrap();
        let f = db.create_form(&named("f"), &[c]).unwrap();
        assert!(matches!(
            db.update_form(f, &FormPatch { status: Some("bogus".into()), ..Default::default() }),
            Err(DbError::Invalid(_))
        ));
        assert!(matches!(db.create_form(&named("g"), &[999]), Err(DbError::NotFound(_))));
        assert!(matches!(db.update_form(999, &named("h")), Err(DbError::NotFound(_))));
    }
}
