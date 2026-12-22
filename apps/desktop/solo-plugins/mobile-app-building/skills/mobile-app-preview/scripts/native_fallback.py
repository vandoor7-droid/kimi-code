"""Foreground the bound device; only relaunch an app with verified evidence."""

import argparse
import hashlib
import importlib.util
import json
import re
import sys
from pathlib import Path

from managed_operation import watch_parent, check_cancelled
from preview_ownership import device_lease, claim_android_device


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--platform", choices=["ios", "android"], required=True)
    parser.add_argument("--device", required=True)
    parser.add_argument("--owner", required=True)
    parser.add_argument("--artifact")
    parser.add_argument("--sha256")
    parser.add_argument("--bundle-id")
    parser.add_argument("--developer-dir")
    parser.add_argument("--watch-parent", action="store_true")
    args = parser.parse_args()
    if args.watch_parent:
        watch_parent()
    check_cancelled()
    skills = Path(__file__).resolve().parents[2]
    with device_lease(args.device, args.owner, platform=args.platform):
        if args.platform == "ios":
            sys.path.insert(0, str(skills / "ios-app-building/scripts"))
            from ios_tools import run, xcode_env
            from simulator import open_native_simulator, native_preview_receipt

            env = xcode_env(args.developer_dir or None)
            if args.bundle_id:
                run(["xcrun", "simctl", "launch", args.device, args.bundle_id], env, 30)
            receipt = native_preview_receipt(
                args.device, open_native_simulator(args.device, env, 30), args.bundle_id
            )
            print(json.dumps({"foregroundRequested": True, "nativePreview": receipt}))
        else:
            scripts = skills / "android-app-building/scripts"
            sys.path.insert(0, str(scripts))
            from android_tools import adb, discover, package_id

            spec = importlib.util.spec_from_file_location(
                "native_apk_verify", scripts / "apk-verify.py"
            )
            verifier = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(verifier)
            tools = discover()
            claim_android_device(args.device, args.owner, tools["adb"])
            apk = package = component = None
            if args.artifact:
                apk = Path(args.artifact).resolve(strict=True)
                if (
                    not args.sha256
                    or hashlib.sha256(apk.read_bytes()).hexdigest() != args.sha256
                ):
                    raise ValueError(
                        "preview APK payload changed; native fallback refused"
                    )
                package = package_id(apk, tools)
                resolved = adb(
                    tools,
                    ["shell", "cmd", "package", "resolve-activity", "--brief", package],
                    serial=args.device,
                )
                component = next(
                    (
                        s.strip()
                        for s in reversed(resolved.splitlines())
                        if re.fullmatch(re.escape(package) + r"/[\w.$]+", s.strip())
                    ),
                    None,
                )
                if not component:
                    raise ValueError("verified APK launch activity is unavailable")
            result = verifier.open_native_fallback(
                tools, args.device, component, package, args.owner, apk, args.sha256
            )
            if result["foreground"] != "requested":
                raise ValueError(
                    "native window exists but foreground activation was not confirmed"
                )
            print(json.dumps({"foregroundRequested": True, "nativePreview": result}))


if __name__ == "__main__":
    main()
