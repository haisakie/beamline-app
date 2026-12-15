#!/bin/sh
# Puts the newest uBlock Origin (Firefox build, from its official GitHub
# releases) inside the app, where GeckoView loads it as a built-in extension.
set -e
DEST="$(dirname "$0")/../app/src/main/assets/ublock"
API="https://api.github.com/repos/gorhill/uBlock/releases/latest"
AUTH=""
[ -n "$GH_TOKEN" ] && AUTH="Authorization: Bearer $GH_TOKEN"
URL=$(curl -fsSL -H "$AUTH" "$API" | jq -r '[.assets[] | select(.name | test("firefox.*\\.xpi$"))][0].browser_download_url')
[ -n "$URL" ] && [ "$URL" != "null" ] || { echo "Couldn't find the uBlock Origin Firefox build"; exit 1; }
echo "uBlock Origin: $URL"
TMP=$(mktemp -d)
curl -fsSL "$URL" -o "$TMP/ublock.xpi"
rm -rf "$DEST" && mkdir -p "$DEST"
unzip -q "$TMP/ublock.xpi" -d "$DEST"
rm -rf "$DEST/META-INF"
grep -q 'uBlock0@raymondhill.net' "$DEST/manifest.json"
echo "uBlock Origin ready"
