#!/usr/bin/env python3
"""Plan or perform installation on an explicitly selected iOS simulator."""
import argparse
import json
import os
import re
import struct
import subprocess
import sys
import time
from pathlib import Path
from urllib.parse import quote

from inspect_app import inspect_app
from ios_tools import run, xcode_env
from simulator_artifact import export_simulator_app

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "mobile-app-preview/scripts"))
from preview_ownership import device_lease
from node_runtime import ensure_node, node_environment


def launched_pid(output, bundle_id):
    """PID reported by `simctl launch` ("<bundle_id>: <pid>"), or None if the
    output format does not carry one."""
    match = re.search(r'(?m)^\s*' + re.escape(bundle_id) + r':\s*(\d+)\s*$', output)
    return int(match.group(1)) if match else None


def pid_alive(listing, pid):
    """True when a launchctl row carries this positive PID. The row format
    ("PID<TAB>status<TAB>label") is far more stable than the label format, so
    when `simctl launch` already reported a PID, this check parses no labels."""
    if pid <= 0:
        return False
    for line in listing.splitlines():
        columns = line.split('\t')
        if len(columns) != 3:
            continue
        if columns[0].strip() == str(pid):
            return True
    return False


def format_recognized(listing):
    """False when the listing has no UIKitApplication rows at all — the label
    format changed wholesale and this parser is outdated; callers must not
    report that as an app crash."""
    return 'UIKitApplication:' in listing


def process_pid(listing, bundle_id):
    """Positive PID of the target app job in `launchctl list` output, else None.

    Rows are "PID<TAB>status<TAB>label"; an exited job keeps its label with "-"
    as the PID. The label is the bare bundle id or
    UIKitApplication:<bundle_id>[<uuid>] (optionally under a
    com.apple.CoreSimulator... domain prefix); iOS 26.x appends further
    segments such as [rb-legacy], so matching is anchored at the head and open
    at the tail. A substring search would also match dead jobs or a different
    app sharing a bundle-id prefix.
    """
    uikit = re.compile(r'^(?:com\.apple\.CoreSimulator[^:]*:)?UIKitApplication:'
                       + re.escape(bundle_id) + r'\[')
    for line in listing.splitlines():
        columns = line.split('\t')
        if len(columns) != 3:
            continue
        pid, _, label = (column.strip() for column in columns)
        if label != bundle_id and not uikit.match(label):
            continue
        if pid.isdigit() and int(pid) > 0:
            return int(pid)
    return None


def wait_for_process(env, udid, bundle_id, timeout, deadline_seconds=15.0, expected_pid=None):
    started = time.monotonic()
    listing = ''
    while True:
        listing = run(['xcrun', 'simctl', 'spawn', udid, 'launchctl', 'list'], env, timeout)
        if expected_pid is not None:
            if pid_alive(listing, expected_pid):
                return expected_pid
        else:
            pid = process_pid(listing, bundle_id)
            if pid is not None:
                return pid
        if time.monotonic() - started >= deadline_seconds:
            if not format_recognized(listing):
                raise ValueError('launchctl output has no UIKitApplication rows; the label '
                                 'format has changed and this parser is outdated — do not '
                                 'conclude the app crashed from this check')
            if expected_pid is not None:
                raise ValueError('App did not have a running process within %gs of launch '
                                 '(launch-reported PID %s never appeared alive)' % (deadline_seconds, expected_pid))
            raise ValueError('App did not have a running process within %gs of launch '
                             '(no positive PID for its launchctl label)' % deadline_seconds)
        time.sleep(0.5)


def selected_device(udid, devices):
    matches = [(runtime, d) for runtime, group in devices['devices'].items()
               for d in group if d['udid'] == udid]
    if len(matches) != 1:
        raise ValueError('UDID must identify exactly one existing device')
    runtime, device = matches[0]
    if '.SimRuntime.iOS-' not in runtime or not device.get('isAvailable', False):
        raise ValueError('Selected device must be an available iOS simulator')
    return device


def preview_descriptor(app, udid, env):
    return {'kimiPreview': {'version': 1, 'kind': 'ios-simulator', 'status': 'launched',
                            'udid': udid, 'bundleId': app['bundle_id'],
                            'developerDir': env['DEVELOPER_DIR'], 'appPath': app['app'],
                            'payloadSha256': app['payload_sha256']}}


def check_browser_preview(app, udid, env, artifact=None, owner=None, new_artifact=False, timeout=30, node=None):
    deadline = time.monotonic() + min(30, timeout)
    owner = str(Path(owner or app['app']).resolve())
    node = node or ensure_node(env=env, require_npm=True, deadline=deadline)
    command = [node, str(Path(__file__).resolve().parents[2] / 'mobile-app-preview/scripts/preview.mjs'),
               'check', '--platform', 'ios', '--device', udid,
               '--bundle-id', app['bundle_id'], '--owner', owner]
    if artifact:
        command += ['--artifact', str(artifact)]
    if new_artifact:
        command += ['--new-artifact', 'true']
    budget = deadline - time.monotonic()
    if budget <= 0:
        raise TimeoutError('Browser preview check budget exhausted; use native fallback')
    result = subprocess.run(command, env=node_environment(node, env), capture_output=True, text=True, timeout=budget)
    if result.returncode:
        reason = result.stderr.strip() or result.stdout.strip() or 'preview check failed'
        if 'Another preview owns this device' in reason:
            raise ValueError('Standalone preview device is unavailable: ' + reason)
        raise OSError('Standalone preview prerequisites unavailable: ' + reason)


def open_native_simulator(udid, env, timeout=120):
    """Request the selected viewer. This does not verify its visible device."""
    developer = Path(env['DEVELOPER_DIR'])
    candidates = [developer / 'Applications/Simulator.app',
                  developer.parent / 'Applications/Simulator.app',
                  developer.parent / 'Applications/DeviceHub.app']
    simulator_app = next((path for path in candidates if path.is_dir()), None)
    if simulator_app is None:
        raise ValueError('Selected Xcode has no native Simulator or Device Hub app')
    if simulator_app.name == 'DeviceHub.app':
        # Xcode 27 ignores -CurrentDeviceUDID when Device Hub is already running.
        # Its device URL opens the requested simulator window in either state.
        run(['open', '-a', str(simulator_app),
             'devices://device/open?id=' + quote(udid, safe='')], env, timeout)
    else:
        run(['open', '-a', str(simulator_app), '--args', '-CurrentDeviceUDID', udid], env, timeout)
    return str(simulator_app)


def native_preview_receipt(udid, simulator_app, bundle_id=None):
    # Neither Launch Services completion nor a device URL acknowledges which
    # native window actually became visible. Do not infer identity from a
    # booted-device list, process name, or Simulator preference.
    return {'udid': udid, 'bundleId': bundle_id, 'simulatorApp': str(simulator_app),
            'openRequested': True, 'status': 'unverified', 'visibleUdid': None,
            'deviceSelection': 'Verify/select UDID ' + udid +
            ' in the native window before interacting; the open request does not verify the visible device'}


def start_browser_preview(app, udid, env, artifact=None, owner=None, timeout=60):
    deadline = time.monotonic() + min(60, timeout)

    def remaining(limit):
        value = deadline - time.monotonic()
        if value <= 0:
            raise TimeoutError('Browser preview startup budget exhausted; use native fallback')
        return min(limit, value)

    owner = str(Path(owner or app['app']).resolve())
    # Foregrounding the app is a device mutation, so protect it as well as
    # Node startup. A parent build lease is delegated without releasing it.
    with device_lease(udid, owner, platform='ios'):
        env = {**env, 'KIMI_MOBILE_DEVICE_LEASE': os.environ['KIMI_MOBILE_DEVICE_LEASE']}
        node = ensure_node(env=env, require_npm=True, deadline=deadline)
        env = node_environment(node, env)
        check_browser_preview(app, udid, env, artifact, owner, timeout=remaining(30), node=node)
        # A verified process can still be behind SpringBoard after UI tests. Bring
        # the same installed app forward without reinstalling or resetting it.
        run(['xcrun', 'simctl', 'launch', udid, app['bundle_id']], env, remaining(15))
        command = [node, str(Path(__file__).resolve().parents[2] / 'mobile-app-preview/scripts/preview.mjs'),
                   'start', '--platform', 'ios', '--device', udid,
                   '--title', Path(app['app']).stem, '--bundle-id', app['bundle_id'],
                   '--owner', owner]
        if artifact:
            command += ['--artifact', str(artifact)]
        budget = remaining(60)
        env = {**env, 'MOBILE_APP_PREVIEW_START_TIMEOUT_MS': str(max(1, int((budget - 1) * 1000)))}
        # The browser is optional. Do not spend the native task's remaining
        # execution budget waiting on dependency setup or capture startup.
        result = subprocess.run(command, env=env, capture_output=True, text=True, timeout=budget)
        if result.returncode:
            raise ValueError('Standalone preview failed: ' + (result.stderr.strip() or result.stdout.strip()))
        return result.stdout.strip()


def emit_preview(app, udid, env, export_dir=None):
    # A complete JSON line is intentional: build stdout also contains logs/receipts.
    descriptor = preview_descriptor(app, udid, env)
    descriptor['kimiPreview']['title'] = Path(app['app']).stem
    export_error = None
    if export_dir is not None:
        try:
            descriptor['kimiPreview']['archivePath'] = export_simulator_app(app, export_dir)
        except Exception as error:
            # Export feeds the optional Work download card; a failed export must not
            # downgrade a successful install/launch/screenshot into VERIFY_FAIL.
            export_error = str(error)
            descriptor['kimiPreview']['exportError'] = export_error
    print(json.dumps(descriptor, ensure_ascii=False, separators=(',', ':')))
    return export_error


def plan(app, udid, devices, boot=False, screenshot=None):
    if app['artifact_kind'] != 'ios-simulator' or not app.get('binary_platform_verified'):
        raise ValueError('Only an iOS Simulator app is accepted')
    device = selected_device(udid, devices)
    commands = []
    if device['state'] == 'Shutdown':
        if not boot:
            raise ValueError('Selected device is shut down; supply --boot to authorize booting it')
        commands.append(['xcrun', 'simctl', 'boot', udid])
    elif device['state'] != 'Booted':
        raise ValueError('Device is transitioning; retry when state is stable')
    commands.extend([
        ['xcrun', 'simctl', 'bootstatus', udid, '-b'],
        ['xcrun', 'simctl', 'install', udid, app['app']],
        ['xcrun', 'simctl', 'launch', '--terminate-running-process', udid, app['bundle_id']],
        ['xcrun', 'simctl', 'get_app_container', udid, app['bundle_id'], 'app']])
    if screenshot:
        commands.append(['xcrun', 'simctl', 'io', udid, 'screenshot', str(screenshot)])
    return commands


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--app', required=True)
    p.add_argument('--udid', required=True)
    p.add_argument('--developer-dir')
    p.add_argument('--preview-owner', type=Path, help='Stable project/workspace identity for device isolation')
    p.add_argument('--run', action='store_true')
    p.add_argument('--boot', action='store_true')
    p.add_argument('--screenshot', type=Path)
    p.add_argument('--timeout', type=int, default=240)
    p.add_argument('--receipt', type=Path)
    p.add_argument('--export-dir', type=Path, help='Save a downloadable simulator ZIP under this directory')
    p.add_argument('--settle-seconds', type=float, default=2.0)
    p.add_argument('--process-wait-seconds', type=float, default=15.0)
    a = p.parse_args()
    if not 0 <= a.settle_seconds <= 30:
        p.error('--settle-seconds must be between 0 and 30')
    if not 0 <= a.process_wait_seconds <= 120:
        p.error('--process-wait-seconds must be between 0 and 120')
    if a.timeout < 1:
        p.error('--timeout must be positive')
    try:
        env = xcode_env(a.developer_dir)
        app = inspect_app(a.app)
        devices = json.loads(run(['xcrun', 'simctl', 'list', 'devices', '-j'], env, a.timeout))
        shot = a.screenshot.expanduser().absolute() if a.screenshot else None
        if shot and (shot.exists() or shot.is_symlink() or not shot.parent.is_dir()):
            raise ValueError('Screenshot needs an existing parent and a new filename')
        commands = plan(app, a.udid, devices, a.boot, shot)
        if not a.run:
            print(json.dumps({'mode': 'plan', 'app': app, 'commands': commands}, ensure_ascii=False, indent=2))
            return
        receipt = a.receipt or (shot.with_suffix('.json') if shot else None)
        if receipt and shot and receipt.expanduser().resolve() == shot.resolve():
            raise ValueError('Receipt and screenshot must use different paths')
        if receipt and (receipt.exists() or receipt.is_symlink() or not receipt.parent.is_dir()):
            raise ValueError('Receipt needs an existing parent and a new filename')
        with device_lease(a.udid, a.preview_owner or app['app'], platform='ios'):
            env['KIMI_MOBILE_DEVICE_LEASE'] = os.environ['KIMI_MOBILE_DEVICE_LEASE']
            results = []
            expected_pid = None
            screenshot_retried = False
            screenshot_bytes = None
            for command in commands:
                if 'screenshot' in command:
                    time.sleep(a.settle_seconds)
                output = run(command, env, a.timeout)
                if 'launch' in command:
                    expected_pid = launched_pid(output, app['bundle_id'])
                    wait_for_process(env, a.udid, app['bundle_id'], a.timeout,
                                     deadline_seconds=a.process_wait_seconds,
                                     expected_pid=expected_pid)
                if 'get_app_container' in command:
                    installed = inspect_app(output.strip())
                    if installed.get('payload_sha256', installed['executable_sha256']) != app.get('payload_sha256', app['executable_sha256']):
                        raise ValueError('Installed payload does not match this build')
                if 'screenshot' in command:
                    data = shot.read_bytes()
                    if len(data) < 24 or data[:8] != b'\x89PNG\r\n\x1a\n':
                        raise ValueError('Screenshot did not return a PNG')
                    screenshot_bytes = len(data)
                results.append({'argv': command, 'stdout': output})
            evidence = {'mode': 'executed', 'app': app, 'udid': a.udid, 'results': results,
                        'visual_review': 'pending', 'interaction_test': 'not performed'}
            if shot:
                evidence['process_wait'] = 'passed'
                evidence['screenshot_bytes'] = screenshot_bytes
                evidence['screenshot_retried'] = screenshot_retried
            if receipt:
                receipt.write_text(json.dumps(evidence, ensure_ascii=False, indent=2))
            print(json.dumps(evidence, ensure_ascii=False, indent=2))
            wait_for_process(env, a.udid, app['bundle_id'], a.timeout,
                             deadline_seconds=a.process_wait_seconds, expected_pid=expected_pid)
            export_error = emit_preview(app, a.udid, env, a.export_dir)
            if export_error:
                evidence['export'] = 'failed: ' + export_error
                if receipt:
                    receipt.write_text(json.dumps(evidence, ensure_ascii=False, indent=2))
    except subprocess.CalledProcessError as e:
        p.exit(1, f'Command failed ({e.returncode}): {e.cmd}\n{e.stdout or ""}\n{e.stderr or ""}\n')
    except (OSError, ValueError, struct.error) as e:
        p.exit(1, str(e) + '\n')


if __name__ == '__main__':
    main()
