#!/usr/bin/env bash
# Usage: env-check.sh [native|twa|device] [--project <existing-project>]; no device or network mutation.
set -euo pipefail
exec python3 "$(cd "$(dirname "$0")" && pwd)/env-check.py" "$@"
