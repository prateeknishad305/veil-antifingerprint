#!/usr/bin/env bash
# Build loadable / uploadable bundles.
#
#   ./scripts/build.sh          -> dist/chrome, dist/firefox (unpacked) + zips
#
# The unpacked folders are what you load in chrome://extensions (Developer
# mode -> Load unpacked) or about:debugging (Load Temporary Add-on).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIST="$ROOT/dist"
VERSION="$(node -e "console.log(require('$ROOT/manifest.chrome.json').version)")"

rm -rf "$DIST"
mkdir -p "$DIST"

copy_common() {
  local target="$1"
  mkdir -p "$target"
  cp -R "$ROOT/src" "$target/src"
  cp -R "$ROOT/icons" "$target/icons"
  cp -R "$ROOT/test" "$target/test"
  cp "$ROOT/README.md" "$target/README.md"
  # the bundled README cannot carry its own checksum
  python3 "$ROOT/scripts/bundle-readme.py" "$target/README.md"
}

for browser in chrome firefox; do
  out="$DIST/$browser"
  mkdir -p "$out"
  cp "$ROOT/manifest.$browser.json" "$out/manifest.json"
  copy_common "$out"
  (cd "$out" && zip -qr "$DIST/veil-$browser-$VERSION.zip" .)
done

echo "Built:"
ls -1 "$DIST"
echo
echo "Load unpacked:  $DIST/chrome   (or $DIST/firefox)"
echo "Upload zips:    $DIST/veil-chrome-$VERSION.zip / veil-firefox-$VERSION.zip"
