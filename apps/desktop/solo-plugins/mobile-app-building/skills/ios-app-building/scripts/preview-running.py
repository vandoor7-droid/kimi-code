#!/usr/bin/env python3
"""Verify an already running build and open a selected preview.

Never boot or install. Browser mode foregrounds the verified app before
starting its preview helper; native mode only opens the native viewer.
Optionally export a simulator ZIP for download with --export-dir.
"""
import argparse
import json
import struct
import subprocess
from pathlib import Path

from inspect_app import inspect_app
from ios_tools import run, xcode_env
from simulator import (emit_preview, open_native_simulator, native_preview_receipt, selected_device,
                       start_browser_preview, wait_for_process)
from simulator_artifact import export_simulator_app
from preview_ownership import PreviewOwnershipError


def verify_running(app_path, udid, env, timeout=120):
    app = inspect_app(app_path)
    if app['artifact_kind'] != 'ios-simulator' or not app.get('binary_platform_verified'):
        raise ValueError('Only a verified iOS Simulator app is accepted')
    devices = json.loads(run(['xcrun', 'simctl', 'list', 'devices', '-j'], env, timeout))
    if selected_device(udid, devices)['state'] != 'Booted':
        raise ValueError('Selected device must already be Booted')
    installed_path = run(['xcrun', 'simctl', 'get_app_container', udid, app['bundle_id'], 'app'], env, timeout)
    installed = inspect_app(installed_path.strip())
    if installed['bundle_id'] != app['bundle_id'] or installed['payload_sha256'] != app['payload_sha256']:
        raise ValueError('Installed payload does not match this build')
    wait_for_process(env, udid, app['bundle_id'], timeout, deadline_seconds=0)
    return app


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--app', required=True)
    parser.add_argument('--udid', required=True)
    parser.add_argument('--developer-dir')
    parser.add_argument('--preview-owner', type=Path, help='Project/workspace path that owns this browser preview')
    parser.add_argument('--native', action='store_true', help='Open this Xcode’s native Simulator as a preview fallback')
    parser.add_argument('--browser', action='store_true', help='Start the standalone plugin browser preview')
    parser.add_argument('--export-dir', type=Path, help='Export a simulator ZIP for download')
    parser.add_argument('--timeout', type=int, default=120)
    args = parser.parse_args()
    if args.native and (args.export_dir or args.browser):
        parser.error('--native and --browser/--export-dir are separate actions')
    if args.timeout < 1:
        parser.error('--timeout must be positive')
    try:
        env = xcode_env(args.developer_dir)
        app = verify_running(args.app, args.udid, env, args.timeout)
        if args.native:
            simulator_app = open_native_simulator(args.udid, env, args.timeout)
            print(json.dumps({'nativePreview': native_preview_receipt(args.udid, simulator_app, app['bundle_id'])}))
        elif args.browser:
            artifact = export_simulator_app(app, args.export_dir) if args.export_dir else None
            try:
                print(start_browser_preview(app, args.udid, env, artifact, owner=args.preview_owner,
                                            timeout=min(60, args.timeout)))
            except PreviewOwnershipError:
                # A busy device is not a viewer failure and must remain untouched.
                raise
            except (OSError, ValueError, subprocess.TimeoutExpired) as error:
                if 'Another preview owns this device' in str(error):
                    raise
                print('PREVIEW_UNAVAILABLE ' + str(error), flush=True)
                simulator_app = open_native_simulator(args.udid, env, args.timeout)
                print(json.dumps({'nativePreview': native_preview_receipt(args.udid, simulator_app, app['bundle_id'])}), flush=True)
        else:
            emit_preview(app, args.udid, env, args.export_dir)
    except (OSError, ValueError, struct.error, subprocess.TimeoutExpired) as error:
        parser.exit(1, str(error) + '\n')


if __name__ == '__main__':
    main()
