#!/usr/bin/env bash
# (The certificate and updater key can also be set without this script; notarization then needs
#  APPLE_ID and APPLE_APP_PASSWORD: gh secret set APPLE_ID; gh secret set APPLE_APP_PASSWORD)
# Stores the secrets the release workflow needs in the GitHub repository (run once, yourself):
# - the Developer ID certificate as .p12 (Keychain Access → My Certificates → right-click →
#   Export) and its password
# - the App Store Connect API key for notarization (.p8, key id, issuer id;
#   App Store Connect → Users and Access → Integrations → App Store Connect API)
# - the updater signing key from ~/.tauri/potteryribs-updater.key
# Values go straight from here to GitHub (encrypted there); nothing is printed.
set -euo pipefail
REPO="${REPO:-larsvegas0815/PotteryRibs}"
KEY="$HOME/.tauri/potteryribs-updater.key"

read -r -p "Developer ID certificate (.p12) path: " P12
read -r -s -p "Password of the .p12: " P12PASS; echo
read -r -p "App Store Connect API key (.p8) path: " P8
read -r -p "API key ID: " KEYID
read -r -p "Issuer ID: " ISSUER
P12="${P12/#\~/$HOME}"; P8="${P8/#\~/$HOME}"
for f in "$P12" "$P8" "$KEY"; do [ -f "$f" ] || { echo "missing: $f" >&2; exit 1; }; done

base64 -i "$P12" | gh secret set MACOS_CERT_P12_BASE64 --repo "$REPO"
printf '%s' "$P12PASS" | gh secret set MACOS_CERT_PASSWORD --repo "$REPO"
base64 -i "$P8" | gh secret set ASC_API_KEY_P8_BASE64 --repo "$REPO"
printf '%s' "$KEYID" | gh secret set ASC_API_KEY_ID --repo "$REPO"
printf '%s' "$ISSUER" | gh secret set ASC_ISSUER_ID --repo "$REPO"
gh secret set TAURI_SIGNING_PRIVATE_KEY --repo "$REPO" < "$KEY"
gh secret list --repo "$REPO"
