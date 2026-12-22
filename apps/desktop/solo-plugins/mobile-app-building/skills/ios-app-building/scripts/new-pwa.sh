#!/usr/bin/env bash
# new-pwa.sh <empty-directory> <name> [#RRGGBB]; use only for an explicit PWA request.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
exec python3 "$SCRIPT_DIR/optional.py" new-pwa -- "$@"
