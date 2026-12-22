#!/usr/bin/env python3
"""Install a named APK on one chosen device and collect reviewable evidence."""
import argparse
import hashlib
import json
import math
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

from android_tools import AndroidError, EMULATOR_BOOT_TIMEOUT, adb, discover, package_id, select_device
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "mobile-app-preview/scripts"))
from preview_ownership import claim_android_device, device_lease  # noqa: E402
from node_runtime import ensure_node, node_environment  # noqa: E402
from managed_operation import run_child
from operation_budget import operation_budget, remaining_timeout  # noqa: E402


class NativeFallbackDeferred(AndroidError):
    """An owned headless restart needs its own boot budget."""


def verify_launch(launch, tools, serial, component):
    """A wait timeout is inconclusive; inspect the exact resumed Activity once."""
    if not re.search(r"(?im)^\s*(Error|Exception)", launch):
        if re.search(r"(?m)^Status:\s*ok\b", launch):
            return {"status": "wait-confirmed"}
        if re.search(r"(?m)^Status:\s*timeout\b", launch):
            state = adb(tools, ["shell", "dumpsys", "activity", "activities"], serial=serial, timeout=15)
            package, activity = component.split("/", 1)
            expected = package + "/" + (package + activity if activity.startswith(".") else activity)
            top = [line for line in state.splitlines() if re.search(r"\btopResumedActivity\s*[:=]", line)]
            resumed = top or [line for line in state.splitlines()
                              if re.search(r"\b(?:mResumedActivity|ResumedActivity)\s*[:=]", line)]
            components = {pkg + "/" + (pkg + name if name.startswith(".") else name)
                          for line in resumed for pkg, name in re.findall(r"([\w.]+)/([\w.$]+)", line)}
            if components == {expected}:
                return {"status": "foreground-confirmed", "warning": "activity-start-wait-timeout"}
    raise AndroidError("launch failed: " + launch.strip())


def open_native_fallback(tools, serial, component, package, preview_owner, apk, payload_sha256):
    """Show the owned native window; restore only a known, verified APK."""
    if apk is None:
        kind = adb(tools, ['emu', 'avd', 'windowtype'], serial=serial, timeout=5)
        if not re.search(r'(?m)^windowtype=(?:qt|window)\s*$', kind):
            raise NativeFallbackDeferred(
                'no verified APK is attached; refusing a headless restart that could not restore the App. '
                'Use an already visible owned emulator window or start the preview with its verified APK')
    available = remaining_timeout(EMULATOR_BOOT_TIMEOUT + 120)
    # A fresh window boot needs 240s plus preflight/cleanup, outside the
    # ordinary verification budget. Do not stop a running device to discover this.
    if available < 300:
        kind = adb(tools, ['emu', 'avd', 'windowtype'], serial=serial, timeout=5)
        if not re.search(r'(?m)^windowtype=(?:qt|window)\s*$', kind):
            raise NativeFallbackDeferred(
                'native window needs a separate emulator-ensure call with --window --foreground, '
                'the same --serial and --preview-owner; relaunch the verified App afterwards')
    command = [sys.executable, str(Path(__file__).with_name("emulator-ensure.py")),
               "--serial", serial, "--window", "--foreground", "--preview-owner", str(preview_owner), "--watch-parent"]
    # Leave time for preflight and the owned headless-to-window transition in
    # addition to the helper's bounded boot wait.
    result = run_child(command, parent_pipe=True, capture_output=True, text=True, encoding="utf-8", errors="replace",
                            timeout=remaining_timeout(EMULATOR_BOOT_TIMEOUT + 120))
    if result.returncode:
        raise AndroidError((result.stderr or result.stdout).strip())
    device_line = next((line for line in result.stdout.splitlines()
                        if re.match(r"^DEVICE=" + re.escape(serial) + r"(?:\s|$)", line)), "")
    if not device_line:
        raise AndroidError("native emulator did not return the selected device")
    restarted = bool(re.search(r"\bmode=window(?:[;)]|$)", device_line))
    if not restarted and "native emulator window already available" not in device_line:
        raise AndroidError("native emulator did not confirm a visible window")
    if apk is None:
        if restarted:
            raise AndroidError("cannot restore and verify the App after a restart without its verified APK")
        focused = 'NATIVE_FOREGROUND_REQUESTED ' + serial in result.stdout
        print(('NATIVE_FOREGROUND_REQUESTED ' if focused else 'NATIVE_FOREGROUND_UNAVAILABLE ') + serial, flush=True)
        return {"status": "window-only", "foreground": "requested" if focused else "unverified",
                "appVerification": "unverified-no-artifact", "rendering": "unverified", "interaction": "unverified"}
    if restarted:
        # AVD restart can restore a snapshot from before this run's install.
        # Install only our immutable evidence APK back onto the same serial;
        # the ordinary -r update preserves app data and never uninstalls it.
        if hashlib.sha256(apk.read_bytes()).hexdigest() != payload_sha256 or package_id(apk, tools) != package:
            raise AndroidError("verified APK artifact changed before native restart install")
        installed = adb(tools, ["install", "-r", str(apk)], serial=serial, timeout=180)
        if not re.search(r"(?m)^Success\s*$", installed):
            raise AndroidError("native emulator did not confirm APK reinstall: " + installed.strip())
        if hashlib.sha256(apk.read_bytes()).hexdigest() != payload_sha256:
            raise AndroidError("verified APK artifact changed during native restart install")
        resolved = adb(tools, ["shell", "cmd", "package", "resolve-activity", "--brief", package], serial=serial)
        current_component = next((line.strip() for line in reversed(resolved.splitlines())
                                  if re.fullmatch(re.escape(package) + r"/[\w.$]+", line.strip())), None)
        if current_component != component:
            raise AndroidError("reinstalled APK does not resolve the previously verified launch Activity")
    launch = adb(tools, ["shell", "am", "start", "-W", "-n", component], serial=serial, timeout=60)
    launch_verification = verify_launch(launch, tools, serial, component)
    listing = adb(tools, ["shell", "ps", "-A"], serial=serial)
    process_names = [fields[-1] for line in listing.splitlines() if (fields := line.split())]
    if not any(name == package or name.startswith(package + ":") for name in process_names):
        raise AndroidError("native emulator opened but app process did not survive relaunch")
    print("NATIVE_PREVIEW_OPEN " + serial + " " + package, flush=True)
    focused = 'NATIVE_FOREGROUND_REQUESTED ' + serial in result.stdout
    print(('NATIVE_FOREGROUND_REQUESTED ' if focused else 'NATIVE_FOREGROUND_UNAVAILABLE ') + serial, flush=True)
    return {"status": "launched", "launchVerification": launch_verification,
            "foreground": "requested" if focused else "unverified",
            "rendering": "unverified", "interaction": "unverified"}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("apk")
    parser.add_argument("package")
    parser.add_argument("prefix")
    parser.add_argument("--serial")
    parser.add_argument("--wait", type=float, default=3)
    parser.add_argument("--timeout", type=float, default=240,
                        help="Total verification budget in seconds, including dependency preparation (default: %(default)s)")
    parser.add_argument("--browser-preview", action="store_true",
                        help="Use the default browser preview with native fallback")
    parser.add_argument("--no-browser-preview", action="store_true", help="Skip the browser attempt and foreground the native window")
    parser.add_argument("--preview-owner", help="Stable project path for replacing this project's earlier preview")
    args = parser.parse_args()
    if args.browser_preview and args.no_browser_preview:
        parser.error('--browser-preview and --no-browser-preview are mutually exclusive')
    args.browser_preview = not args.no_browser_preview
    if args.wait < 0 or args.wait > 60:
        raise AndroidError("--wait must be within 0-60 seconds")
    if not math.isfinite(args.timeout) or args.timeout <= 0:
        parser.error('--timeout must be a finite positive number')
    with operation_budget(args.timeout):
        run_verification(args)


def run_verification(args):
    apk = Path(args.apk).resolve(strict=True)
    if not apk.is_file() or apk.suffix.lower() != ".apk":
        raise AndroidError("an APK file is required")
    tools = discover()
    if package_id(apk, tools) != args.package:
        raise AndroidError("the given package does not match the APK; nothing was installed")
    serial = select_device(tools, args.serial)
    if not serial.startswith("emulator-") and not (args.serial or os.environ.get("AAO_SERIAL") or os.environ.get("ANDROID_SERIAL")):
        raise AndroidError("physical device verification requires an explicit --serial (or AAO_SERIAL/ANDROID_SERIAL)")
    preview_owner = (Path(args.preview_owner).resolve() if args.preview_owner else
                     apk.parent / f".kimi-preview-{args.package}")
    with device_lease(serial, preview_owner):
        claim_android_device(serial, preview_owner, tools["adb"])
        verify_apk(args, apk, tools, serial, preview_owner)


def verify_apk(args, apk, tools, serial, preview_owner):
    browser_unavailable = None
    try:
        is_emulator = adb(tools, ["shell", "getprop", "ro.kernel.qemu"], serial=serial).strip() == "1"
    except (AndroidError, OSError, subprocess.SubprocessError) as error:
        is_emulator = False
        if args.browser_preview:
            browser_unavailable = "emulator identity could not be checked: " + str(error)
    if args.browser_preview:
        if not is_emulator and not browser_unavailable:
            browser_unavailable = "the selected Android device is not an emulator"
        if browser_unavailable:
            args.browser_preview = False
            print("PREVIEW_UNAVAILABLE " + browser_unavailable + "; ADB verification continues", flush=True)
    prefix = Path(args.prefix).absolute()
    paths = {name: Path(str(prefix) + suffix) for name, suffix in
             [("screenshot", ".png"), ("ui_tree", ".xml"), ("receipt", ".json")]}
    artifact_dir = Path(str(prefix) + "-artifact")
    paths["artifact"] = artifact_dir / apk.name
    if any(p.exists() or p.is_symlink() for p in paths.values()) or artifact_dir.exists() or artifact_dir.is_symlink():
        raise AndroidError("evidence paths already exist; use a new prefix — old screenshots are never overwritten")
    prefix.parent.mkdir(parents=True, exist_ok=True)
    artifact_dir.mkdir()
    # Preserve the exact APK installed, so subsequent Gradle builds cannot change this artifact.
    source_apk = apk
    shutil.copyfile(apk, paths["artifact"])
    apk = paths["artifact"].resolve(strict=True)
    if package_id(apk, tools) != args.package:
        raise AndroidError("the APK changed while preparing its artifact; nothing was installed")
    payload_sha256 = hashlib.sha256(apk.read_bytes()).hexdigest()
    if args.browser_preview:
        try:
            preview_node = ensure_node(deadline=time.monotonic() + remaining_timeout(60))
            check = [preview_node, str(Path(__file__).resolve().parents[2] / "mobile-app-preview/scripts/preview.mjs"),
                     "check", "--platform", "android", "--device", serial,
                     "--artifact", str(apk), "--owner", str(preview_owner)]
            result = subprocess.run(check, env=node_environment(preview_node, {**os.environ, "AAO_ADB": tools["adb"]}),
                                    capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=remaining_timeout(30))
        except (OSError, subprocess.TimeoutExpired) as error:
            browser_unavailable = "browser preview prerequisites unavailable: " + str(error)
            args.browser_preview = False
            print("PREVIEW_UNAVAILABLE " + browser_unavailable + "; ADB verification continues", flush=True)
        else:
            if result.returncode:
                reason = result.stderr.strip() or result.stdout.strip() or "preview check failed"
                if "Another preview owns this device" in reason:
                    raise AndroidError("standalone preview device is unavailable before install: " + reason)
                browser_unavailable = "browser preview prerequisites unavailable: " + reason
                args.browser_preview = False
                print("PREVIEW_UNAVAILABLE " + browser_unavailable + "; ADB verification continues", flush=True)
    print(f"installing {apk} -> {serial}", flush=True)
    adb(tools, ["install", "-r", str(apk)], serial=serial, timeout=180)
    print("VERIFY_STAGE installed " + serial, flush=True)
    resolved = adb(tools, ["shell", "cmd", "package", "resolve-activity", "--brief", args.package], serial=serial)
    component = next((line.strip() for line in reversed(resolved.splitlines())
                      if re.fullmatch(re.escape(args.package) + r"/[\w.$]+", line.strip())), None)
    if not component:
        raise AndroidError("cannot resolve the target package's launch Activity; a Launcher screenshot is not an app launch")
    launch = adb(tools, ["shell", "am", "start", "-W", "-a", "android.intent.action.MAIN",
                         "-c", "android.intent.category.LAUNCHER", "-n", component], serial=serial, timeout=60)
    launch_verification = verify_launch(launch, tools, serial, component)
    print("VERIFY_STAGE launched " + component, flush=True)
    time.sleep(remaining_timeout(args.wait))
    scripts = Path(__file__).parent
    env = dict(os.environ, AAO_ADB=tools["adb"], PYTHONUTF8="1", PYTHONIOENCODING="utf-8")
    subprocess.run([sys.executable, str(scripts / "aao.py"), "screenshot", "-s", serial,
                    "-o", str(paths["screenshot"])], env=env, check=True, timeout=remaining_timeout(30))
    print("VERIFY_STAGE screenshot-captured " + str(paths["screenshot"]), flush=True)
    try:
        tree = subprocess.run([sys.executable, str(scripts / "aao.py"), "ui-tree", "-s", serial, "--raw"], check=False,
                              env=env, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=remaining_timeout(15))
    except subprocess.TimeoutExpired:
        tree = None
    tree_status = "captured" if tree is not None and tree.returncode == 0 else "unavailable"
    print("VERIFY_STAGE ui-tree-" + tree_status, flush=True)
    if tree_status == "captured":
        paths["ui_tree"].write_text(tree.stdout, encoding="utf-8")
    if hashlib.sha256(apk.read_bytes()).hexdigest() != payload_sha256:
        raise AndroidError("the installed APK artifact changed; no preview receipt was emitted")
    receipt = {"apk": str(apk), "source_apk": str(source_apk), "sha256": payload_sha256,
               "package": args.package, "serial": serial, "component": component,
               "launch_output": launch, "launchVerification": launch_verification, "screenshot": str(paths["screenshot"]),
               "ui_tree": tree_status, "capturePhase": "after-initial-launch-before-preview-or-native-fallback",
               "rendering": "unverified", "interaction": "unverified"}
    # A launched receipt is consumed as "the app is running" — verify the process
    # actually survived launch before emitting it. A dead process keeps the APK
    # and the evidence, but no success receipt. Match the ps process-name column,
    # not a substring or pidof: on at
    # least the Android 16 emulator image, toybox pidof false-negatives on some
    # package names even while /proc/<pid>/cmdline matches exactly.
    listing = adb(tools, ["shell", "ps", "-A"], serial=serial)
    process_names = [fields[-1] for line in listing.splitlines() if (fields := line.split())]
    alive = any(name == args.package or name.startswith(args.package + ":") for name in process_names)
    if not alive:
        raise AndroidError("app process is not running after launch; "
                           "APK and evidence preserved, no preview receipt emitted")
    paths["receipt"].write_text(json.dumps(receipt, ensure_ascii=False, indent=2), encoding="utf-8")
    preview = {"version": 1, "kind": "android-emulator" if is_emulator else "android-device", "status": "launched",
               "serial": serial, "applicationId": args.package, "apkPath": str(apk),
               "payloadSha256": payload_sha256, "title": source_apk.stem}
    if browser_unavailable:
        preview["browserPreview"] = {"status": "unavailable", "reason": browser_unavailable}
    if serial.startswith("emulator-"):
        try:
            avd_output = adb(tools, ["emu", "avd", "name"], serial=serial)
            avd_name = next((line.strip() for line in avd_output.splitlines()
                             if line.strip() and line.strip() != "OK"), "")
            if re.fullmatch(r"[A-Za-z0-9_.-]+", avd_name):
                preview["avdName"] = avd_name
        except (AndroidError, OSError, subprocess.SubprocessError):
            pass  # AVD identity is optional; native verification remains usable.
    if args.browser_preview:
        command = [preview_node, str(Path(__file__).resolve().parents[2] / "mobile-app-preview/scripts/preview.mjs"),
                   "start", "--platform", "android", "--device", serial,
                   "--artifact", str(apk), "--title", source_apk.stem, "--adb", tools["adb"],
                   "--owner", str(preview_owner)]
        print("VERIFY_STAGE preview-start " + serial, flush=True)
        try:
            result = subprocess.run(command, env=node_environment(preview_node, env), capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=remaining_timeout(90))
            if result.returncode:
                raise AndroidError(result.stderr.strip() or result.stdout.strip())
        except (AndroidError, OSError, subprocess.TimeoutExpired) as error:
            preview["browserPreview"] = {"status": "unavailable", "reason": str(error)}
            print("PREVIEW_UNAVAILABLE " + str(error) + "; ADB verification succeeded", flush=True)
            preview["evidencePhase"] = "before-native-fallback"
            try:
                preview["nativePreview"] = open_native_fallback(tools, serial, component, args.package, preview_owner, apk, payload_sha256)
            except (AndroidError, OSError, subprocess.TimeoutExpired) as native_error:
                status = "deferred" if isinstance(native_error, NativeFallbackDeferred) else "unavailable"
                preview.update(status="unavailable", nativePreview={"status": status, "reason": str(native_error)})
                print("NATIVE_PREVIEW_" + status.upper() + " " + str(native_error), flush=True)
            print(json.dumps({"kimiPreview": preview}, ensure_ascii=False), flush=True)
        else:
            print(result.stdout.strip(), flush=True)
    else:
        if is_emulator:
            preview["evidencePhase"] = "before-native-fallback"
            try:
                preview["nativePreview"] = open_native_fallback(tools, serial, component, args.package, preview_owner, apk, payload_sha256)
            except (AndroidError, OSError, subprocess.TimeoutExpired) as native_error:
                status = "deferred" if isinstance(native_error, NativeFallbackDeferred) else "unavailable"
                preview.update(status="unavailable", nativePreview={"status": status, "reason": str(native_error)})
                print("NATIVE_PREVIEW_" + status.upper() + " " + str(native_error), flush=True)
            print(json.dumps({"kimiPreview": preview}, ensure_ascii=False), flush=True)
        else:
            print("DEVICE_VERIFIED " + str(paths["receipt"]) + "; physical device has no simulator preview", flush=True)
    evidence_note = ("; captured before native fallback; current device preview unavailable"
                     if preview.get("nativePreview", {}).get("status") in {"unavailable", "deferred"} else
                     "; captured before native fallback; test the current native window separately"
                     if preview.get("evidencePhase") == "before-native-fallback" else
                     "; review the screenshot and test interactions before declaring a pass")
    print("EVIDENCE_CAPTURED " + str(paths["receipt"]) + evidence_note)


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8")
    try:
        main()
    except (AndroidError, OSError, ValueError, subprocess.CalledProcessError, subprocess.TimeoutExpired) as e:
        raise SystemExit("VERIFY_FAIL " + str(e))
