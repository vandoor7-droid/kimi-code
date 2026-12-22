#!/usr/bin/env bash
# Build-only by default. --run/--shot requires --udid; --browser-preview requires --run.
set -euo pipefail
exec python3 "$(cd "$(dirname "$0")" && pwd)/xcode-build.py" "$@"
