#!/usr/bin/env python3
"""Build an existing project/workspace without selecting or modifying a simulator."""
import argparse
import fcntl
import json
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "mobile-app-preview/scripts"))

from inspect_app import inspect_app
from ios_tools import run, xcode_env
from preview_ownership import PreviewOwnershipError, device_lease
from simulator import (
    check_browser_preview,
    open_native_simulator,
    native_preview_receipt,
    start_browser_preview,
)


def discover(path):
    if path.suffix in ('.xcodeproj', '.xcworkspace') and path.is_dir():
        return path
    workspaces = sorted(path.glob('*.xcworkspace'))
    projects = sorted(path.glob('*.xcodeproj'))
    candidates = workspaces or projects
    if len(candidates) != 1:
        raise ValueError('Exactly one .xcworkspace/.xcodeproj is required; no project is generated or selected from directory names')
    return candidates[0]


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('path')
    p.add_argument('--scheme')
    p.add_argument('--target', help='Select app product from multi-app build settings')
    p.add_argument('--configuration', default='Debug')
    p.add_argument('--developer-dir')
    p.add_argument('--run', action='store_true')
    p.add_argument('--browser-preview', action='store_true', help='Use the default browser preview with native fallback')
    p.add_argument('--no-browser-preview', action='store_true', help='Run only on the selected simulator without a browser preview')
    p.add_argument('--export-dir', type=Path, help='Optionally export a simulator-only ZIP; not required for preview')
    p.add_argument('--udid')
    p.add_argument('--boot', action='store_true')
    p.add_argument('--shot')
    p.add_argument('--timeout', type=int, default=1200)
    a = p.parse_args()
    if a.timeout < 1:
        p.error('--timeout must be positive')
    if a.browser_preview and not a.run:
        p.error('--browser-preview requires --run')
    if a.browser_preview and a.no_browser_preview:
        p.error('--browser-preview and --no-browser-preview are mutually exclusive')
    if a.run and not a.no_browser_preview:
        a.browser_preview = True
    if (a.run or a.shot) and not a.udid:
        p.error('Install verification requires an explicit --udid; Booted devices owned by other tasks are never selected')
    path = Path(a.path).expanduser().absolute()
    if not path.exists() or (path.is_dir() and not any(path.iterdir())):
        raise ValueError('No project here; generate the minimal project first per references/minimal-xcode-project.md — a directory with existing sources never gets a project auto-generated')
    project = discover(path)
    env = xcode_env(a.developer_dir)
    selector = ['-workspace' if project.suffix == '.xcworkspace' else '-project', str(project)]
    if not a.scheme:
        listing = json.loads(run(['xcodebuild', *selector, '-list', '-json'], env, a.timeout))
        schemes = listing.get('workspace', listing.get('project', {})).get('schemes', [])
        if len(schemes) != 1:
            raise ValueError('Pass --scheme to choose explicitly: ' + ', '.join(schemes))
        a.scheme = schemes[0]
    outputs = project.parent / '.ios-build'
    outputs.mkdir(exist_ok=True)
    # DerivedData 按工程+configuration 复用（增量构建缓存）；xcodebuild 自行处理 SDK/Xcode 变更。
    # 新鲜度由 build settings、inspect_app 与 receipt 证明，不靠每次全量重建；并发构建同一工程时排队进行。
    derived = outputs / 'derived-data' / a.configuration
    derived.mkdir(parents=True, exist_ok=True)
    # Serialise the complete build-to-install chain for this shared DerivedData.
    # Releasing after inspection alone lets a second build mutate the .app while
    # simctl is still installing it, so hold the lock through optional run/preview.
    with (derived / '.build.lock').open('a+') as lock_file:
        deadline = time.monotonic() + a.timeout
        announced = False
        while True:
            try:
                fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if time.monotonic() >= deadline:
                    raise TimeoutError('Timed out waiting for another build of this project/configuration')
                if not announced:
                    print('BUILD_WAIT another build owns ' + str(derived), flush=True)
                    announced = True
                time.sleep(0.2)
        try:
            def remaining_timeout():
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise TimeoutError('Timed out building this project/configuration')
                return remaining

            session = Path(tempfile.mkdtemp(prefix='run-', dir=outputs))
            common = ['xcodebuild', *selector, '-scheme', a.scheme, '-configuration', a.configuration,
                      '-sdk', 'iphonesimulator', '-destination', 'generic/platform=iOS Simulator',
                      '-derivedDataPath', str(derived), 'CODE_SIGNING_ALLOWED=NO']
            log = session / 'build.log'
            print('BUILD_LOG=' + str(log), flush=True)
            run([*common, 'build'], env, remaining_timeout(), log=log)
            settings_path = session / 'build-settings.json'
            settings_path.write_text(run([*common, '-showBuildSettings', '-json'], env, remaining_timeout()))
            settings = json.loads(settings_path.read_text())
            apps = [s for s in settings if s.get('buildSettings', {}).get('WRAPPER_EXTENSION') == 'app'
                    and (not a.target or s.get('target') == a.target)]
            if len(apps) != 1:
                raise ValueError('Build finished but the app target is not unique; specify one with --target; artifacts are never guessed')
            actual = apps[0]['buildSettings']
            app = inspect_app(Path(actual['TARGET_BUILD_DIR']) / actual['FULL_PRODUCT_NAME'])
            if app['artifact_kind'] != 'ios-simulator' or not app['binary_platform_verified']:
                raise ValueError('Artifact is not a simulator app with a verified platform')
            receipt = {'status': 'built', 'scheme': a.scheme, 'target': apps[0]['target'],
                       'project': str(project), 'build_log': str(log), 'app': app,
                       'visual_review': 'pending', 'interaction_test': 'not performed'}
            (session / 'build-receipt.json').write_text(json.dumps(receipt, ensure_ascii=False, indent=2))
            print('BUILD_OK ' + json.dumps(receipt, ensure_ascii=False), flush=True)
            if a.run or a.shot:
                try:
                    with device_lease(a.udid, project, platform='ios'):
                        env['KIMI_MOBILE_DEVICE_LEASE'] = os.environ['KIMI_MOBILE_DEVICE_LEASE']
                        if a.browser_preview:
                            try:
                                check_browser_preview(app, a.udid, env, owner=project,
                                                      new_artifact=bool(a.export_dir),
                                                      timeout=min(30, max(0, remaining_timeout() - 15)))
                            except (OSError, subprocess.TimeoutExpired) as error:
                                print('PREVIEW_UNAVAILABLE browser preview prerequisites unavailable: ' + str(error) +
                                      '; native simulator verification continues', flush=True)
                                a.browser_preview = False
                            except ValueError as error:
                                raise SystemExit('PREVIEW_BLOCKED; build artifact preserved, installation skipped: ' + str(error))
                        command = [sys.executable, str(Path(__file__).with_name('simulator.py')), '--app', app['app'],
                                   '--udid', a.udid, '--run', '--preview-owner', str(project),
                                   '--screenshot', a.shot or str(session / 'screen.png'),
                                   '--developer-dir', env['DEVELOPER_DIR']]
                        if a.export_dir:
                            command += ['--export-dir', str(a.export_dir)]
                        if a.boot:
                            command.append('--boot')
                        result = subprocess.run(command, env=env, check=False,
                                                capture_output=a.browser_preview, text=a.browser_preview)
                        preview = None
                        if a.browser_preview:
                            verification_log = session / 'verification.log'
                            verification_log.write_text((result.stdout or '') + (result.stderr or ''))
                            print('VERIFY_LOG=' + str(verification_log), flush=True)
                            for line in result.stdout.splitlines():
                                try:
                                    value = json.loads(line)
                                except json.JSONDecodeError:
                                    value = None
                                if isinstance(value, dict) and 'kimiPreview' in value:
                                    preview = value['kimiPreview']
                            if result.stderr:
                                print(result.stderr, file=sys.stderr, end='', flush=True)
                            if not result.returncode:
                                print('VERIFY_OK ' + json.dumps({
                                    'udid': a.udid, 'bundleId': app['bundle_id'],
                                    'screenshot': a.shot or str(session / 'screen.png'),
                                }, ensure_ascii=False), flush=True)
                        if result.returncode:
                            raise SystemExit('VERIFY_FAIL; build artifact preserved, see BUILD_OK')
                        if a.run and not a.browser_preview:
                            try:
                                simulator_app = open_native_simulator(a.udid, env, min(30, remaining_timeout()))
                                print(json.dumps({'nativePreview': native_preview_receipt(a.udid, simulator_app, app['bundle_id'])}), flush=True)
                            except (OSError, ValueError, subprocess.TimeoutExpired) as error:
                                print('NATIVE_PREVIEW_UNAVAILABLE ' + str(error), flush=True)
                        if a.browser_preview:
                            if not preview:
                                print('PREVIEW_UNAVAILABLE verification receipt was missing; running app preserved', flush=True)
                                try:
                                    simulator_app = open_native_simulator(a.udid, env, remaining_timeout())
                                    print(json.dumps({'nativePreview': native_preview_receipt(a.udid, simulator_app, app['bundle_id'])}), flush=True)
                                except (OSError, ValueError, subprocess.TimeoutExpired) as error:
                                    print('NATIVE_PREVIEW_UNAVAILABLE ' + str(error), flush=True)
                                return
                            try:
                                # Reserve time to expose the native viewer even
                                # when the optional browser consumes its budget.
                                print(start_browser_preview(app, a.udid, env, preview.get('archivePath'), owner=project,
                                                            timeout=min(60, max(0, remaining_timeout() - 15))), flush=True)
                            except (OSError, ValueError, subprocess.TimeoutExpired) as error:
                                print('PREVIEW_UNAVAILABLE running app preserved: ' + str(error), flush=True)
                                if 'Another preview owns this device' not in str(error):
                                    try:
                                        simulator_app = open_native_simulator(a.udid, env, remaining_timeout())
                                        print(json.dumps({'nativePreview': native_preview_receipt(a.udid, simulator_app, app['bundle_id'])}), flush=True)
                                    except (OSError, ValueError, subprocess.TimeoutExpired) as native_error:
                                        print('NATIVE_PREVIEW_UNAVAILABLE ' + str(native_error), flush=True)
                except PreviewOwnershipError as error:
                    raise SystemExit('PREVIEW_BLOCKED; build artifact preserved, installation skipped: ' + str(error))
        finally:
            fcntl.flock(lock_file.fileno(), fcntl.LOCK_UN)


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, KeyError) as exc:
        raise SystemExit('BUILD_FAIL ' + str(exc))
