#!/usr/bin/env bash
# Usage: emulator-ensure.sh [avd-name] [--serial id] [--timeout seconds]
set -euo pipefail
exec python3 "$(cd "$(dirname "$0")" && pwd)/emulator-ensure.py" "$@"
