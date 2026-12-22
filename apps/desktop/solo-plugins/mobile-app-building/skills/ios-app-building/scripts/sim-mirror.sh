#!/usr/bin/env bash
# sim-mirror.sh — serve-sim simulator mirror launcher (start/stop/status).
# Mirrors a booted iOS Simulator into the browser (MJPEG 60fps + WebSocket control).
#
# Usage:
#   bash sim-mirror.sh start <UDID> [--port 3200]
#   bash sim-mirror.sh stop <UDID>
#   bash sim-mirror.sh status <UDID>
#
# Discipline:
# - Pinned dependency serve-sim@0.1.46. macOS; architecture/runtime support depends on the selected Xcode.
# - Session state and logs in a private user state directory.
# - stop kills ONLY the pid recorded for that UDID after verifying the process
#   command line still matches serve-sim + same UDID. Never pkill by name.
# - Requires DEVELOPER_DIR pointing at Xcode (xcrun simctl must resolve).
set -euo pipefail
umask 077

SERVE_SIM_VERSION="0.1.46"
CMD="${1:-}"; UDID="${2:-}"
[ -n "$CMD" ] && [ -n "$UDID" ] || { echo "usage: sim-mirror.sh start|stop|status <UDID> [--port N]" >&2; exit 2; }
printf '%s' "$UDID" | grep -qE '^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$' || { echo "MIRROR_FAIL invalid UDID format: $UDID" >&2; exit 2; }

SCRIPT_DIR="$(cd -- "$(dirname -- "$0")" && pwd)"

STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/sim-mirror"
if [ -L "$STATE_DIR" ]; then
  echo "MIRROR_FAIL state directory must not be a symlink: $STATE_DIR" >&2
  exit 2
fi
mkdir -p -- "$STATE_DIR"
chmod 700 "$STATE_DIR"
STATE="$STATE_DIR/${UDID}.json"
LOG="$STATE_DIR/${UDID}.log"

port_alive() { curl -s -o /dev/null --max-time 2 -w '%{http_code}' "http://localhost:$1/" 2>/dev/null | grep -q 200; }
pid_matches() { ps -p "$1" -o command= 2>/dev/null | grep -q "serve-sim.*$2"; }
state_field() { python3 -c '
import json,sys
try: print(json.load(open(sys.argv[1]))[sys.argv[2]])
except SystemExit: raise
except BaseException: sys.exit(3)' "$STATE" "$1"; }

case "$CMD" in
  start)
    DEVELOPER_DIR="$(python3 -c 'import sys; sys.path.insert(0, sys.argv[1]); from ios_tools import xcode_env; print(xcode_env()["DEVELOPER_DIR"])' "$SCRIPT_DIR")"
    export DEVELOPER_DIR
    PORT=3200
    [ "${3:-}" = "--port" ] && PORT="${4:-3200}"
    if [ -f "$STATE" ]; then
      OLD_PID=$(state_field pid 2>/dev/null || echo "")
      if [ -n "$OLD_PID" ] && pid_matches "$OLD_PID" "$UDID"; then
        echo "MIRROR_ALREADY_RUNNING udid=$UDID url=http://localhost:$(state_field port)"
        exit 0
      fi
      rm -f "$STATE"
    fi
    if ! command -v lsof >/dev/null 2>&1; then
      echo "MIRROR_FAIL lsof is required to identify the listener process; mirror not started" >&2
      exit 1
    fi
    if lsof -tiTCP:"$PORT" -sTCP:LISTEN >/dev/null 2>&1; then
      echo "MIRROR_FAIL port $PORT is already occupied; no mirror started" >&2
      exit 1
    fi
    nohup npx -y "serve-sim@${SERVE_SIM_VERSION}" "$UDID" --port "$PORT" >"$LOG" 2>&1 &
    PID=$!
    for i in $(seq 1 30); do port_alive "$PORT" && break; sleep 1; done
    if ! port_alive "$PORT"; then
      echo "MIRROR_FAIL mirror service did not come up within 30s; log $LOG:" >&2
      tail -5 "$LOG" >&2
      kill "$PID" 2>/dev/null || true
      exit 1
    fi
    LISTENER_PID=$(lsof -tiTCP:"$PORT" -sTCP:LISTEN 2>/dev/null | sort -u || true)
    if [ -z "$LISTENER_PID" ] || [[ "$LISTENER_PID" == *$'\n'* ]] || ! pid_matches "$LISTENER_PID" "$UDID"; then
      echo "MIRROR_FAIL port $PORT is listening but the process is not this UDID's serve-sim (the port may be taken); not started; log $LOG" >&2
      kill "$PID" 2>/dev/null || true
      exit 1
    fi
    python3 -c "import json,time,sys;json.dump({'pid':int(sys.argv[1]),'port':int(sys.argv[2]),'udid':sys.argv[3],'started_at':int(time.time())},open(sys.argv[4],'w'))" "$LISTENER_PID" "$PORT" "$UDID" "$STATE"
    echo "MIRROR_OK udid=$UDID url=http://localhost:$PORT pid=$LISTENER_PID"
    echo "Tip: open the URL in a browser to watch/interact live; when done verifying, be sure to run bash $0 stop $UDID to clean up."
    ;;
  stop)
    [ -f "$STATE" ] || { echo "MIRROR_NOT_RUNNING udid=$UDID"; exit 0; }
    if ! PID=$(state_field pid); then
      rm -f "$STATE"
      echo "MIRROR_STOPPED udid=${UDID}（状态文件损坏，已移除）"
      exit 0
    fi
    if pid_matches "$PID" "$UDID"; then
      kill "$PID" 2>/dev/null || true
      echo "MIRROR_STOPPED udid=$UDID pid=$PID"
    else
      echo "MIRROR_STOP_SKIP pid=$PID no longer belongs to this UDID's serve-sim (no unscoped cleanup; not killed)"
    fi
    rm -f "$STATE"
    ;;
  status)
    if [ -f "$STATE" ]; then
      if ! PID=$(state_field pid) || ! PORT=$(state_field port); then
        echo "MIRROR_STALE udid=${UDID}（状态文件损坏，可 bash $0 stop ${UDID} 清理）"
        exit 0
      fi
      if pid_matches "$PID" "$UDID" && port_alive "$PORT"; then
        echo "MIRROR_RUNNING udid=$UDID url=http://localhost:$PORT pid=$PID"
      else
        echo "MIRROR_STALE udid=${UDID} (state file exists but the process/port is dead; run bash $0 stop ${UDID} to clean up)"
      fi
    else
      echo "MIRROR_NOT_RUNNING udid=$UDID"
    fi
    ;;
  *) echo "unknown command: $CMD" >&2; exit 2 ;;
esac
