#!/usr/bin/env python3
"""Check only the tools required by the requested desktop workflow."""

import argparse
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

from android_tools import AndroidError, discover, host_executable

sys.path.insert(
    0, str(Path(__file__).resolve().parents[2] / "mobile-app-preview/scripts")
)
from node_runtime import ensure_node, NodeRuntimeError  # noqa: E402
from environment_report import check, make_report, failed_report, text, emit_report
from environment_requirements import jdk_requirement, android_requirements, android_project_files


def parse_args():
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "mode", nargs="?", choices=["native", "twa", "device"], default="native"
    )
    parser.add_argument(
        "--project",
        type=Path,
        help="Existing project whose local.properties may select the SDK",
    )
    parser.add_argument(
        "--browser-preview",
        action="store_true",
        help="Also check preview Node; does not download or start a device",
    )
    parser.add_argument(
        "--json", action="store_true", help="Emit exactly one versioned report"
    )
    return parser.parse_args()


def _main(args):
    if args.mode == "twa" and sys.platform == "win32":
        message = "The bundled TWA workflow supports macOS/Linux only; do not install TWA dependencies on Windows."
        if args.json:
            emit_report(make_report("android", "twa", [check(
                "twa", text("TWA web wrapper", "TWA 网页封装"),
                text("Requires macOS or Linux", "需要 macOS 或 Linux"),
                "unavailable", detail=message,
            )], project=args.project))
            return 0
        print(message)
        return 1
    try:
        tools = discover(args.project)
    except (AndroidError, OSError, ValueError) as error:
        if not args.json:
            raise
        emit_report(
            failed_report(
                "android",
                "build" if args.mode == "native" else args.mode,
                str(error),
                args.project,
            )
        )
        return 0
    java_ok = sdk_ok = build_ok = False
    requirement = jdk_requirement(args.project) if args.mode != "device" else None
    jdk_major = requirement.recommended if requirement else None
    sdk_version, build_version = android_requirements(args.project) if args.project and args.mode != "device" else (None, None)
    existing_project = bool(android_project_files(args.project))
    java_major = None
    java_detail = None
    missing = []
    if args.mode != "device":
        if not tools["java_home"]:
            missing.append(
                f"Compatible JDK (recommended: {jdk_major})" if requirement else "JDK (version pending project configuration)"
            )
        else:
            p = subprocess.run(
                [
                    str(Path(tools["java_home"]) / "bin" / host_executable("java")),
                    "-version",
                ],
                check=False,
                capture_output=True,
                text=True,
                timeout=15,
            )
            match = re.search(r'version "(\d+)', p.stdout + p.stderr)
            if p.returncode or not match:
                raise ValueError("Could not read the selected Java runtime version; check JAVA_HOME before installing")
            java_major = int(match.group(1))
            java_ok = bool(requirement and requirement.accepts(java_major))
            if requirement and not java_ok:
                java_detail = (f"Selected JDK {java_major} is incompatible with {requirement.source}; "
                               f"accepted majors: {requirement.minimum}–{requirement.maximum}. "
                               f"Select an installed compatible JDK or install JDK {jdk_major} alongside it.")
                missing.append(java_detail)
        if requirement is None:
            java_detail = "JDK version is not determined yet; create or inspect the project Gradle wrapper, then recheck before choosing an installation version"
            if tools["java_home"]:
                missing.append(java_detail)
        sdk = Path(tools["sdk"]) if tools["sdk"] else None
        sdk_ok = bool(sdk and (
            (sdk / f"platforms/android-{sdk_version}/android.jar").is_file() if sdk_version
            else sdk and list(sdk.glob("platforms/*/android.jar"))
        ))
        build_ok = bool(sdk and (
            (sdk / "build-tools" / build_version / host_executable("aapt")).is_file() if build_version
            else sdk and list(sdk.glob("build-tools/*/" + host_executable("aapt")))
        ))
        if existing_project and (not sdk_version or not build_version):
            missing.append("Unresolved project SDK/Build Tools compatibility; inspect project configuration")
        if not sdk_ok:
            missing.append("the Android SDK Platform required by the project")
        if not build_ok:
            missing.append("Android SDK Build Tools")
    else:
        if not tools["adb"]:
            missing.append("platform-tools / adb")
    if args.mode == "twa":
        for tool in ["node", "bubblewrap", "expect"]:
            if not shutil.which(tool):
                missing.append(tool)
        if shutil.which("node"):
            version = subprocess.run(
                ["node", "--version"],
                check=False,
                capture_output=True,
                text=True,
                timeout=15,
            )
            if (
                version.returncode
                or int(version.stdout.strip().lstrip("v").split(".")[0]) < 18
            ):
                missing.append("Node.js 18+")
    preview_runtime = None
    if args.browser_preview:
        try:
            preview_runtime = {"status": "ready", "node": ensure_node(install=False)}
        except NodeRuntimeError as error:
            automatic = str(error).startswith("NODE_RUNTIME_SETUP_REQUIRED:")
            preview_runtime = {
                "status": "setup-required" if automatic else "unavailable",
                "automaticSetup": automatic,
                "reason": str(error),
            }
            if not automatic:
                missing.append(str(error))
    if args.json:
        required = args.mode != "device"
        sdk_packages = ([] if tools.get("sdk") else ["cmdline-tools;latest"])
        if sdk_version:
            sdk_packages.append("platforms;android-" + sdk_version)

        def state(ready):
            if not required:
                return "pending"
            return "ready" if ready else "missing"

        def sdk_state(ready, version):
            if required and ready and existing_project and version is None:
                return "pending"
            return state(ready)

        checks = [
            check(
                "java",
                text(f"JDK {java_major if java_ok else jdk_major}" if requirement else "JDK"),
                text(
                    "Compile source",
                    "编译源码",
                ),
                "pending" if required and tools["java_home"] and requirement is None else state(java_ok),
                required=required,
                detail=java_detail,
                requirement={"type": "jdk", "minimum": requirement.minimum, "maximum": requirement.maximum,
                             "recommended": requirement.recommended} if requirement else None,
            ),
            check(
                "sdk",
                text("Android SDK"),
                text("Build Android apps", "构建安卓应用"),
                sdk_state(sdk_ok, sdk_version),
                detail="Project SDK constraint is unresolved; do not treat any installed SDK as compatible" if existing_project and not sdk_version else None,
                required=required,
                requirement={"type": "android-sdk", "packages": sdk_packages} if sdk_version else {"type": "android-sdk", "packages": []},
            ),
            check(
                "build-tools",
                text("Android Build Tools"),
                text("Package the App", "打包应用"),
                sdk_state(build_ok, build_version),
                detail="Project Build Tools constraint is unresolved; inspect Gradle settings before building" if existing_project and not build_version else None,
                required=required,
                requirement={"type": "android-sdk", "packages": ["build-tools;" + build_version] if build_version else []},
            ),
            check(
                "device",
                text("Android ADB"),
                text(
                    "Run and debug apps",
                    "运行与调试",
                ),
                ("ready" if tools.get("adb") else "missing")
                if not required
                else "pending",
                required=not required,
                requirement={"type": "android-sdk", "packages": ["platform-tools"]},
            ),
        ]
        if args.mode == "twa":
            extras = [
                m
                for m in missing
                if m in ("node", "bubblewrap", "expect", "Node.js 18+")
            ]
            if sys.platform == "darwin":
                for tool, title, purpose in (
                    ("node", "Node.js 18+", text("Run wrapper tools", "运行封装工具")),
                    ("bubblewrap", "Bubblewrap CLI", text("Wrap a website as an Android app", "将网页封装为安卓应用")),
                    ("expect", "expect", text("Automate command-line interaction", "完成命令行交互")),
                ):
                    absent = tool in extras or (tool == "node" and "Node.js 18+" in extras)
                    checks.append(check(
                        "twa-" + tool, text(title), purpose, "missing" if absent else "ready",
                        requirement={"type": "twa-tool", "component": tool},
                    ))
            else:
                checks.append(check(
                    "twa", text("TWA tools"),
                    text("Explicitly requested web wrapper", "明确要求的网页封装"),
                    "missing" if extras else "ready", detail=", ".join(extras),
                ))
        if args.browser_preview and preview_runtime:
            checks.append(
                check(
                    "preview-runtime",
                    text("Preview Node"),
                    text("Optional browser preview", "可选浏览器预览"),
                    "ready" if preview_runtime["status"] == "ready" else "missing",
                    required=False,
                    detail=preview_runtime.get("reason"),
                )
            )
        purpose = "build" if args.mode == "native" else args.mode
        emit_report(
            make_report("android", purpose, checks, project=args.project, facts=tools)
        )
        return 0
    print(
        json.dumps(
            {
                "mode": args.mode,
                **tools,
                "missing": missing,
                "previewRuntime": preview_runtime,
                "rendering": "unverified",
                "note": "this check starts no device; platform/dependency versions are still settled by the project build",
            },
            ensure_ascii=False,
        )
    )
    print("ENV-CHECK: " + ("FAIL" if missing else "PASS"))
    return bool(missing)


def main():
    args = parse_args()
    try:
        return _main(args)
    except (AndroidError, OSError, ValueError, subprocess.SubprocessError) as error:
        if "--json" not in sys.argv:
            raise
        emit_report(
            failed_report(
                "android",
                "build" if args.mode == "native" else args.mode,
                str(error),
                args.project,
            )
        )
        return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (AndroidError, OSError, ValueError, subprocess.TimeoutExpired) as e:
        raise SystemExit("ENV-CHECK: FAIL " + str(e))
