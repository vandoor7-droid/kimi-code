#!/usr/bin/env bash
# Usage: native-build.sh <project> [screenshot-prefix] [--verify] [--browser-preview] [--serial id] [--offline]
# Default is build only. An explicit prefix retains the old build+verify interface.
set -euo pipefail
exec python3 "$(cd "$(dirname "$0")" && pwd)/native-build.py" "$@"
