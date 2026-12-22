#!/usr/bin/env bash
# twa-init.sh <manifest-url> <twa-dir> - non-interactive bubblewrap init.
# Outputs: <twa-dir>/twa-manifest.json + android.keystore + the Android project.
# Environment: KEYSTORE_PASS (must be set explicitly), ORG_* (certificate DN fields).
set -eu
umask 077
MANIFEST_URL="${1:?usage: twa-init.sh <manifest-url> <twa-dir>}"
TWA_DIR="${2:?usage: twa-init.sh <manifest-url> <twa-dir>}"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
BW_CONFIG="$HOME/.bubblewrap/config.json"
: "${KEYSTORE_PASS:?KEYSTORE_PASS must be set explicitly (at least 6 characters)}"
python3 - "$TWA_DIR" <<'PYDIR'
from pathlib import Path
import sys
root = Path(sys.argv[1])
if root.exists() and (not root.is_dir() or any(root.iterdir())):
    sys.exit('ERROR: target directory is non-empty or not a directory; refusing to overwrite an existing project or signing key')
PYDIR

command -v bubblewrap >/dev/null 2>&1 || { echo "ERROR: bubblewrap is not installed (run env-check.sh first)" >&2; exit 1; }
command -v expect >/dev/null 2>&1 || { echo "ERROR: expect is not installed" >&2; exit 1; }

# bubblewrap needs the JDK/SDK paths; write a config file only if none exists and both env vars are set
if [ ! -f "$BW_CONFIG" ]; then
  if [ -n "${JAVA_HOME:-}" ] && [ -n "${ANDROID_HOME:-}" ]; then
    mkdir -p "$HOME/.bubblewrap"
    # jdkPath points to the level containing Contents/Home (macOS) or the JDK root (Linux)
    JDK_PATH="$JAVA_HOME"
    case "$JAVA_HOME" in */Contents/Home) JDK_PATH="${JAVA_HOME%/Contents/Home}";; esac
    python3 - "$BW_CONFIG" "$JDK_PATH" "$ANDROID_HOME" <<'PYJSON'
import json, sys
with open(sys.argv[1], "x") as f:
    json.dump({"jdkPath": sys.argv[2], "androidSdkPath": sys.argv[3]}, f)
PYJSON
    echo "wrote $BW_CONFIG (jdkPath=$JDK_PATH, androidSdkPath=$ANDROID_HOME)"
  else
    echo "ERROR: $BW_CONFIG does not exist and JAVA_HOME/ANDROID_HOME are not set." >&2
    echo "Install the toolchain per references/toolchain-setup.md, or set both environment variables and retry." >&2
    exit 1
  fi
fi

mkdir -p "$TWA_DIR"
TWA_DIR="$(cd "$TWA_DIR" && pwd)"

if [ -f "$TWA_DIR/twa-manifest.json" ]; then
  echo "ERROR: $TWA_DIR already has a twa-manifest.json. Use an empty directory, or back up and remove the old project first." >&2
  exit 1
fi

export MANIFEST_URL="$MANIFEST_URL" TWA_DIR="$TWA_DIR"
export KEYSTORE_PASS
export ORG_CN="${ORG_CN:-TWA App}" ORG_OU="${ORG_OU:-TWA}" ORG_O="${ORG_O:-TWA}"
export ORG_C="${ORG_C:-CN}"

python3 "$SCRIPT_DIR/twa-run.py" init "$TWA_DIR"

if [ ! -f "$TWA_DIR/twa-manifest.json" ]; then
  echo "ERROR: init finished without generating twa-manifest.json, log: $TWA_DIR/twa-init.log" >&2
  exit 1
fi

PKG=$(python3 - "$TWA_DIR" <<'PYJSON'
import json, pathlib, sys
root = pathlib.Path(sys.argv[1])
manifest = json.loads((root / 'twa-manifest.json').read_text())
key = pathlib.Path(manifest['signingKey']['path'])
if not key.is_absolute():
    key = root / key
if not key.is_file() or not key.stat().st_size or not (root / 'gradlew').is_file():
    sys.exit('ERROR: init did not produce a complete project and keystore')
print(manifest['packageId'])
PYJSON
)
echo "---"
echo "INIT OK"
echo "packageId: $PKG"
echo "keystore: path and alias are in the signingKey section of $TWA_DIR/twa-manifest.json; keep the key and password safe yourself"
echo "next: bash scripts/make-assetlinks.sh $TWA_DIR <pwa-dir> && bash scripts/twa-build.sh $TWA_DIR"
