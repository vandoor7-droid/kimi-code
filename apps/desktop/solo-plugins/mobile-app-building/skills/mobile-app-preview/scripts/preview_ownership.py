"""Task/device reservations and short operation leases, independent of a viewer."""

import hashlib
import json
import os
import re
import secrets
import socket
import subprocess
import time
import urllib.error
import urllib.request
from contextlib import contextmanager
from pathlib import Path
from operation_budget import remaining_timeout


class PreviewOwnershipError(ValueError):
    pass


class OperationBusyError(PreviewOwnershipError):
    """Operation cannot acquire the lock yet; device callers still fail closed."""


def _windows_process_alive_fallback(pid):
    """Query through .NET when native process-query APIs are unavailable.

    Only an explicit absent result permits stale-lock recovery. A query failure
    remains occupied; this must never turn a failed process query into a lost live lease.
    """
    if type(pid) is not int or pid <= 0:
        return True
    script = (
        "$ErrorActionPreference='Stop'; "
        "try { "
        f"$leaseProcess=[System.Diagnostics.Process]::GetProcessById({pid}); "
        "if ($leaseProcess.HasExited) { [Console]::Write('absent') } "
        "else { [Console]::Write('alive') } "
        "} catch { "
        "if ($_.Exception.InnerException -is [System.ArgumentException]) "
        "{ [Console]::Write('absent') } else { [Console]::Write('unknown') } "
        "} finally { if ($null -ne $leaseProcess) { $leaseProcess.Dispose() } }"
    )
    try:
        result = subprocess.run(
            ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', script],
            capture_output=True, text=True, timeout=remaining_timeout(5),
        )
    except (OSError, subprocess.SubprocessError):
        return True
    return result.returncode != 0 or result.stdout.strip() != 'absent'


def process_alive(pid):
    if os.name == "nt":
        # os.kill(pid, 0) can terminate a process on Windows; query its handle
        # instead. Permission failures remain ambiguous and therefore occupied.
        try:
            import ctypes
            from ctypes import wintypes
            kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        except (ImportError, OSError):
            return _windows_process_alive_fallback(pid)
        kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        kernel.OpenProcess.restype = wintypes.HANDLE
        kernel.GetExitCodeProcess.argtypes = [wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD)]
        kernel.GetExitCodeProcess.restype = wintypes.BOOL
        kernel.CloseHandle.argtypes = [wintypes.HANDLE]
        handle = kernel.OpenProcess(0x1000, False, pid)
        if not handle:
            return ctypes.get_last_error() != 87  # ERROR_INVALID_PARAMETER: no such PID
        try:
            exit_code = wintypes.DWORD()
            if not kernel.GetExitCodeProcess(handle, ctypes.byref(exit_code)):
                return True
            return exit_code.value == 259  # STILL_ACTIVE
        finally:
            kernel.CloseHandle(handle)
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        pass
    return True


def state_path(serial, platform="android"):
    root = Path(os.environ.get("KIMI_MOBILE_PREVIEW_STATE_DIR") or
                (Path(os.environ.get("XDG_STATE_HOME") or Path.home() / ".local/state") /
                 "kimi-mobile-preview"))
    key = hashlib.sha256((platform + "\0" + serial).encode()).hexdigest()[:24]
    return root / (key + ".json")


def owner_hash(owner):
    return hashlib.sha256(str(Path(owner).resolve()).encode()).hexdigest()


def active_preview(serial, platform="android"):
    """Only accept a health response identifying the recorded local session."""
    path = state_path(serial, platform)
    try:
        state = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None
    except (OSError, ValueError) as error:
        raise PreviewOwnershipError("cannot read preview ownership; retry before installing: " + str(error)) from error
    if not isinstance(state, dict):
        raise PreviewOwnershipError("invalid preview ownership state; retry before installing")
    port, token, pid = state.get("port"), state.get("token"), state.get("pid")
    if (not isinstance(port, int) or not 1 <= port <= 65535 or
            not isinstance(pid, int) or pid <= 0 or
            not isinstance(token, str) or not re.fullmatch(r"[A-Za-z0-9_-]+", token)):
        raise PreviewOwnershipError("invalid preview ownership state; retry before installing")
    if state.get("platform") != platform or state.get("device") != serial:
        raise PreviewOwnershipError("preview ownership identity does not match this device")
    # Local leases must not use a corporate proxy. Do not follow redirects to
    # another service or turn an unrelated listener into an ownership signal.
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, req, fp, code, msg, headers, newurl):
            return None
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    try:
        with opener.open(f"http://127.0.0.1:{port}/p/{token}/health", timeout=remaining_timeout(1.5)) as response:
            data = json.loads(response.read(65536))
        if (isinstance(data, dict) and data.get("pid") == pid and
                data.get("platform") == platform and data.get("device") == serial):
            return {**state, "restarting": bool(data.get("restarting"))}
    except (OSError, ValueError, urllib.error.URLError):
        pass
    # A stopped server leaves a stale state file. A living process whose health
    # cannot be checked is ambiguous, so do not overwrite its device silently.
    return {**state, "healthUnavailable": True} if process_alive(pid) else None


def android_owner_path(serial):
    return Path(str(state_path(serial)) + ".owner")


def android_runtime(adb_path, serial):
    """Absent means released; offline/failed queries remain conservatively owned.

    boot_id distinguishes a new boot using the same serial. A device that does
    not expose it stays owned until disconnection is observed or explicit release.
    Only the recorded adb executable and selected serial are used.
    """
    try:
        result = subprocess.run([adb_path, "devices"], capture_output=True, text=True,
                                timeout=remaining_timeout(10), check=True)
        if "List of devices attached" not in result.stdout:
            return "unknown", None
        attached = dict(line.split()[:2] for line in result.stdout.splitlines()[1:]
                        if len(line.split()) >= 2)
        if serial not in attached:
            return "absent", None
        if attached[serial] != "device":
            return "unknown", None
        boot = subprocess.run([adb_path, "-s", serial, "shell", "cat", "/proc/sys/kernel/random/boot_id"],
                              capture_output=True, text=True, timeout=remaining_timeout(10), check=True).stdout.strip()
        return "online", boot if re.fullmatch(r"[0-9a-fA-F-]{36}", boot) else None
    except (OSError, subprocess.SubprocessError):
        return "unknown", None


def android_device_owner(serial):
    path = android_owner_path(serial)
    try:
        record = json.loads(path.read_text())
    except FileNotFoundError:
        return None
    except (OSError, ValueError) as error:
        raise PreviewOwnershipError("cannot read persistent Android device ownership") from error
    if (not isinstance(record, dict) or record.get("device") != serial or
            not isinstance(record.get("ownerHash"), str) or
            not re.fullmatch(r"[a-f0-9]{64}", record["ownerHash"]) or
            not isinstance(record.get("adb"), str) or not Path(record["adb"]).is_absolute()):
        raise PreviewOwnershipError("invalid persistent Android device ownership")
    status, boot = android_runtime(record["adb"], serial)
    if status == "absent" or (boot and record.get("bootId") and boot != record["bootId"]):
        # Readers do not delete stale records: a concurrent claimant may already
        # have replaced one. The next writer replaces it under the device lease.
        return None
    return record


def _check_android_lease(serial, owner):
    lock = json.loads(Path(str(state_path(serial)) + ".lock").read_text())
    if lock.get("token") != os.environ.get("KIMI_MOBILE_DEVICE_LEASE") or lock.get("ownerHash") != owner_hash(owner):
        raise PreviewOwnershipError("persistent ownership requires the matching device lease")


def _write_android_owner(serial, owner, adb_path, boot):
    path = android_owner_path(serial)
    record = {"device": serial, "ownerHash": owner_hash(owner),
              "adb": str(Path(adb_path).resolve()), "bootId": boot}
    temporary = Path(str(path) + "." + secrets.token_hex(8))
    try:
        with temporary.open("x", encoding="utf-8") as stream:
            json.dump(record, stream)
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


def reserve_android_startup(serial, owner, adb_path):
    """Reserve a disconnected serial under its lease before launching a new VM."""
    assert_device_available(serial, owner)
    _check_android_lease(serial, owner)
    status, _ = android_runtime(str(Path(adb_path).resolve()), serial)
    if status != 'absent':
        raise PreviewOwnershipError('cannot start an emulator on a connected or unconfirmed serial')
    _write_android_owner(serial, owner, adb_path, None)


def claim_android_device(serial, owner, adb_path):
    """Persist the task reservation while holding this device's operation lease."""
    assert_device_available(serial, owner)
    _check_android_lease(serial, owner)
    status, boot = android_runtime(str(Path(adb_path).resolve()), serial)
    observed_boot = boot
    if status == "absent":
        raise PreviewOwnershipError("device disconnected before ownership could be recorded")
    prior = android_device_owner(serial)
    if not boot and prior and prior["ownerHash"] == owner_hash(owner):
        boot = prior.get("bootId")
    if status != "online" or not observed_boot:
        print("DEVICE_OWNER_IDENTITY_UNAVAILABLE reservation retained; disconnect or explicitly release it before another project uses this device", flush=True)
    _write_android_owner(serial, owner, adb_path, boot)


def incomplete_android_startup(serial):
    path = Path.home() / '.android-app-building/emulators' / (serial + '.json')
    try:
        record = json.loads(path.read_text())
    except FileNotFoundError:
        return None
    except (OSError, ValueError) as error:
        raise PreviewOwnershipError('cannot check emulator startup cleanup') from error
    if not isinstance(record, dict):
        raise PreviewOwnershipError('invalid emulator startup record')
    if record.get('cleanupIncomplete'):
        if (record.get('serial') != serial or not isinstance(record.get('ownerHash'), str) or
                not re.fullmatch(r'[a-f0-9]{64}', record['ownerHash']) or
                type(record.get('pid')) is not int or record['pid'] <= 0):
            raise PreviewOwnershipError('invalid incomplete emulator startup record')
        return path, record
    return None


def release_android_device(serial, owner):
    """Release a reservation, never stop a device or another project's preview."""
    with device_lease(serial, owner, allow_incomplete=True):
        _release_android_device(serial, owner)


def _release_android_device(serial, owner):
    # A failed cleanup blocks reuse, but its owner can release after confirming stop.
    incomplete = incomplete_android_startup(serial)
    if incomplete:
        path, record = incomplete
        if record['ownerHash'] != owner_hash(owner):
            raise PreviewOwnershipError('another project owns this incomplete emulator startup')
        reservation = json.loads(android_owner_path(serial).read_text())
        if process_alive(record['pid']) or android_runtime(reservation['adb'], serial)[0] != 'absent':
            raise PreviewOwnershipError('stop this emulator before releasing its incomplete startup')
        port = int(serial.removeprefix('emulator-'))
        sockets = []
        try:
            for number in (port, port + 1):
                sock = socket.socket()
                sockets.append(sock)
                sock.bind(('127.0.0.1', number))
            path.unlink()
        except OSError as error:
            raise PreviewOwnershipError('emulator ports are still occupied; startup reservation retained') from error
        finally:
            for sock in sockets:
                sock.close()
    path = android_owner_path(serial)
    try:
        record = json.loads(path.read_text())
    except FileNotFoundError:
        return
    if not isinstance(record, dict) or record.get("ownerHash") != owner_hash(owner):
        raise PreviewOwnershipError("another project owns this Android device")
    path.unlink(missing_ok=True)


def assert_device_available(serial, owner, platform="android", allow_incomplete=False):
    if platform == "android":
        if incomplete_android_startup(serial) and not allow_incomplete:
            raise PreviewOwnershipError('emulator startup cleanup is incomplete; stop the device and release it from the owning project before reuse')
        reservation = android_device_owner(serial)
        if reservation and reservation["ownerHash"] != owner_hash(owner):
            raise PreviewOwnershipError("Another project owns this Android device; choose an unused device/AVD or release its reservation from the owning project.")
    state = active_preview(serial, platform)
    if state and state.get("ownerHash") != owner_hash(owner):
        raise PreviewOwnershipError("Another preview owns this device; nothing was installed. "
                           "Choose an unused device/AVD or explicitly stop the owning project's preview.")
    if state and (state.get("restarting") or state.get("healthUnavailable")):
        raise PreviewOwnershipError("preview is restarting or its health is unavailable; retry after it recovers before installing")
    return state


def recover_stale_lease(lock):
    """Serialize rechecks so a second reclaimer cannot erase a new live lease."""
    reclaim = Path(str(lock) + ".reclaim")
    token = secrets.token_urlsafe(24)
    try:
        fd = os.open(reclaim, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError as error:
        raise OperationBusyError("device lease recovery is already in progress; retry after it completes") from error
    marker = {"pid": os.getpid(), "token": token}
    with os.fdopen(fd, "w", encoding="utf-8") as stream:
        json.dump(marker, stream)
    try:
        try:
            current = json.loads(lock.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return
        pid = current.get("pid") if isinstance(current, dict) else current
        if not isinstance(pid, int) or pid <= 0:
            raise OperationBusyError("device lease is unreadable; retry before installing")
        if process_alive(pid):
            raise OperationBusyError("another install or preview start is in progress on this device; retry after it completes")
        lock.unlink(missing_ok=True)
    finally:
        try:
            if json.loads(reclaim.read_text(encoding="utf-8")) == marker:
                reclaim.unlink()
        except (OSError, ValueError):
            pass


@contextmanager
def _operation_lease(path, owner, env_key, check):
    """Keep preview startup and installation from racing on the same device."""
    if path.parent.is_symlink():
        raise PreviewOwnershipError("preview state directory must not be a symlink")
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    lock = Path(str(path) + ".lock")
    token = secrets.token_urlsafe(24)
    lease = {"pid": os.getpid(), "ownerHash": owner_hash(owner), "token": token}
    inherited = os.environ.get(env_key) if env_key else None
    if inherited:
        try:
            prior = json.loads(lock.read_text(encoding="utf-8"))
            if (prior.get("token") == inherited and prior.get("ownerHash") == lease["ownerHash"]
                    and isinstance(prior.get("pid"), int) and prior["pid"] > 0):
                valid_parent = process_alive(prior["pid"])
            else:
                valid_parent = False
        except (OSError, ValueError, AttributeError):
            valid_parent = False
        if not valid_parent:
            raise PreviewOwnershipError("inherited device lease does not match this operation")
        check()
        yield
        return
    for attempt in range(2):
        try:
            fd = os.open(lock, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            break
        except FileExistsError:
            try:
                prior = json.loads(lock.read_text(encoding="utf-8"))
                pid = prior.get("pid") if isinstance(prior, dict) else prior
                if not isinstance(pid, int) or pid <= 0:
                    raise OperationBusyError("device lease is unreadable; retry after the current operation completes")
                if not process_alive(pid) and attempt == 0:
                    recover_stale_lease(lock)
                    continue
            except PreviewOwnershipError:
                raise
            except (OSError, ValueError) as error:
                raise OperationBusyError("cannot check device lease; retry before installing") from error
            raise OperationBusyError("another install or preview start is in progress on this device; retry after it completes")
    with os.fdopen(fd, "w", encoding="utf-8") as stream:
        json.dump(lease, stream)
    previous = os.environ.get(env_key) if env_key else None
    if env_key:
        os.environ[env_key] = token
    try:
        check()
        yield
    finally:
        if env_key:
            if previous is None:
                os.environ.pop(env_key, None)
            else:
                os.environ[env_key] = previous
        try:
            current = json.loads(lock.read_text(encoding="utf-8"))
            if current == lease:
                lock.unlink()
        except (OSError, ValueError):
            pass


@contextmanager
def device_lease(serial, owner, platform="android", allow_incomplete=False):
    with _operation_lease(state_path(serial, platform), owner, "KIMI_MOBILE_DEVICE_LEASE",
                          lambda: assert_device_available(serial, owner, platform, allow_incomplete)):
        yield


@contextmanager
def project_build_lease(project, timeout):
    """Use the same recoverable lease protocol for the whole build/install chain."""
    deadline = time.monotonic() + timeout
    announced = False
    while True:
        lease = _operation_lease(state_path(str(Path(project).resolve()), "android-build"),
                                 project, None, lambda: None)
        try:
            lease.__enter__()
            break
        except OperationBusyError as error:
            if time.monotonic() >= deadline:
                raise PreviewOwnershipError("timed out waiting for another build of this project") from error
            if not announced:
                print("BUILD_WAIT another build owns " + str(project), flush=True)
                announced = True
            time.sleep(min(0.2, max(0, deadline - time.monotonic())))
    try:
        yield
    finally:
        lease.__exit__(None, None, None)
