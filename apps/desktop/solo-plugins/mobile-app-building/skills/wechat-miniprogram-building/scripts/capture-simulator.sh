#!/usr/bin/env bash
# Usage: bash capture-simulator.sh <output.png> <project-dir>
# Fail closed: never capture an unrelated window or the whole desktop.
set -euo pipefail
if [ "${1:-}" = --help ] || [ "${1:-}" = -h ]; then
  echo 'usage: bash capture-simulator.sh <output.png> <project-dir>'
  exit 0
fi
OUT="${1:?usage: bash capture-simulator.sh <output.png> <project-dir>}"
PROJECT_DIR="${2:?project-dir is required}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
[ "${MINIPROGRAM_HOST:-auto}" != web ] || { echo 'CAPTURE_FAIL: the web host cannot access a local IDE'; exit 1; }
[ "$(uname -s)" = Darwin ] || { echo 'CAPTURE_FAIL: this script supports macOS only'; exit 1; }
command -v swift >/dev/null || { echo 'CAPTURE_FAIL: the Swift window enumeration tool is missing'; exit 1; }
PROJECT_NAME="$(node -e '
try {
  const fs = require("node:fs");
  const path = require("node:path");
  const p = require(process.argv[1]).projectInfo(process.argv[2]);
  const privateConfig = path.join(p.root, "project.private.config.json");
  const override = fs.existsSync(privateConfig)
    ? JSON.parse(fs.readFileSync(privateConfig, "utf8")).projectname
    : undefined;
  const name = override === undefined ? p.config.projectname : override;
  if (typeof name !== "string" || !name.trim()) {
    throw new Error("effective projectname must be a non-empty string; check project.config.json and project.private.config.json");
  }
  console.log(name.trim());
} catch (e) {
  console.error("CAPTURE_FAIL: " + e.message);
  process.exit(1);
}' "$SCRIPT_DIR/common.js" "$PROJECT_DIR")"
OUT="$(node -e 'const c=require(process.argv[1]);console.log(c.outputPath(process.argv[2],c.projectInfo(process.argv[3]).root))' "$SCRIPT_DIR/common.js" "$OUT" "$PROJECT_DIR")"
if WIN_ID="$(swift - "$PROJECT_NAME" <<'SWIFT'
import CoreGraphics
import Foundation
let want = CommandLine.arguments[1]
if #available(macOS 10.15, *) {
    guard CGPreflightScreenCaptureAccess() else { exit(21) }
}
guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] else { exit(22) }
var matches: [Int] = []
for w in list {
    let owner = w[kCGWindowOwnerName as String] as? String ?? ""
    let name = w[kCGWindowName as String] as? String ?? ""
    let layer = w[kCGWindowLayer as String] as? Int ?? -1
    if layer == 0 && (owner.contains("\u{5fae}\u{4fe1}\u{5f00}\u{53d1}\u{8005}\u{5de5}\u{5177}") || owner.lowercased().contains("wechat")) && (name == want || name.hasPrefix(want + " - ")) {
        if let id = w[kCGWindowNumber as String] as? Int { matches.append(id) }
    }
}
guard !matches.isEmpty else { exit(23) }
guard matches.count == 1 else { exit(24) }
print(matches[0])
SWIFT
)"; then
  :
else
  CAPTURE_STATUS=$?
  case "$CAPTURE_STATUS" in
    21) echo 'CAPTURE_FAIL SCREEN_RECORDING_PERMISSION_REQUIRED: screen recording access is unavailable; allow the current host in system settings before retrying.' ;;
    22) echo 'CAPTURE_FAIL WINDOW_ENUMERATION_FAILED: the system did not return a window list.' ;;
    23) echo 'CAPTURE_FAIL PROJECT_WINDOW_NOT_FOUND: no visible window matched this project; verify the selected project is open and not minimized.' ;;
    24) echo 'CAPTURE_FAIL PROJECT_WINDOW_AMBIGUOUS: multiple visible windows matched this project; identify the intended window before retrying.' ;;
    *) echo "CAPTURE_FAIL WINDOW_ENUMERATOR_FAILED: Swift window inspection failed (exit $CAPTURE_STATUS)." ;;
  esac
  exit 1
fi
case "$WIN_ID" in ''|*[!0-9]*|0) echo 'CAPTURE_FAIL: invalid window ID'; exit 1 ;; esac
if ! screencapture -x -l "$WIN_ID" "$OUT"; then
  rm -f "$OUT"
  echo 'CAPTURE_FAIL: screenshot failed'; exit 1
fi
[ -s "$OUT" ] || { echo 'CAPTURE_FAIL: screenshot is empty'; exit 1; }
echo "CAPTURE_OK ${OUT}; inspect the image to confirm rendering — interaction is not verified."
