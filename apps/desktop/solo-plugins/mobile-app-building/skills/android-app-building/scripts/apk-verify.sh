#!/usr/bin/env bash
# Usage: apk-verify.sh <apk> <package> <screenshot-prefix> [--serial id]
set -euo pipefail
exec python3 "$(cd "$(dirname "$0")" && pwd)/apk-verify.py" "$@"
