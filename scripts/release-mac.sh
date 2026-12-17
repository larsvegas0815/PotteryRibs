#!/usr/bin/env bash
# Builds the macOS download: a universal app (Apple Silicon and Intel), signed with the Developer ID
# certificate in the keychain, in dist/PotteryRibs-mac.dmg, notarized by Apple and stapled.
#
# Needs once: a notarization keychain profile (default name "potteryribs", or NOTARY_PROFILE):
#   xcrun notarytool store-credentials potteryribs --apple-id <apple id> --team-id <team id>
# and the Rust targets aarch64-apple-darwin and x86_64-apple-darwin.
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
APPLE_SIGNING_IDENTITY="$IDENTITY" npm run tauri build -- --target universal-apple-darwin --bundles app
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

xcrun notarytool submit "$DMG" --keychain-profile "$PROFILE" --wait
xcrun stapler staple "$DMG"
spctl --assess --type open --context context:primary-signature --verbose "$DMG"
echo "Ready: $DMG"
