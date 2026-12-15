#!/bin/sh
# Puts Watch Together (the same page the PC app uses) and PeerJS inside the
# phone app's built-in extension.
set -e
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DEST="$ROOT/android/app/src/main/assets/finder/watch"
rm -rf "$DEST" && mkdir -p "$DEST"
cp "$ROOT/pc/src/renderer/watch/"* "$DEST/"
cp "$ROOT/pc/src/renderer/assets/DMSans.ttf" "$DEST/"
TMP=$(mktemp -d)
(cd "$TMP" && npm pack peerjs@^1.5.4 --silent >/dev/null && tar -xzf peerjs-*.tgz)
cp "$TMP/package/dist/peerjs.min.js" "$DEST/"
echo "Watch Together ready: $(ls "$DEST" | tr '\n' ' ')"
