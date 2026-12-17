#!/usr/bin/env bash
# Builds the macOS download: a universal app (Apple Silicon and Intel), signed with the Developer ID
# certificate in the keychain, in dist/PotteryRibs-mac.dmg, notarized by Apple and stapled.
#
# Arguments are passed on to `tauri build` (CI: --config for the updater archives).
#
# Notarization: locally a keychain profile (default name "potteryribs", or NOTARY_PROFILE), made once with
#   xcrun notarytool store-credentials potteryribs --apple-id <apple id> --team-id <team id>
# in CI an App Store Connect API key (NOTARY_KEY = path of the .p8, NOTARY_KEY_ID, NOTARY_ISSUER)
# or an Apple ID with an app-specific password (NOTARY_APPLE_ID, NOTARY_PASSWORD, NOTARY_TEAM_ID).
# Needs the Rust targets aarch64-apple-darwin and x86_64-apple-darwin.
set -euo pipefail
cd "$(dirname "$0")/.."

PROFILE="${NOTARY_PROFILE:-potteryribs}"
IDENTITY="${APPLE_SIGNING_IDENTITY:-$(security find-identity -v -p codesigning \
  | sed -n 's/.*"\(Developer ID Application: .*\)"/\1/p' | head -1)}"
if [ -z "$IDENTITY" ]; then
  echo "No 'Developer ID Application' certificate in the keychain." >&2
  exit 1
fi
echo "Signing as: $IDENTITY"

# Tauri signs the app (hardened runtime, timestamp) when APPLE_SIGNING_IDENTITY is set
APPLE_SIGNING_IDENTITY="$IDENTITY" npm run tauri build -- --target universal-apple-darwin --bundles app "$@"
APP=src-tauri/target/universal-apple-darwin/release/bundle/macos/PotteryRibs.app
codesign --verify --deep --strict --verbose=1 "$APP"

# a plain disk image: the app and a link to /Applications
mkdir -p dist
DMG=dist/PotteryRibs-mac.dmg
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
cp -R "$APP" "$STAGE/"
ln -s /Applications "$STAGE/Applications"
rm -f "$DMG"
hdiutil create -volname PotteryRibs -srcfolder "$STAGE" -ov -format UDZO "$DMG"
codesign --sign "$IDENTITY" --timestamp "$DMG"

if [ -n "${NOTARY_KEY:-}" ]; then
  AUTH=(--key "$NOTARY_KEY" --key-id "$NOTARY_KEY_ID" --issuer "$NOTARY_ISSUER")
elif [ -n "${NOTARY_APPLE_ID:-}" ]; then
  AUTH=(--apple-id "$NOTARY_APPLE_ID" --password "$NOTARY_PASSWORD" --team-id "$NOTARY_TEAM_ID")
else
  AUTH=(--keychain-profile "$PROFILE")
fi
xcrun notarytool submit "$DMG" "${AUTH[@]}" --wait --timeout 30m --output-format json | tee "$STAGE/notary.json"
STATUS=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["status"])' "$STAGE/notary.json")
if [ "$STATUS" != "Accepted" ]; then
  ID=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["id"])' "$STAGE/notary.json")
  xcrun notarytool log "$ID" "${AUTH[@]}"
  exit 1
fi
xcrun stapler staple "$DMG"
spctl --assess --type open --context context:primary-signature --verbose "$DMG"
echo "Ready: $DMG"
