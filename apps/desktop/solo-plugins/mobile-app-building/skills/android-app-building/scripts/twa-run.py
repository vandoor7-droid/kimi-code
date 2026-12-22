#!/usr/bin/env python3
"""Run the expect driver with bounded time and redacted, private logs."""
import json
import os
import signal
import subprocess
import sys
from pathlib import Path

mode, directory = sys.argv[1:]
password = os.environ.get("KEYSTORE_PASS", "")
if len(password) < 6 or any(c in password for c in "\r\n"):
    sys.exit("ERROR: KEYSTORE_PASS must be set explicitly, be at least 6 characters, and contain no newlines.")
log = Path(directory) / ("twa-" + mode + ".log")
# Refuse symlinks; logs can contain private project information.
fd = os.open(log, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
os.fchmod(fd, 0o600)
env = os.environ.copy()
env["TWA_DIR"] = directory
if mode == "build":
    env["BUBBLEWRAP_KEYSTORE_PASSWORD"] = password
    env["BUBBLEWRAP_KEY_PASSWORD"] = password
proc = subprocess.Popen(["expect", str(Path(__file__).with_name("twa-" + mode + ".exp"))],
                        stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                        env=env, start_new_session=True)
try:
    output, _ = proc.communicate(timeout=1800)
except (subprocess.TimeoutExpired, KeyboardInterrupt):
    os.killpg(proc.pid, signal.SIGTERM)
    try:
        output, _ = proc.communicate(timeout=5)
    except subprocess.TimeoutExpired:
        os.killpg(proc.pid, signal.SIGKILL)
        output, _ = proc.communicate()
    output += b"\nERROR: TWA command timed out or was interrupted.\n"
    proc.returncode = 1
text = output.decode("utf-8", errors="replace")
for secret in (password, json.dumps(password)[1:-1]):
    text = text.replace(secret, "[REDACTED]")
with os.fdopen(fd, "w") as stream:
    stream.write(text)
print(text, end="")
sys.exit(proc.returncode if proc.returncode >= 0 else 1)
