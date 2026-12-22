#!/usr/bin/env bash
# Explicitly authorized upload only. Default is account-only execution.
# APPETIZE_API_TOKEN or ~/.config/ios-app-building/appetize.env supplies the token.
# Set APPETIZE_RUN_PERMISSION=public only for an authorized public share.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
exec python3 "$SCRIPT_DIR/optional.py" upload -- "$@"
