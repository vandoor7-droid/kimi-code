#!/usr/bin/env bash
# Private JSON state; never evaluate a state file as shell code.
set -eu
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
exec python3 "$SCRIPT_DIR/tunnel.py" start "${1:?usage: tunnel-start.sh <port>}"
