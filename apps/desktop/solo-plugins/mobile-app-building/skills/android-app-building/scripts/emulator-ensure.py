#!/usr/bin/env python3
"""Select a device unambiguously or start one AVD with a bounded deadline."""
import argparse
import json
import os
import platform
import subprocess
import socket
import sys
import time
from pathlib import Path

from android_tools import AndroidError, EMULATOR_BOOT_TIMEOUT, adb, devices, discover, host_executable, run, select_device
from process_tree import ProcessTree

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "mobile-app-preview/scripts"))
from preview_ownership import PreviewOwnershipError, assert_device_available, claim_android_device, device_lease, owner_hash, release_android_device, reserve_android_startup, state_path  # noqa: E402
from managed_operation import watch_parent, check_cancelled
from native_window import foreground_process  # noqa: E402

# Leave room for ownership-safe shutdown before a 300-second tool call expires.
DEFAULT_BOOT_TIMEOUT = min(EMULATOR_BOOT_TIMEOUT, 240)


def emulator_arguments(avd, port, window=False, legacy=False):
    args = ['-avd', avd, '-port', str(port)]
    if not window:
        args.append('-no-window')
    args += ['-no-audio', '-no-boot-anim']
    if not legacy:
        # Automated launches must not wait for an interactive crash reporter.
        # Native startup errors are still captured in the task's emulator log.
        args += ['-crash-report-mode', 'disabled']
    return args


class DeviceUnavailable(AndroidError):
    """Building and delivering an APK remains possible without a local runtime."""


def inventory(tools, owner, window=False):
    """Read-only choices; an online device is not necessarily usable by this task."""
    attached, online, running, unresolved = devices(tools), [], {}, False
    for serial, state in attached.items():
        item = {'serial': serial, 'state': state, 'selectable': False}
        if not serial.startswith('emulator-'):
            item['reason'] = 'physical-device-requires-explicit-serial'
        elif state != 'device':
            item['reason'] = 'device-state-unconfirmed'
            unresolved = True
        else:
            try:
                name = adb(tools, ['emu', 'avd', 'name'], serial=serial, timeout=5).splitlines()[0].strip()
                if not name:
                    raise AndroidError('empty AVD name')
                item['avd'] = name
                running.setdefault(name, []).append(serial)
            except (AndroidError, IndexError):
                item['reason'] = 'avd-name-unconfirmed'
                unresolved = True
                online.append(item)
                continue
            try:
                assert_device_available(serial, owner)
                item['window'] = window_type(tools, serial) if window else 'not-checked'
                if window and item['window'] == 'headless' and not owned_headless(tools, serial, name, owner):
                    item['reason'] = 'external-headless-cannot-open-window'
                else:
                    item['selectable'] = True
                    item['reason'] = 'ownership-compatible; reservation-checked-again-at-use'
            except (ValueError, AndroidError):
                item['reason'] = 'owned-by-another-task-or-unconfirmed'
        online.append(item)
    emulator = Path(tools['sdk']) / 'emulator' / host_executable('emulator') if tools.get('sdk') else None
    names = run([str(emulator), '-list-avds'], text=True).splitlines() if emulator and emulator.is_file() else []
    avds = []
    for name in filter(None, (name.strip() for name in names)):
        item = {'name': name, 'runningSerials': running.get(name, []), 'abi': avd_abi(name)}
        item['selectable'] = not item['runningSerials'] and not unresolved
        item['reason'] = 'stopped; ownership-checked-at-start' if item['selectable'] else 'running-or-inventory-incomplete'
        try:
            check_arch_compatible(name)
        except AndroidError:
            item.update(selectable=False, reason='incompatible-system-image-architecture')
        avds.append(item)
    return {'devices': online, 'avds': avds, 'complete': not unresolved,
            'scope': 'read-only; no device selected, reserved or restarted'}


def selected_device(tools, avd=None, requested=None, owner=None):
    """An AVD selector is independent of unrelated devices already online."""
    attached = devices(tools)
    requested = requested or os.environ.get("AAO_SERIAL") or os.environ.get("ANDROID_SERIAL")
    if requested:
        if requested in attached or not avd:
            serial = select_device(tools, requested)
        elif requested.startswith("emulator-") and requested[9:].isdigit():
            return None
        else:
            raise AndroidError("a missing serial can only be started with an explicit AVD and emulator port")
        if avd:
            actual = adb(tools, ["emu", "avd", "name"], serial=serial).splitlines() if serial.startswith("emulator-") else []
            if not actual or actual[0].strip() != avd:
                raise AndroidError("online device does not match the requested AVD; will not fall back to another device")
        if owner:
            assert_device_available(serial, owner)
        return serial
    if avd:
        matches = []
        for serial, state in attached.items():
            if serial.startswith("emulator-") and state == "device":
                actual = adb(tools, ["emu", "avd", "name"], serial=serial).splitlines()
                if actual and actual[0].strip() == avd:
                    matches.append(serial)
        if len(matches) > 1:
            raise AndroidError("multiple devices run the requested AVD; specify --serial")
        if matches and owner:
            assert_device_available(matches[0], owner)
        return matches[0] if matches else None
    if owner:
        available = []
        for serial, state in attached.items():
            if state == "device" and serial.startswith("emulator-"):
                try:
                    assert_device_available(serial, owner)
                    available.append(serial)
                except ValueError:
                    continue
        if len(available) == 1:
            return available[0]
        if not available and attached:
            if any(state == "device" and not serial.startswith("emulator-") for serial, state in attached.items()):
                raise AndroidError("physical device verification requires an explicit --serial (or AAO_SERIAL/ANDROID_SERIAL)")
            return None
        if len(available) > 1:
            raise AndroidError("multiple available devices; specify --serial")
    return select_device(tools, allow_none=True)


def emulator_port_socket(restarting=False):
    """Mirror emulator server options only for an owned same-port restart.

    POSIX REUSEADDR permits old TIME_WAIT endpoints; probe both listener addresses.
    Winsock REUSEADDR can hijack a listener, so use emulator's exclusive option.
    Never set REUSEPORT. Ordinary allocation keeps its conservative plain bind.
    """
    sock = socket.socket()
    try:
        if restarting:
            option = socket.SO_EXCLUSIVEADDRUSE if os.name == "nt" else socket.SO_REUSEADDR
            sock.setsockopt(socket.SOL_SOCKET, option, 1)
        return sock
    except BaseException:
        sock.close()
        raise


def probe_restart_wildcard(port):
    """A BSD loopback reuse bind can coexist with a wildcard listener.

    Check that exact wildcard address too, then close before the loopback probe:
    on Linux our own wildcard listener would otherwise reject the second bind.
    The loopback probe still rejects an existing exact-loopback listener.
    """
    sock = emulator_port_socket(restarting=True)
    try:
        sock.bind(("0.0.0.0", port))
        sock.listen(1)
    finally:
        sock.close()


def available_port(tools, requested=None, excluded=(), restarting=False):
    attached = devices(tools)
    ports = [requested] if requested is not None else range(5554, 5683, 2)
    for port in ports:
        if port in excluded:
            continue
        if port % 2 or not 5554 <= port <= 5682:
            raise AndroidError("port must be an even number in 5554-5682")
        if f"emulator-{port}" in attached:
            continue
        lock = Path(str(state_path(f"emulator-{port}")) + ".lock")
        if lock.exists():
            try:
                lease = json.loads(lock.read_text())
                delegated = (isinstance(lease, dict) and lease.get("token") and
                             lease["token"] == os.environ.get("KIMI_MOBILE_DEVICE_LEASE"))
            except (OSError, ValueError):
                delegated = False
            if not delegated:
                continue
        sockets = []
        try:
            for number in (port, port + 1):
                if restarting:
                    probe_restart_wildcard(number)
                sock = emulator_port_socket(restarting)
                sockets.append(sock)
                sock.bind(("127.0.0.1", number))
                if restarting:
                    sock.listen(1)
        except OSError:
            continue
        finally:
            for sock in sockets:
                sock.close()
        return port
    raise AndroidError("requested emulator port is occupied" if requested else "no free emulator port is available")


def wait_restart_port(tools, serial, deadline):
    """ADB removal precedes socket release; reserve and wait for this exact port.

    The caller already holds the matching device lease and stopped only its
    identified headless instance. Never stop an occupant that appears afterward,
    and never select a replacement port when the requested one remains busy.
    """
    port = int(serial.removeprefix("emulator-"))
    while True:
        if serial in devices(tools):
            raise AndroidError("a device appeared on the restart serial; native window was not started")
        try:
            return available_port(tools, requested=port, restarting=True)
        except AndroidError as error:
            if str(error) != "requested emulator port is occupied":
                raise
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise AndroidError("timed out waiting for the stopped emulator's port to release; native window was not started") from error
            time.sleep(min(0.2, remaining))


def launch_record(serial):
    return Path.home() / '.android-app-building/emulators' / (serial + '.json')


def windows_command_line(command):
    """Parse the process command line with the OS parser for exact argument matching."""
    import ctypes
    from ctypes import wintypes
    count = ctypes.c_int()
    shell = ctypes.WinDLL('shell32', use_last_error=True)
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    shell.CommandLineToArgvW.argtypes = [wintypes.LPCWSTR, ctypes.POINTER(ctypes.c_int)]
    shell.CommandLineToArgvW.restype = ctypes.POINTER(wintypes.LPWSTR)
    kernel.LocalFree.argtypes = [wintypes.HLOCAL]
    kernel.LocalFree.restype = wintypes.HLOCAL
    result = shell.CommandLineToArgvW(command, ctypes.byref(count))
    if not result:
        raise OSError('cannot parse emulator process command line')
    try:
        return [result[index] for index in range(count.value)]
    finally:
        kernel.LocalFree(result)


def owned_headless(tools, serial, avd, owner, platform_name=None, mode='headless'):
    """Only restart a headless emulator launched by this helper."""
    try:
        record = json.loads(launch_record(serial).read_text())
        pid = record['pid']
        if type(pid) is not int or pid <= 0 or record.get('ownerHash') != owner_hash(owner):
            return False
        platform_name = platform_name or os.name
        if platform_name == 'nt':
            output = subprocess.run(
                ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command',
                 "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); "
                 f"Get-CimInstance Win32_Process -Filter 'ProcessId={pid}' | "
                 "Select-Object ProcessId,ExecutablePath,CommandLine | ConvertTo-Json -Compress"],
                capture_output=True, text=True, encoding='utf-8', check=True, timeout=15).stdout
            process = json.loads(output)
            emulator = (Path(tools['sdk']) / 'emulator' / host_executable('emulator', platform_name)).resolve(strict=True)
            executable, command = process.get('ExecutablePath'), process.get('CommandLine')
            if (not isinstance(executable, str) or not isinstance(command, str) or
                    process.get('ProcessId') != pid or Path(executable).resolve(strict=True) != emulator):
                return False
            argv = windows_command_line(command)
            return (record.get('avd') == avd and record.get('serial') == serial and
                    record.get('mode') == mode and bool(argv) and
                    Path(argv[0]).resolve(strict=True) == emulator and
                    argv[1:] in [emulator_arguments(avd, serial.removeprefix('emulator-'), window=mode=='window'),
                                 emulator_arguments(avd, serial.removeprefix('emulator-'), window=mode=='window', legacy=True)])
        argv = subprocess.run(['ps', '-p', str(pid), '-o', 'args='],
                              capture_output=True, text=True, check=True, timeout=15).stdout
    except (OSError, ValueError, KeyError, TypeError, json.JSONDecodeError,
            subprocess.CalledProcessError, subprocess.TimeoutExpired):
        return False
    emulator = str(Path(tools['sdk']) / 'emulator' / host_executable('emulator', platform_name))
    sdk_emulator = str(Path(emulator).parent) + '/qemu/'
    executable_matches = (argv.startswith(emulator + ' ') or
                          (argv.startswith(sdk_emulator) and Path(argv.split()[0]).name.startswith('qemu-system-') and
                           argv.split()[0].endswith('-headless') == (mode=='headless')))
    return (record.get('avd') == avd and record.get('serial') == serial and
            record.get('ownerHash') == owner_hash(owner) and
            record.get('mode') == mode and executable_matches and
            f'-avd {avd}' in argv and f'-port {serial.removeprefix("emulator-")}' in argv and
            ('-no-window' in argv) == (mode=='headless'))


def foreground_owned_window(tools, serial, owner):
    try:
        record = json.loads(launch_record(serial).read_text())
        if not owned_headless(tools, serial, record['avd'], owner, mode='window'):
            raise AndroidError('native window process is not owned by this task')
        foreground_process(record['pid'])
        print('NATIVE_FOREGROUND_REQUESTED ' + serial, flush=True)
    except (AndroidError, OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
        print('NATIVE_FOREGROUND_UNAVAILABLE ' + str(error), flush=True)


def window_type(tools, serial):
    output = adb(tools, ['emu', 'avd', 'windowtype'], serial=serial)
    match = next((line.split('=', 1)[1].strip() for line in output.splitlines()
                  if line.startswith('windowtype=')), '')
    if not match:
        raise AndroidError('cannot determine whether this emulator has a native window')
    return match


def host_arch():
    machine = platform.machine().lower()
    if machine in ('arm64', 'aarch64'):
        return 'arm64'
    if machine in ('x86_64', 'amd64'):
        return 'x86_64'
    return machine


def avd_abi(avd_name):
    """ABI declared in the AVD's config.ini (abi.type), or None if unreadable.

    The AVD home follows the emulator's own resolution: ANDROID_AVD_HOME first,
    then ~/.android/avd. A same-named stale config in another directory must not
    drive a rejection — unconfirmed means fall through, not refuse.
    """
    avd_home = Path(os.environ.get('ANDROID_AVD_HOME') or (Path.home() / '.android/avd'))
    cfg = avd_home / f'{avd_name}.avd' / 'config.ini'
    try:
        for line in cfg.read_text().splitlines():
            if line.startswith('abi.type'):
                return line.split('=', 1)[1].strip()
    except OSError:
        pass
    return None


def check_arch_compatible(avd_name):
    """Fail fast before booting an AVD whose system image cannot run on this host.

    QEMU2 rejects x86 images on arm64 hosts at boot (hard failure, not a
    slowdown) — a 90s wait plus a 1.5GB image download is a bad time to learn
    that. Missing config falls through to the emulator's own error.
    """
    abi, host = avd_abi(avd_name), host_arch()
    if not abi or not host or abi == host:
        return
    if host == 'arm64' and abi.startswith('x86'):
        raise AndroidError(
            f"AVD '{avd_name}' uses an {abi} system image, which cannot run on this arm64 host — "
            'QEMU2 rejects x86 images on arm64 at boot (hard failure, not a slowdown). '
            'Create the AVD from an arm64-v8a image instead; pure Kotlin/Java APKs are '
            'ABI-universal, so only native-library testing would need an x86 device (use a physical one).')
    if host == 'x86_64' and abi == 'arm64-v8a':
        raise AndroidError(
            f"AVD '{avd_name}' uses an arm64-v8a system image, which cannot run on this x86_64 host — "
            'create the AVD from an x86_64 image instead.')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("avd", nargs="?")
    parser.add_argument("--serial")
    parser.add_argument("--timeout", type=float, default=DEFAULT_BOOT_TIMEOUT,
                        help="Boot readiness deadline in seconds (default: %(default)s)")
    parser.add_argument("--port", type=int)
    parser.add_argument("--preview-owner", help="Stable project path retaining this device until disconnect/new boot or --release")
    parser.add_argument("--window", action="store_true", help="Show the selected emulator in a native desktop window")
    parser.add_argument("--foreground", action="store_true", help="Activate only this task's identified native window (requires --window)")
    parser.add_argument("--watch-parent", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--release", action="store_true", help="Release this project's reservation without stopping the device (requires --serial and --preview-owner)")
    parser.add_argument("--inventory", action="store_true", help="List ownership/window-compatible device and AVD choices without changing them (requires --preview-owner)")
    args = parser.parse_args()
    if args.watch_parent:
        watch_parent()
    check_cancelled()
    if args.inventory:
        if not args.preview_owner or args.release or args.foreground:
            parser.error('--inventory requires --preview-owner and cannot release/foreground a device')
        print(json.dumps(inventory(discover(), args.preview_owner, args.window), ensure_ascii=False))
        return
    if args.foreground and not args.window:
        parser.error('--foreground requires --window')
    if args.release:
        if not args.serial or not args.preview_owner:
            parser.error("--release requires --serial and --preview-owner")
        release_android_device(args.serial, args.preview_owner)
        print("DEVICE_RELEASED=" + args.serial)
        return
    if args.timeout <= 0 or (args.port is not None and (args.port % 2 or not 5554 <= args.port <= 5682)):
        raise AndroidError("timeout must be positive and port must be an even number in 5554-5682")
    tools = discover()
    avd = args.avd or os.environ.get("AAO_AVD")
    serial = selected_device(tools, avd, args.serial, args.preview_owner)
    if serial:
        if not serial.startswith("emulator-") and not (args.serial or os.environ.get("AAO_SERIAL") or os.environ.get("ANDROID_SERIAL")):
            raise AndroidError("physical device verification requires an explicit --serial (or AAO_SERIAL/ANDROID_SERIAL)")
        actual = adb(tools, ['emu', 'avd', 'name'], serial=serial).splitlines() if serial.startswith('emulator-') else []
        selected_avd = actual[0].strip() if actual else serial
        owner = args.preview_owner or str(Path.home() / '.android/avd' / (selected_avd + '.avd'))
        args.preview_owner = owner
        with device_lease(serial, owner):
            claim_android_device(serial, owner, tools['adb'])
            ensure_device(args, tools, avd, serial)
    else:
        ensure_device(args, tools, avd, serial)


def ensure_device(args, tools, avd, serial):
    restarting = False
    if serial:
        if avd:
            actual = adb(tools, ["emu", "avd", "name"], serial=serial).splitlines() if serial.startswith("emulator-") else []
            if not actual or actual[0].strip() != avd:
                raise AndroidError("online device does not match the requested AVD; will not fall back to another device")
        if not args.window:
            print(f"DEVICE={serial} (already online; app not yet verified)")
            return
        if not serial.startswith('emulator-'):
            raise AndroidError('a physical phone has no emulator window')
        kind = window_type(tools, serial)
        if kind != 'headless':
            if getattr(args, 'foreground', False):
                foreground_owned_window(tools, serial, args.preview_owner)
            print(f"DEVICE={serial} (native emulator window already available)")
            return
        if not tools['sdk']:
            raise AndroidError('Android SDK is required to restart the headless emulator with a window')
        actual = adb(tools, ['emu', 'avd', 'name'], serial=serial).splitlines()
        avd = actual[0].strip() if actual else ''
        if not owned_headless(tools, serial, avd, args.preview_owner):
            raise AndroidError('headless emulator was not started by this helper; refusing to restart another task\'s device')
        restarting = True
        adb(tools, ['emu', 'kill'], serial=serial)
        deadline = time.monotonic() + min(30, args.timeout)
        while serial in devices(tools) and time.monotonic() < deadline:
            time.sleep(0.5)
        if serial in devices(tools):
            raise AndroidError('headless emulator did not stop; native window was not started')
        launch_record(serial).unlink(missing_ok=True)
        args.port = wait_restart_port(tools, serial, deadline)
    if not tools["sdk"]:
        raise DeviceUnavailable("starting an emulator requires the Android SDK; connect an authorized phone for APK verification")
    emulator = Path(tools["sdk"]) / "emulator" / host_executable("emulator")
    if not emulator.is_file():
        raise DeviceUnavailable("no Android emulator installed; install it using sdkmanager or connect an authorized phone")
    avds = run([str(emulator), "-list-avds"], text=True).splitlines()
    avds = [v.strip() for v in avds if v.strip()]
    if not avds:
        raise DeviceUnavailable("no Android AVD installed; create one with avdmanager or connect an authorized phone")
    if not avd:
        if args.preview_owner:
            in_use = set()
            for existing, state in devices(tools).items():
                if existing.startswith("emulator-") and state == "device":
                    names = adb(tools, ["emu", "avd", "name"], serial=existing).splitlines()
                    if names:
                        in_use.add(names[0].strip())
            avds = [name for name in avds if name not in in_use]
        if len(avds) != 1:
            raise AndroidError("specify an AVD name; one is never picked arbitrarily from multiple AVDs")
        avd = avds[0]
    if avd not in avds:
        raise AndroidError("AVD does not exist: " + avd)
    check_arch_compatible(avd)
    requested_port = args.port
    requested_serial = args.serial or os.environ.get("AAO_SERIAL") or os.environ.get("ANDROID_SERIAL")
    if requested_serial and requested_serial.startswith("emulator-"):
        serial_port = int(requested_serial.removeprefix("emulator-"))
        if requested_port is not None and requested_port != serial_port:
            raise AndroidError("--port and --serial refer to different emulator ports")
        requested_port = serial_port
    owner = args.preview_owner or str(Path.home() / ".android/avd" / (avd + ".avd"))
    # Two helpers can discover the same free socket before either AVD reaches
    # adb. The shared lease reserves the port; only automatic selection retries.
    excluded_ports = set()
    for attempt in range(65):
        args.port = available_port(tools, requested_port, excluded_ports, restarting=restarting)
        serial = f"emulator-{args.port}"
        acquired = False
        try:
            with device_lease(serial, owner):
                acquired = True
                args.preview_owner = owner
                launch_emulator(args, tools, avd)
            return
        except PreviewOwnershipError:
            if acquired or requested_port is not None or attempt == 64:
                raise
            excluded_ports.add(args.port)


def launch_emulator(args, tools, avd):
    emulator = Path(tools["sdk"]) / "emulator" / host_executable("emulator")
    log_dir = Path.home() / ".android-app-building/logs"
    log_dir.mkdir(parents=True, exist_ok=True)
    log_path = log_dir / f"emulator-{time.time_ns()}.log"
    serial = f"emulator-{args.port}"
    mode = 'window' if args.window else 'headless'
    command = [str(emulator), *emulator_arguments(avd, args.port, args.window)]
    record = launch_record(serial)
    metadata = {'serial': serial, 'avd': avd, 'mode': mode, 'ownerHash': owner_hash(args.preview_owner)}
    tree = None
    # Replace a disconnected reservation before snapshot boot IDs can reappear.
    reserve_android_startup(serial, args.preview_owner, tools['adb'])
    try:
        with log_path.open("wb") as log:
            tree = ProcessTree(command, stdout=log, stderr=subprocess.STDOUT)
        process = tree.process
        metadata['pid'] = process.pid
        record.parent.mkdir(parents=True, exist_ok=True)
        record.write_text(json.dumps(metadata))
        deadline = time.monotonic() + args.timeout
        while time.monotonic() < deadline:
            check_cancelled()
            exit_code = process.poll()
            if exit_code is not None:
                raise AndroidError(f"emulator exited (code {exit_code}); log {log_path}")
            if devices(tools).get(serial) == "device":
                try:
                    if adb(tools, ["shell", "getprop", "sys.boot_completed"], serial=serial, timeout=10).strip() == "1":
                        claim_android_device(serial, args.preview_owner, tools["adb"])
                        tree.detach()
                        if getattr(args, 'foreground', False):
                            foreground_owned_window(tools, serial, args.preview_owner)
                        print(f"DEVICE={serial} (AVD={avd}; mode={mode}; app not yet verified)")
                        return
                except AndroidError:
                    pass
            time.sleep(min(1, max(0, deadline - time.monotonic())))
        raise AndroidError(f"emulator boot timed out ({args.timeout}s); log {log_path}")
    except BaseException as error:
        if tree is not None and tree.detached:
            # Startup already handed off; preserve its verified reservation.
            raise
        if tree is not None and not tree.detached:
            try:
                tree.stop()
            except (OSError, subprocess.SubprocessError) as cleanup_error:
                metadata['cleanupIncomplete'] = True
                try:
                    record.write_text(json.dumps(metadata))
                except OSError:
                    pass
                raise AndroidError(f"{error}; startup cleanup incomplete: {cleanup_error}; "
                                   f"stop this emulator before reuse; record {record}; log {log_path}") from error
        record.unlink(missing_ok=True)
        raise


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8")
    try:
        main()
    except DeviceUnavailable as e:
        raise SystemExit("DEVICE_UNAVAILABLE " + str(e))
    except (AndroidError, OSError, ValueError) as e:
        raise SystemExit("DEVICE_FAIL " + str(e))
