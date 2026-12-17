// Imports collections and forms from the old potteryribs.com database into the app's database.
//
//   1. export one user's data (read-only):
//        psql "$DATABASE_URL" -v username=<username> -Atf scripts/export-legacy-user.sql > backups/<username>.json
//   2. start the app once (creates and migrates its database), quit it
//   3. npm run import-legacy -- backups/<username>.json [--db <path>] [--dry-run]
//
// Can be repeated: collections and forms that were imported before (same old id) are skipped.

import { readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { convertLegacyForm, LEGACY_TOLERANCE, type LegacyCollection } from '../src/lib/geometry/legacy';

const REQUIRED_SCHEMA = 2;

function defaultDbPath(): string {
  const id = 'com.potteryribs.app';
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', id, 'potteryribs.sqlite3');
  if (process.platform === 'win32') return join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), id, 'potteryribs.sqlite3');
  return join(process.env.XDG_DATA_HOME ?? join(homedir(), '.local', 'share'), id, 'potteryribs.sqlite3');
}

function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const dbIdx = args.indexOf('--db');
  const dbPath = dbIdx >= 0 ? args[dbIdx + 1] : defaultDbPath();
  const input = args.find((a, i) => !a.startsWith('--') && (dbIdx < 0 || i !== dbIdx + 1));
  if (!input) {
    console.error('usage: npm run import-legacy -- <export.json> [--db <path>] [--dry-run]');
    process.exit(2);
  }
  if (!existsSync(dbPath)) {
    console.error(`No app database at ${dbPath}. Start the app once, then run the import again.`);
    process.exit(1);
  }

  const data = JSON.parse(readFileSync(input, 'utf8')) as { collections: LegacyCollection[] };
  const db = new DatabaseSync(dbPath);
  const version = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
  if (version < REQUIRED_SCHEMA) {
    console.error(`The app database has schema ${version}, the import needs ${REQUIRED_SCHEMA}. Start the current app once.`);
    process.exit(1);
  }
  db.exec('PRAGMA foreign_keys = ON');

  const findCollection = db.prepare('SELECT id FROM collections WHERE legacy_id = ?');
  const insertCollection = db.prepare('INSERT INTO collections (name, legacy_id) VALUES (?, ?)');
  const findForm = db.prepare('SELECT id FROM forms WHERE legacy_id = ?');
  const insertForm = db.prepare(
    `INSERT INTO forms (name, status, profile, rib, glaze, legacy_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const link = db.prepare(
    'INSERT OR IGNORE INTO collection_forms (collection_id, form_id, position) VALUES (?, ?, ?)',
  );

  const stats = { collections: 0, forms: 0, skippedForms: 0, maxDeviation: 0 };
  const rough: string[] = [];

  db.exec('BEGIN');
  try {
    for (const col of data.collections) {
      let cid = (findCollection.get(col.id) as { id: number } | undefined)?.id;
      if (cid === undefined) {
        cid = Number(insertCollection.run(col.name, col.id).lastInsertRowid);
        stats.collections++;
      }
      // the old app listed forms by name
      const forms = col.forms.slice().sort((a, b) => a.name.localeCompare(b.name, 'de', { sensitivity: 'base' }));
      forms.forEach((f, position) => {
        if (findForm.get(f.id)) {
          stats.skippedForms++;
          return;
        }
        const c = convertLegacyForm(f);
        stats.maxDeviation = Math.max(stats.maxDeviation, c.deviation);
        if (c.deviation > LEGACY_TOLERANCE) rough.push(`${col.name} / ${f.name}: ${c.deviation.toFixed(2)} mm`);
        const fid = Number(
          insertForm.run(
            f.name.trim() || 'Untitled',
            c.status,
            JSON.stringify(c.profile),
            JSON.stringify(c.rib),
            JSON.stringify(c.glaze),
            f.id,
            new Date(f.dateCreated).toISOString(),
            new Date(f.dateModified).toISOString(),
          ).lastInsertRowid,
        );
        link.run(cid, fid, position);
        stats.forms++;
      });
    }
    if (dryRun) db.exec('ROLLBACK');
    else db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }

  console.log(`${dryRun ? '[dry run] ' : ''}database: ${dbPath}`);
  console.log(`collections imported: ${stats.collections}`);
  console.log(`forms imported: ${stats.forms}, already there: ${stats.skippedForms}`);
  console.log(`largest deviation from the old curve: ${stats.maxDeviation.toFixed(3)} mm`);
  if (rough.length) {
    console.log(`forms above the ${LEGACY_TOLERANCE} mm tolerance (check them in the editor):`);
    for (const r of rough) console.log(`  ${r}`);
  }
}

main();
