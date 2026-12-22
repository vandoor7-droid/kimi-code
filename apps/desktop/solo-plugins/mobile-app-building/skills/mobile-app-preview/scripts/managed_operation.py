"""Cooperative cancellation for a native fallback and its startup helper."""

import _thread
import os
import signal
import subprocess
import sys
import threading
import time

_cancelled = threading.Event()
_watching = False


def cancellation_active():
    return _watching


def check_cancelled():
    if _cancelled.is_set():
        raise KeyboardInterrupt("Native operation cancelled")


def watch_parent():
    global _watching
    if _watching:
        return
    _watching = True

    def cancel(signum=None, frame=None):
        _cancelled.set()
        raise KeyboardInterrupt("Native operation cancelled")

    signal.signal(signal.SIGTERM, cancel)

    def watch():
        # Raw descriptor I/O avoids holding Python's buffered-stdin lock
        # while the interpreter exits after a successful handoff.
        while os.read(sys.stdin.fileno(), 4096):
            pass
        _cancelled.set()
        if os.name == "nt":
            _thread.interrupt_main()
        else:
            os.kill(os.getpid(), signal.SIGINT)

    threading.Thread(target=watch, daemon=True).start()


def run_child(args, *, timeout, parent_pipe=False, **kwargs):
    """Wait in bounded slices; let a cooperative child clean its own emulator."""
    check_cancelled()
    capture = kwargs.pop("capture_output", False)
    check = kwargs.pop("check", False)
    if capture:
        kwargs.update(stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if parent_pipe:
        kwargs["stdin"] = subprocess.PIPE
    child = subprocess.Popen(args, **kwargs)
    deadline = time.monotonic() + timeout
    try:
        while True:
            check_cancelled()
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise subprocess.TimeoutExpired(args, timeout)
            try:
                out, err = (
                    child.communicate(timeout=min(0.2, remaining))
                    if not parent_pipe
                    else _communicate_owned(child, min(0.2, remaining))
                )
                break
            except subprocess.TimeoutExpired:
                continue
    except BaseException as error:
        # EOF is an explicit cancel request. Do not SIGKILL emulator-ensure
        # before its ProcessTree cleanup has had a chance to finish.
        if parent_pipe:
            child.stdin.close()
            child.stdin = None
        elif child.poll() is None:
            child.terminate()
        try:
            out, err = child.communicate(timeout=20 if parent_pipe else 5)
        except subprocess.TimeoutExpired:
            child.kill()
            out, err = child.communicate()
        if isinstance(error, subprocess.TimeoutExpired):
            error.output, error.stderr = out, err
        raise
    if parent_pipe and child.stdin:
        child.stdin.close()
    result = subprocess.CompletedProcess(args, child.returncode, out, err)
    if check:
        result.check_returncode()
    return result


def _communicate_owned(child, timeout):
    # communicate() normally closes stdin immediately; this pipe is the
    # parent's lifetime lease, so hold it until cancellation or child exit.
    pipe = child.stdin
    child.stdin = None
    try:
        return child.communicate(timeout=timeout)
    finally:
        child.stdin = pipe
