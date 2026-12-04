#!/usr/bin/env bash
# Install a local Tesseract OCR binary without root.
#
# Downloads the Debian packages and extracts them under tools/tesseract, so the
# app can OCR scanned textbooks on a machine with no sudo. Re-running replaces
# the local copy.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEST="$ROOT/tools/tesseract"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

if ! command -v apt-get >/dev/null 2>&1 || ! command -v dpkg-deb >/dev/null 2>&1; then
  echo "This installer needs apt-get and dpkg-deb (Debian/Ubuntu)." >&2
  exit 1
fi

mkdir -p "$TMP/debs" "$TMP/extract" "$DEST"
cd "$TMP/debs"
echo "Downloading Tesseract packages…"
apt-get download tesseract-ocr tesseract-ocr-eng libtesseract5 libleptonica6

for deb in ./*.deb; do
  dpkg-deb -x "$deb" "$TMP/extract"
done

rm -rf "$DEST/bin" "$DEST/lib" "$DEST/share"
mkdir -p "$DEST/bin" "$DEST/lib" "$DEST/share"
cp -a "$TMP/extract/usr/bin/." "$DEST/bin/"
cp -a "$TMP/extract/usr/lib/x86_64-linux-gnu/." "$DEST/lib/"
cp -a "$TMP/extract/usr/share/tesseract-ocr/." "$DEST/share/tesseract-ocr/"

TESSDATA="$(find "$DEST/share/tesseract-ocr" -type f -name eng.traineddata -printf '%h\n' | head -1)"
if [ -z "$TESSDATA" ]; then
  echo "eng.traineddata was not found after extraction." >&2
  exit 1
fi

echo "Installed under $DEST"
LD_LIBRARY_PATH="$DEST/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}" \
TESSDATA_PREFIX="$TESSDATA" \
"$DEST/bin/tesseract" --version | head -2
