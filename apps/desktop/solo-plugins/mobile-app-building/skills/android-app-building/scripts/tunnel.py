#!/usr/bin/env python3
"""Manage only the SSH tunnel process recorded by this user, with PID reuse checks."""
import sys

if sys.platform == 'win32':
    sys.exit('TUNNEL_UNSUPPORTED_PLATFORM: this temporary SSH tunnel helper supports macOS/Linux only. Use an existing authorized HTTPS site on Windows; native Android build and verification remain available.')

import fcntl
import json
import os
import re
import signal
import subprocess
import time
from pathlib import Path

mode, raw_port = sys.argv[1:]
if not re.fullmatch(r"[0-9]{1,5}", raw_port) or not 1 <= int(raw_port) <= 65535:
    sys.exit("ERROR: port must be an integer in 1-65535")
port = str(int(raw_port))
base = Path(os.environ.get("XDG_STATE_HOME", str(Path.home() / ".local/state")))
root = base / "android-app-building/tunnels"
root.mkdir(parents=True, exist_ok=True, mode=0o700)
if root.is_symlink() or root.stat().st_uid != os.getuid():
    sys.exit("ERROR: the tunnel state directory must be owned by the current user and must not be a symlink")
os.chmod(root, 0o700)
state_path = root / (port + ".json")
log_path = root / (port + ".log")
lock_fd = os.open(root / (port + ".lock"), os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
fcntl.flock(lock_fd, fcntl.LOCK_EX)


def identity(pid):
    if not isinstance(pid, int) or pid <= 1:
        return None
    try:
        result = subprocess.run(["ps", "-ww", "-p", str(pid), "-o", "lstart=", "-o", "command="], check=False,
                                capture_output=True, text=True)
    except OSError:
        sys.exit("ERROR: cannot check the process identity; state kept and no stop signal sent")
    return result.stdout.strip() if result.returncode == 0 else None


def running(state):
    expected = state.get("identity")
    return bool(expected and identity(state.get("pid")) == expected
                and "a.pinggy.io" in expected and ("-R0:localhost:" + port) in expected)


state = {}
if state_path.exists():
    if state_path.is_symlink():
        sys.exit("ERROR: refusing a symlinked state file")
    try:
        state = json.loads(state_path.read_text())
        if not isinstance(state, dict):
            raise TypeError()
    except (TypeError, ValueError, OSError):
        sys.exit("ERROR: tunnel state is corrupted; no process was terminated")
if running(state):
    if mode == "start":
        print(f"TUNNEL_URL={state['url']}  (reusing the verified tunnel, pid={state['pid']})")
    else:
        try:
            os.kill(state['pid'], signal.SIGTERM)
        except ProcessLookupError:
            pass
        state_path.unlink(missing_ok=True)
        print(f"stopped tunnel pid={state['pid']}")
    sys.exit(0)
# A stale PID must never cause an unrelated process to be killed or a dead URL to be reused.
state_path.unlink(missing_ok=True)
if mode == "stop":
    print("no matching tunnel process; nothing else was terminated")
    sys.exit(0)
check = subprocess.run(["curl", "-s", "-o", "/dev/null", "--max-time", "3",
                        f"http://127.0.0.1:{port}/"], check=False, capture_output=True)
if check.returncode:
    sys.exit("ERROR: local HTTP service unreachable; tunnel not opened")
fd = os.open(log_path, os.O_CREAT | os.O_WRONLY | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
os.fchmod(fd, 0o600)
with os.fdopen(fd, "w") as stream:
    proc = subprocess.Popen(["ssh", "-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=accept-new",
                             "-o", "ServerAliveInterval=30", "-p", "443",
                             "-R0:localhost:" + port, "a.pinggy.io"],
                            stdin=subprocess.DEVNULL, stdout=stream, stderr=subprocess.STDOUT,
                            start_new_session=True)
started = False
try:
    for _ in range(30):
        if proc.poll() is not None:
            sys.exit(f"ERROR: tunnel process exited, log: {log_path}")
        match = re.search(r"https://[a-z0-9-]+\.free\.pinggy\.net", log_path.read_text(errors="replace"))
        if match:
            state = {"pid": proc.pid, "identity": identity(proc.pid), "url": match.group(),
                     "port": int(port), "started": int(time.time())}
            if not running(state):
                sys.exit("ERROR: cannot confirm the tunnel process identity")
            fd = os.open(state_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o600)
            with os.fdopen(fd, "w") as stream:
                json.dump(state, stream)
            started = True
            print(f"TUNNEL_URL={state['url']}\nTUNNEL_HOST={state['url'][8:]}")
            print(f"state: {state_path}  log: {log_path}  pid: {proc.pid}")
            print("note: free tunnels are temporary; after a stop or domain change the APK content is unavailable")
            break
        time.sleep(1)
    else:
        sys.exit(f"ERROR: no domain within 30s, log: {log_path}")
finally:
    if not started and proc.poll() is None:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
