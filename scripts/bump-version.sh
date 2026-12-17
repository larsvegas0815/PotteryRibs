#!/usr/bin/env bash
# Sets the app version everywhere, commits it and tags it:  scripts/bump-version.sh 0.2.0
# `git push && git push origin v0.2.0` then starts the release build (.github/workflows/release.yml).
set -euo pipefail
cd "$(dirname "$0")/.."
V="${1:?usage: scripts/bump-version.sh <version, e.g. 0.2.0>}"
V="${V#v}"
[[ "$V" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$ ]] || { echo "not a version: $V" >&2; exit 1; }
[ -z "$(git status --porcelain)" ] || { echo "uncommitted changes, commit them first" >&2; exit 1; }
npm version "$V" --no-git-tag-version >/dev/null
python3 - "$V" <<'PY'
import json, re, sys
v = sys.argv[1]
p = 'src-tauri/tauri.conf.json'; d = json.load(open(p)); d['version'] = v
json.dump(d, open(p, 'w'), indent=2); open(p, 'a').write('\n')
p = 'src-tauri/Cargo.toml'; s = open(p).read()
s = re.sub(r'(?m)^version = "[^"]*"', f'version = "{v}"', s, count=1); open(p, 'w').write(s)
PY
(cd src-tauri && cargo update -p potteryribs --offline -q 2>/dev/null || cargo metadata --format-version 1 >/dev/null)
git add package.json package-lock.json src-tauri/tauri.conf.json src-tauri/Cargo.toml src-tauri/Cargo.lock
git commit -q -m "Version $V"
git tag "v$V"
echo "Version $V committed and tagged. Release with:"
echo "  git push && git push origin v$V"
