# PotteryRibs

Desktop app (macOS, Windows; iPad/iPhone planned) for potters: design vessels in a 2D side view,
manage them in collections, and export throwing ribs (3D print STL with optional bevel, laser SVG).

**Download and description:** https://larsvegas0815.github.io/PotteryRibs/

PotteryRibs used to be a web application at potteryribs.com. It became a desktop app because the
forms potters design are a trade secret and do not belong in a database on the internet: here they
stay in SQLite files that you keep yourself (on your computer or your NAS). No account, no server.

## Stack

- **Tauri 2** shell, **Rust** backend: SQLite databases (`src-tauri/src/db.rs`), several open at once
  (`src-tauri/src/lib.rs`)
- **SvelteKit (SPA) + TypeScript** frontend
- **Geometry core** in plain TypeScript, no UI dependencies (`src/lib/geometry`):
  profile model, capacity and clay estimate, rib outline with bat locator and hanging hole,
  beveled rib mesh, STL and laser SVG export
- i18n: English and German (`src/lib/i18n`)

## Development

Requires Node 24 (`.nvmrc`) and a current Rust toolchain.

```bash
npm install
npm run tauri dev      # run the app
npm test               # geometry + i18n tests (vitest)
npm run check          # svelte/TypeScript check
cd src-tauri && cargo test   # database tests
```

The app's own database is in the platform's app data directory
(macOS: `~/Library/Application Support/com.potteryribs.app/potteryribs.sqlite3`); other database files
can be opened from anywhere.

## Release

```bash
scripts/bump-version.sh 0.2.0          # version in package.json, Cargo.toml, tauri.conf.json; commit + tag
git push && git push origin v0.2.0     # starts .github/workflows/release.yml
```

The workflow builds and tests on GitHub:

- **macOS:** universal app (Apple Silicon and Intel), signed with the Developer ID, in
  `PotteryRibs-mac.dmg`, notarized and stapled (`scripts/release-mac.sh`)
- **Windows:** NSIS setup `PotteryRibs-Setup.exe`, installs for all users into `C:\Program Files\PotteryRibs`
  (not code-signed: SmartScreen warns on the first start)

and publishes the GitHub release with `latest.json` for the auto-update. At start the app reads
`latest.json` of the latest release and offers newer versions (`src/lib/components/UpdateDialog.svelte`);
updates are checked against the updater public key in `tauri.conf.json`. The private key is
`~/.tauri/potteryribs-updater.key` and the secret `TAURI_SIGNING_PRIVATE_KEY`; without it no update
can be published, so keep a backup. Tags with a suffix (`v0.2.0-beta.1`) become prereleases that
neither the download page nor the updater offer. Actions → Release → Run workflow builds without publishing.

The secrets (certificate, notarization API key, updater key) are stored once with
`scripts/set-ci-secrets.sh`. `scripts/release-mac.sh` also works locally, with a notarization
keychain profile:

```bash
xcrun notarytool store-credentials potteryribs --apple-id <apple id> --team-id <team id>
```

The download page lives in the `gh-pages` branch and links to the latest release's assets.

## Geometry conventions

- mm, fired (final) size; the wet size is derived from the shrinkage
- right half of the side view: `r` = distance from the axis, `y` = height above the table
- the wall is a chain of cubic Bézier segments through on-curve points, from the foot junction up to
  the rim; each point has two handles (missing handles fall back to centripetal Catmull-Rom)
- the foot is given by its junction point (diameter and height); the foot ring is as thick as the
  wall and the underside of the base is flush with the junction; height 0 is a flat base
- the rib follows the full outer contour of the thrown piece and runs straight down below the foot junction

## Import from potteryribs.com

`scripts/export-legacy-user.sql` exports one user's collections and forms from the old Postgres
database (read-only), `scripts/import-legacy.ts` converts them into the new profile model and writes
them into the app's database. The old wall (quadratic B-spline in wet rib coordinates) is refitted with
on-curve points to within 0.5 mm; the old cylindrical foot becomes a flat base with the junction at
the old foot height. Repeating the import skips what is already there.

```bash
psql "$DATABASE_URL" -v username=<username> -Atf scripts/export-legacy-user.sql > backups/<username>.json
npm run tauri dev   # once, so the app creates/migrates its database; then quit it
npm run import-legacy -- backups/<username>.json --dry-run
npm run import-legacy -- backups/<username>.json
```

`backups/` is not in git: it holds full database dumps with other users' data.

## License

GPL-3.0-or-later, see [LICENSE](LICENSE).
