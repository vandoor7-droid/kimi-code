#!/usr/bin/env bash
# twa-build.sh <twa-dir> - build the signed APK + AAB; KEYSTORE_PASS must be set explicitly.
set -eu
TWA_DIR="${1:?usage: twa-build.sh <twa-dir>}"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
TWA_DIR="$(cd "$TWA_DIR" && pwd)"
[ -f "$TWA_DIR/twa-manifest.json" ] || { echo "ERROR: twa-manifest.json missing" >&2; exit 1; }
command -v expect >/dev/null 2>&1 || { echo "ERROR: expect is not installed" >&2; exit 1; }
: "${KEYSTORE_PASS:?KEYSTORE_PASS must be set explicitly (same as at init time)}"
export TWA_DIR KEYSTORE_PASS
# Refuse unexpected paths before the backup cleanup can remove anything.
for name in app-release-signed.apk app-release-bundle.aab; do
  if [ -L "$TWA_DIR/$name" ] || { [ -e "$TWA_DIR/$name" ] && [ ! -f "$TWA_DIR/$name" ]; }; then
    echo "ERROR: artifact path is not a regular file: $TWA_DIR/$name" >&2; exit 1
  fi
done
# Move old deliverables aside so only outputs from this run can pass. Restore on failure.
BACKUP=$(mktemp -d "$TWA_DIR/.twa-build-backup.XXXXXX")
SUCCESS=0
cleanup() {
  if [ "$SUCCESS" != 1 ]; then
    for name in app-release-signed.apk app-release-bundle.aab; do
      if [ -f "$BACKUP/$name" ]; then mv -f "$BACKUP/$name" "$TWA_DIR/$name"; fi
    done
  fi
  rm -rf "$BACKUP"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
for name in app-release-signed.apk app-release-bundle.aab; do
  if [ -e "$TWA_DIR/$name" ]; then mv "$TWA_DIR/$name" "$BACKUP/$name"; fi
done
echo "building (the first build may take a few minutes)..."
python3 "$SCRIPT_DIR/twa-run.py" build "$TWA_DIR"
APK="$TWA_DIR/app-release-signed.apk"
AAB="$TWA_DIR/app-release-bundle.aab"
[ -s "$APK" ] && [ -s "$AAB" ] || { echo "ERROR: this run did not produce complete non-empty APK/AAB, see twa-build.log" >&2; exit 1; }
PKG=$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["packageId"])' "$TWA_DIR/twa-manifest.json")
SUCCESS=1
printf 'BUILD OK\nAPK: %s\nAAB: %s\npackageId: %s\n' "$APK" "$AAB" "$PKG"
