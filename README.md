# PotteryRibs

Desktop app (macOS, Windows; iPad/iPhone planned) for potters: design vessels in a 2D side view,
manage them in collections, and export throwing ribs (3D print STL with optional bevel, laser SVG).
Successor of the Django web app at potteryribs.com (repo `JackTheRibber`).

## Stack

- **Tauri 2** shell, **Rust** backend: local SQLite database (`src-tauri/src/db.rs`)
- **SvelteKit (SPA) + TypeScript** frontend
- **Geometry core** in plain TypeScript, no UI dependencies (`src/lib/geometry`):
  profile model, capacity and clay estimate, rib outline with bat locator, beveled rib mesh, STL and laser SVG export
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

The app stores its database at the platform's app data directory
(macOS: `~/Library/Application Support/com.potteryribs.app/potteryribs.sqlite3`).

## Geometry conventions

- mm, fired (final) size; the wet size is derived from the shrinkage
- right half of the side view: `r` = distance from the axis, `y` = height above the table
- the wall is a smooth curve (centripetal Catmull-Rom) through points that lie on the curve,
  from the foot junction up to the rim
- the foot: junction (where wall and foot meet), foot ring, recess height, optional inner ring
- the rib follows the full outer contour of the thrown piece and runs straight down below the foot junction
