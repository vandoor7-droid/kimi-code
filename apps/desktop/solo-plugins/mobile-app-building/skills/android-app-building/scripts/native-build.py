#!/usr/bin/env python3
"""Build an existing Gradle project; only install when explicitly requested."""
import argparse
import hashlib
import json
import os
import re
import signal
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from android_tools import AndroidError, build_environment, discover
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "mobile-app-preview/scripts"))
from preview_ownership import project_build_lease


def gradle_command(project, task, platform=None):
    windows = (platform or os.name) == "nt"
    wrapper = project / ("gradlew.bat" if windows else "gradlew")
    if not wrapper.is_file():
        raise AndroidError("project has no Gradle wrapper; keep the existing project's own build setup")
    return (["cmd.exe", "/d", "/c", str(wrapper)] if windows else ["bash", str(wrapper)]) + [task, "--no-daemon"]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("project")
    parser.add_argument("prefix", nargs="?", help="Compatibility: specifying a screenshot prefix requests verification")
    parser.add_argument("--verify", action="store_true")
    parser.add_argument("--browser-preview", action="store_true", help="Start the standalone plugin preview after verification")
    parser.add_argument("--no-browser-preview", action="store_true", help="Verify with the native window only")
    parser.add_argument("--serial")
    parser.add_argument("--offline", action="store_true")
    parser.add_argument("--task", default=":app:assembleDebug")
    parser.add_argument("--metadata", default="app/build/outputs/apk/debug/output-metadata.json")
    parser.add_argument("--timeout", type=int, default=1800, help="Gradle build deadline in seconds (default: 1800)")
    args = parser.parse_args()
    if args.timeout < 1:
        parser.error('--timeout must be positive')
    if args.browser_preview and not (args.verify or args.prefix):
        parser.error('--browser-preview requires --verify or a screenshot prefix')
    if args.browser_preview and args.no_browser_preview:
        parser.error('--browser-preview and --no-browser-preview are mutually exclusive')
    project = Path(args.project).resolve(strict=True)
    gradle_command(project, args.task)
    with project_build_lease(project, args.timeout):
        build(args, project)


def build(args, project):
    tools = discover(project)
    env = build_environment(tools)
    env.update(PYTHONUTF8="1", PYTHONIOENCODING="utf-8")
    command = gradle_command(project, args.task)
    if args.offline:
        command.append("--offline")
    outputs = project / ".android-build"
    outputs.mkdir(exist_ok=True)
    session = Path(tempfile.mkdtemp(prefix="run-", dir=outputs))
    log = session / "build.log"
    print(f"building {args.task}; log {log}", flush=True)
    with log.open("w") as stream:
        process = subprocess.Popen(command, cwd=project, env=env, stdout=stream,
                                   stderr=subprocess.STDOUT,
                                   start_new_session=os.name != 'nt',
                                   creationflags=subprocess.CREATE_NEW_PROCESS_GROUP if os.name == 'nt' else 0)
        try:
            returncode = process.wait(timeout=args.timeout)
        except subprocess.TimeoutExpired:
            if os.name == 'nt':
                try:
                    subprocess.run(['taskkill', '/PID', str(process.pid), '/T', '/F'], check=False,
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                finally:
                    if process.poll() is None:
                        process.kill()
            else:
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
            process.wait()
            raise AndroidError(f"Gradle timed out after {args.timeout}s, see {log}; no old APK will be installed")
    if returncode:
        raise AndroidError(f"Gradle exit={returncode}, see {log}; no old APK will be installed")
    metadata_path = (project / args.metadata).resolve(strict=True)
    data = json.loads(metadata_path.read_text())
    elements = data.get("elements", [])
    if len(elements) != 1:
        raise AndroidError("zero or multiple APK outputs; deliver per the project's split-APK scheme, never pick one arbitrarily")
    apk = (metadata_path.parent / elements[0]["outputFile"]).resolve(strict=True)
    if not apk.is_file() or apk.suffix != ".apk" or not apk.stat().st_size:
        raise AndroidError("the build did not produce a valid APK file")
    source_apk = apk
    apk = session / source_apk.name
    shutil.copyfile(source_apk, apk)
    (session / "output-metadata.json").write_text(json.dumps(data, ensure_ascii=False, indent=2))
    package = data["applicationId"]
    receipt = {"apk": str(apk), "source_apk": str(source_apk), "package": package, "task": args.task, "build_log": str(log),
               "sha256": hashlib.sha256(apk.read_bytes()).hexdigest(), "rendering": "unverified"}
    (session / "build-receipt.json").write_text(json.dumps(receipt, ensure_ascii=False, indent=2))
    print("BUILD_OK " + json.dumps(receipt, ensure_ascii=False), flush=True)
    if args.verify or args.prefix:
        try:
            verify(args, project, env, apk, package)
        except (AndroidError, OSError, ValueError, subprocess.CalledProcessError) as e:
            raise SystemExit("VERIFY_FAIL built APK kept; " + str(e))


def verify(args, project, env, apk, package):
    scripts = Path(__file__).parent
    if not discover(project)["adb"]:
        print("VERIFY_UNAVAILABLE APK built; install Android platform-tools or connect a device before verifying", flush=True)
        return
    serial_args = ["--preview-owner", str(project)]
    # Browser streaming does not require a desktop window. Preserve an already
    # running headless device; request a window only for explicit native work.
    selected_serial = args.serial or env.get('AAO_SERIAL') or env.get('ANDROID_SERIAL')
    if args.no_browser_preview and (not selected_serial or selected_serial.startswith('emulator-')):
        serial_args.append("--window")
    if args.serial:
        serial_args += ["--serial", args.serial]
    device = subprocess.run([sys.executable, str(scripts / "emulator-ensure.py"), *serial_args],
                            env=env, check=False, capture_output=True, text=True,
                            encoding="utf-8", errors="replace")
    if device.returncode:
        reason = (device.stderr or device.stdout).strip()
        if reason.startswith("DEVICE_UNAVAILABLE "):
            print("VERIFY_UNAVAILABLE APK built; " + reason.removeprefix("DEVICE_UNAVAILABLE "), flush=True)
            return
        raise AndroidError(reason)
    print(device.stdout, end="", flush=True)
    match = re.search(r"(?m)^DEVICE=(\S+)", device.stdout)
    if not match:
        raise AndroidError("device selector did not return a serial")
    serial_args = ["--serial", match.group(1)]
    if args.prefix:
        prefix = args.prefix
    else:
        evidence_dir = project.parent / (project.name + "-verification")
        evidence_dir.mkdir(parents=True, exist_ok=True)
        prefix = str(Path(tempfile.mkdtemp(prefix="run-", dir=evidence_dir)) / "screen")
    browser_args = ["--preview-owner", str(project)]
    if args.browser_preview:
        browser_args.append("--browser-preview")
    if args.no_browser_preview:
        browser_args.append("--no-browser-preview")
    subprocess.run([sys.executable, str(scripts / "apk-verify.py"), str(apk), package, prefix, *serial_args, *browser_args], env=env, check=True)


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8")
    try:
        main()
    except (AndroidError, OSError, ValueError, KeyError, subprocess.CalledProcessError) as e:
        raise SystemExit("BUILD_FAIL " + str(e))
