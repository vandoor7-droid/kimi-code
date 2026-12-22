#!/usr/bin/env bash
# Compatibility wrapper for existing macOS callers. Use open-ide.mjs on Windows.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec node "$SCRIPT_DIR/open-ide.mjs" "$@"
