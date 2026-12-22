#!/usr/bin/env python3
"""Check Xcode build prerequisites; simulator runtimes are a separate mode."""

import argparse
import json
import sys
import subprocess
from pathlib import Path

from ios_tools import xcode_env

sys.path.insert(
    0, str(Path(__file__).resolve().parents[2] / "mobile-app-preview/scripts")
)
from environment_report import check, make_report, text, emit_report
from environment_requirements import ios_runtime_requirement, version_tuple


def run(argv, env):
    # Read-only probes inherit the checker's process group. Kimi Work can then
    # cancel the whole check without orphaning xcodebuild/xcrun descendants.
    result = subprocess.run(argv, env=env, capture_output=True, text=True,
                            encoding="utf-8", errors="replace", timeout=10)
    if result.returncode:
        raise ValueError(f"Command failed exit={result.returncode}: {argv[0]}; {(result.stderr or result.stdout).strip()[-3000:]}")
    return result.stdout


def inspect(mode, developer_dir=None, project=None):
    supported = sys.platform == "darwin"
    checks = [
        check(
            "macos",
            text("macOS"),
            text("Local iOS build host", "本地 iOS 构建主机"),
            "ready" if supported else "unavailable",
        ),
        check(
            "xcode",
            text("Xcode"),
            text(
                "Build iOS apps",
                "构建 iOS 应用",
            ),
            "pending",
        ),
        check(
            "runtime",
            text("iOS Simulator runtime"),
            text(
                "Preview iOS apps",
                "预览 iOS 应用",
            ),
            "pending",
            required=mode == "simulator",
        ),
    ]
    raw = {}
    if not supported:
        checks[1] = check(
            "xcode", checks[1]["title"], checks[1]["purpose"], "unavailable"
        )
        checks[2] = check(
            "runtime",
            checks[2]["title"],
            checks[2]["purpose"],
            "unavailable",
            required=mode == "simulator",
        )
        error = "Local iOS build and Simulator are unsupported on this host; use macOS/Xcode. Source-only delivery is unbuilt and unverified."
        return (
            raw,
            make_report(
                "ios", mode, checks, project=project, developer_dir=developer_dir
            ),
            error,
        )
    try:
        env = xcode_env(developer_dir)
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        checks[1] = check(
            "xcode",
            text("Xcode"),
            checks[1]["purpose"],
            "missing" if isinstance(error, ValueError) else "error",
            detail=error,
            requirement={"type": "xcode"},
        )
        return (
            raw,
            make_report(
                "ios", mode, checks, project=project, developer_dir=developer_dir
            ),
            str(error),
        )
    # Shell-local selection may disappear on refresh; bind the resolved Xcode.
    developer_dir = env["DEVELOPER_DIR"]
    raw["developer_dir"] = developer_dir
    try:
        raw["xcode"] = run(["xcodebuild", "-version"], env).strip()
        raw["simulator_sdk"] = run(
            ["xcrun", "--sdk", "iphonesimulator", "--show-sdk-path"], env
        ).strip()
        checks[1] = check(
            "xcode", text("Xcode"), checks[1]["purpose"], "ready", detail=raw["xcode"]
        )
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        checks[1] = check(
            "xcode", text("Xcode"), checks[1]["purpose"], "error", detail=error
        )
        return (
            raw,
            make_report(
                "ios",
                mode,
                checks,
                project=project,
                facts={"developerDir": raw["developer_dir"]},
                developer_dir=developer_dir,
            ),
            str(error),
        )
    error = None
    if mode == "simulator":
        try:
            runtimes = json.loads(
                run(["xcrun", "simctl", "list", "runtimes", "-j"], env)
            )["runtimes"]
            requirement = ios_runtime_requirement(developer_dir, project)
            minimum = requirement.get("deploymentTarget", requirement.get("sdkVersion", "0"))
            raw["runtimes"] = [
                r["identifier"]
                for r in runtimes
                if r.get("isAvailable") and ".iOS-" in r["identifier"]
                and version_tuple(r.get("version") or r["identifier"].split(".iOS-")[-1].replace("-", ".")) >= version_tuple(minimum)
            ]
            state = "ready" if raw["runtimes"] else "missing"
            if not raw["runtimes"]:
                error = "No available iOS runtime; builds can still proceed, but runtime verification needs the matching runtime installed"
            checks[2] = check(
                "runtime",
                checks[2]["title"],
                checks[2]["purpose"],
                state,
                requirement=requirement,
            )
        except (OSError, ValueError, KeyError, subprocess.SubprocessError) as exc:
            error = str(exc)
            checks[2] = check(
                "runtime", checks[2]["title"], checks[2]["purpose"], "error", detail=exc
            )
    facts = {
        "developerDir": raw["developer_dir"],
        "sdk": raw["simulator_sdk"],
        "runtimes": raw.get("runtimes", []),
        "deviceSelection": "not-checked; select or create a task-owned device before running",
    }
    return (
        raw,
        make_report(
            "ios",
            mode,
            checks,
            project=project,
            facts=facts,
            developer_dir=developer_dir,
        ),
        error,
    )


def main():
    p = argparse.ArgumentParser()
    p.add_argument("mode", nargs="?", choices=["build", "simulator"], default="build")
    p.add_argument("--developer-dir")
    p.add_argument("--project")
    p.add_argument(
        "--json",
        action="store_true",
        help="Emit exactly one versioned report, including missing/error states",
    )
    a = p.parse_args()
    raw, report, error = inspect(a.mode, a.developer_dir, a.project)
    if a.json:
        emit_report(report)
        return 0
    if error:
        raise ValueError(error)
    print(json.dumps(raw, ensure_ascii=False, indent=2))
    print("env-check: PASS")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, ValueError, KeyError, subprocess.SubprocessError) as exc:
        raise SystemExit("env-check: FAIL " + str(exc))
