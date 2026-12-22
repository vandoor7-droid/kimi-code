#!/usr/bin/env bash
# Compatibility entry point for existing callers; setup.mjs owns the install flow.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
command -v node >/dev/null || { echo 'SETUP_FAIL Node.js 18+ is required' >&2; exit 1; }
exec node "$SCRIPT_DIR/setup.mjs" "$@"
