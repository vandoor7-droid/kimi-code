#!/usr/bin/env bash
# appetize-upload.sh <apk-path> [note] - upload an APK to appetize.io and print a shareable
# browser-run link.
#
# Credentials: requires a user-authorized account and an API token.
#   export APPETIZE_API_TOKEN=<token>
#   or write it to ~/.config/android-app-building/appetize.env (content: APPETIZE_API_TOKEN=...)
#   How to get one: https://appetize.io sign up (email+password / GitHub / Google)
#   -> Organization -> API Token (requires org admin)
#
# API reference:
# https://docs.appetize.io/rest-api/v1/direct-file-uploads
# Runs default to in-account only; set APPETIZE_RUN_PERMISSION=public for authorized public sharing.
set -euo pipefail
APK="${1:?usage: appetize-upload.sh <apk-path> [note]}"
NOTE="${2:-}"
CONF="$HOME/.config/android-app-building/appetize.env"

[ -f "$APK" ] || { echo "ERROR: APK does not exist: $APK" >&2; exit 1; }
case "$APK" in *.apk) ;; *) echo "ERROR: only .apk accepted (on appetize's Android side, APK is the runnable one of APK/AAB)" >&2; exit 1;; esac

# --- token resolution ---------------------------------------------------------
TOKEN="${APPETIZE_API_TOKEN:-}"
if [ -z "$TOKEN" ] && [ -f "$CONF" ]; then
  TOKEN=$(python3 - "$CONF" <<'PYTOKEN'
import pathlib, shlex, sys
for line in pathlib.Path(sys.argv[1]).read_text().splitlines():
    parts = shlex.split(line, comments=True)
    if parts and parts[0] == 'export':
        parts = parts[1:]
    if len(parts) == 1 and parts[0].startswith('APPETIZE_API_TOKEN='):
        print(parts[0].split('=', 1)[1])
        break
PYTOKEN
)
fi
if [ -z "$TOKEN" ]; then
  cat >&2 <<'EOF'
ERROR: missing Appetize API token. A user-authorized account and credentials are required:
  1. Open https://appetize.io and log in or sign up; quota and permissions follow your account
  2. After login, go to Organization -> API Token to generate a token (requires org admin)
  3. Provide it in either way:
     export APPETIZE_API_TOKEN=<token>
     or echo 'APPETIZE_API_TOKEN=<token>' > ~/.config/android-app-building/appetize.env
  Then re-run this command.
EOF
  exit 2
fi

# --- upload -------------------------------------------------------------------
RUN_PERMISSION="${APPETIZE_RUN_PERMISSION:-authenticated}"
case "$RUN_PERMISSION" in authenticated|public) ;; *) echo "ERROR: APPETIZE_RUN_PERMISSION accepts only authenticated or public" >&2; exit 1;; esac
echo "uploading $APK -> appetize.io (run=$RUN_PERMISSION) ..."
case "$TOKEN" in *$'\n'*|*$'\r'*) echo "ERROR: token must not contain newlines" >&2; exit 2;; esac
RESP=$(mktemp "${TMPDIR:-/tmp}/appetize-resp.XXXXXX")
trap 'rm -f "$RESP"' EXIT
# Quote the multipart file path for curl; notes must remain literal form values.
FORM_APK=$(python3 -c 'import os,sys;print(os.path.abspath(sys.argv[1]).replace(chr(92), chr(92)*2).replace(chr(34), chr(92)+chr(34)))' "$APK")
FORM_ARGS=(-F "file=@\"${FORM_APK}\"" --form-string "platform=android" --form-string "appPermissions.run=$RUN_PERMISSION")
if [ -n "$NOTE" ]; then FORM_ARGS+=(--form-string "note=$NOTE"); fi
HTTP=$(printf 'X-API-KEY: %s\n' "$TOKEN" | curl -s -o "$RESP" -w "%{http_code}" --max-time 300 \
  -X POST "https://api.appetize.io/v1/apps" -H @- "${FORM_ARGS[@]}") || { echo "ERROR: network request failed" >&2; rm -f "$RESP"; exit 3; }

BODY=$(cat "$RESP"); rm -f "$RESP"

if [ "$HTTP" = "401" ]; then
  echo "ERROR: invalid token (401 Invalid API token). Regenerate one at Organization -> API Token and retry." >&2
  exit 2
fi
if [ "$HTTP" != "200" ]; then
  echo "ERROR: upload failed http=${HTTP}; the server response, which may contain sensitive data, was not printed" >&2
  exit 3
fi

KEY=$(printf '%s' "$BODY" | python3 -c 'import json,re,sys; key=json.load(sys.stdin).get("publicKey", ""); sys.exit(1) if not isinstance(key,str) or not re.fullmatch(r"[A-Za-z0-9_-]+", key) else print(key)' 2>/dev/null) || {
  echo "ERROR: upload response is not JSON with a valid publicKey; the raw response was not printed" >&2; exit 3;
}

APP_PAGE="https://appetize.io/app/${KEY}"
EMBED="https://appetize.io/embed/${KEY}"
CHECK=$(curl -s -o /dev/null -w "%{http_code}" --max-time 30 "$APP_PAGE" || echo "000")

echo "---"
echo "UPLOAD OK"
echo "publicKey: $KEY"
echo "APP_PAGE=$APP_PAGE  (run=$RUN_PERMISSION, page http=$CHECK)"
echo "EMBED=$EMBED  (for iframe embedding; params like ?device=pixel7&osVersion=14.0 available, see the official Query Params Reference)"
echo "Upload success does not mean the cloud run is verified; open the page, launch the app, and check the actual content."
echo "authenticated runs in-account only; public allows anyone with the link to run. Quota and session limits follow the account."
echo "To update the same app, use POST /v1/apps/${KEY} (update is not implemented by this script)."
