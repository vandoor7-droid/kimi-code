"""Read-only dependency evidence and project requirements; Work resolves installation packages."""

import argparse
import json
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

from environment_artifacts import classify_artifacts

SKILLS = Path(__file__).resolve().parents[2]
STATES = {"ready", "missing", "pending", "unavailable", "error"}


def text(en, zh=None):
    return {"en": en, "zh": zh or en}


def check(
    id, title, purpose, state, *, required=True, detail=None, requirement=None
):
    assert state in STATES
    value = {
        "id": id,
        "title": title,
        "purpose": purpose,
        "state": state,
        "required": required,
        "status": {
            "ready": text("Ready", "已就绪"),
            "missing": text("Setup required", "需要配置"),
            "pending": text("Not checked for this workflow", "当前流程未检查"),
            "unavailable": text("Unavailable on this host", "当前主机不支持"),
            "error": text("Check failed", "检查失败"),
        }[state],
    }
    if detail:
        value["detail"] = str(detail)[:500]
    if requirement is not None:
        value["requirement"] = requirement
    return value


def plugin_metadata():
    manifest = SKILLS.parent / "kimi.plugin.json"
    if not manifest.is_file():
        manifest = SKILLS.parent / "skill-assets/mobile-app-building/kimi.plugin.json"
    return json.loads(manifest.read_text(encoding="utf-8"))


def make_report(kind, purpose, checks, *, project=None, facts=None, developer_dir=None):
    metadata = plugin_metadata()
    version, plugin_name = metadata["version"], metadata["name"]
    # Context is descriptive only. Work never executes commands or trusts paths from this report.
    context = {
        "project": str(Path(project).resolve()) if project else str(Path.cwd()),
        "host": sys.platform,
    }
    if developer_dir:
        context["developerDir"] = developer_dir
    required = [c for c in checks if c["required"]]
    status = ("fail" if any(c["state"] == "missing" for c in required)
              else "pass" if required and all(c["state"] == "ready" for c in required)
              else None)
    return {
        "status": status,
        "type": "kimi.mobile-environment",
        "schemaVersion": 1,
        "provider": {"id": "mobile-app-building", "version": version, "name": plugin_name},
        "kind": kind,
        "purpose": purpose,
        "checkedAt": datetime.now(timezone.utc).isoformat(),
        "context": context,
        "checks": checks,
        "facts": facts or {},

    }


def emit_report(report):
    # Pretty printing stays below Shell's per-line truncation limit; report output is UTF-8 on Windows too.
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))


def failed_report(kind, purpose, error, project=None):
    return make_report(
        kind,
        purpose,
        [
            check(
                "environment",
                text("Environment check", "环境检查"),
                text("Read prerequisites for this task", "检查当前任务所需条件"),
                "error",
                detail=error,
            )
        ],
        project=project,
    )


def wechat_report(purpose, project=None):
    from node_runtime import NodeRuntimeError, ensure_node, node_environment

    try:
        node = ensure_node(install=False)
    except NodeRuntimeError as error:
        if not str(error).startswith("NODE_RUNTIME_SETUP_REQUIRED:"):
            raise
        # A cold portable-runtime cache is normal. Keep discovery read-only and
        # leave automatic preparation to the existing platform launcher.
        return make_report(
            "wechat",
            purpose,
            [
                check(
                    "node-runtime",
                    text("Plugin Node runtime", "插件 Node 运行时"),
                    text(
                        "Run plugin tools",
                        "运行插件工具",
                    ),
                    "pending",
                    detail=error,
                )
            ],
            project=project,
            facts={"automaticSetup": True, "ideDiscovery": "not-checked"},
        )
    output = subprocess.run(
        [node, str(SKILLS / "wechat-miniprogram-building/scripts/environment.js")],
        env=node_environment(node),
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=30,
    )
    if output.returncode:
        raise ValueError(output.stderr.strip() or "WeChat environment check failed")
    raw = json.loads(output.stdout)
    required = purpose == "preview"
    supported = raw["platform"] in ("darwin", "win32")

    def state(found):
        if not supported:
            return "unavailable"
        if found:
            return "ready"
        # A timed-out installation search cannot prove that a dependency is absent.
        return "error" if raw.get("ideDiscoveryError") else "missing"

    checks = [
        check(
            "ide",
            text("WeChat DevTools", "微信开发者工具"),
            text("Preview mini programs", "预览小程序"),
            state(raw.get("ideApp")),
            required=required,
            requirement={"type": "wechat-devtools", "component": "ide"},
        ),
        check(
            "cli",
            text("WeChat DevTools CLI", "微信开发者工具 CLI"),
            text("Debug mini programs", "调试小程序"),
            state(raw.get("ideCli")),
            required=required,
            requirement={"type": "wechat-devtools", "component": "cli", "repair": False},
        ),
    ]
    if checks[0]["state"] == "ready" and checks[1]["state"] == "missing":
        issue = raw.get("ideCliIssue") or {}
        reason = issue.get("reason")
        purpose_text = {
            "missing": text("Command-line component missing; reinstall DevTools", "命令行组件缺失，请重新安装开发者工具"),
            "permission": text("Command-line tool inaccessible; check permissions", "命令行工具无法访问，请检查权限"),
        }.get(reason, text("Could not check the command-line tool", "无法检查命令行工具"))
        checks[1] = check(
            "cli", text("WeChat DevTools CLI", "微信开发者工具 CLI"),
            purpose_text, "missing" if reason in ("missing", "permission") else "error", required=required,
            requirement={"type": "wechat-devtools", "component": "cli", "repair": reason == "permission"}
                if reason in ("missing", "permission") else None,
            detail=(f"IDE is already installed at {raw['ideApp']}. "
                    f"Bundled CLI check: {json.dumps(issue)}. "
                    "Recheck before changes. Use another usable installed CLI when available. "
                    "Only reinstall DevTools for a confirmed missing bundled file; "
                    "repair access permissions for permission failures, and diagnose other errors without reinstalling. "
                    "Service-port availability was not tested."),
        )
    preview = raw["browserPreview"]
    # Eligibility never claims a rendered/interactive App; native IDE remains a valid fallback.
    checks.append(
        check(
            "preview",
            text("Browser mirror", "浏览器镜像"),
            text(
                "Optional preview route; rendering remains unverified",
                "可选预览方式，画面与交互仍待验证",
            ),
            "pending" if preview["status"] == "eligible" else "unavailable",
            required=False,
            detail="eligible; rendering unverified"
            if preview["status"] == "eligible"
            else preview.get("reason"),
        )
    )
    return make_report("wechat", purpose, checks, project=project, facts=raw)


def bind_artifacts(report, artifacts):
    """Explicit delivery association; never infer a project from an archive name."""
    if not artifacts:
        return report
    report["context"]["artifacts"] = artifacts
    report["context"]["artifactKinds"] = classify_artifacts(report["kind"], artifacts)
    return report


def delivered_artifact(path, kind):
    path = Path(path)
    if path.is_file():
        return True
    # Xcode source artifacts are bundles, unlike APKs and source ZIPs.
    marker = {".xcodeproj": "project.pbxproj", ".xcworkspace": "contents.xcworkspacedata"}.get(path.suffix)
    return bool(kind == "ios" and marker and path.is_dir() and (path / marker).is_file())


def main():
    parser = argparse.ArgumentParser(
        description="Read-only mobile environment check; stdout is exactly one JSON report."
    )
    parser.add_argument("kind", choices=["ios", "android", "wechat"])
    parser.add_argument(
        "--purpose",
        choices=["build", "simulator", "device", "preview", "twa"],
        default="build",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="Report mode (default; accepted for refresh commands)",
    )
    parser.add_argument("--project")
    parser.add_argument("--developer-dir")
    parser.add_argument("--register", action="store_true", help="Register delivered artifacts without checking; Work owns check scheduling")
    # Older Work reports request --refresh. Checks are always fresh now.
    parser.add_argument("--refresh", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument(
        "--artifact", action="append", default=[],
        help="Delivered file or iOS project/workspace bundle belonging to --project; repeat for multiple artifacts",
    )
    args = parser.parse_args()
    if args.register and not args.artifact:
        parser.error("--register requires --artifact")
    if args.artifact and not args.project:
        parser.error("--artifact requires an explicit --project")
    artifacts = list(dict.fromkeys(str(Path(path).resolve()) for path in args.artifact))
    if len(artifacts) > 32 or any(not delivered_artifact(path, args.kind) for path in artifacts):
        parser.error("--artifact must name existing delivered files or iOS project/workspace bundles (at most 32)")
    allowed = {
        "ios": {"build", "simulator"},
        "android": {"build", "device", "twa"},
        "wechat": {"build", "preview"},
    }
    if args.purpose not in allowed[args.kind]:
        parser.error(f"{args.kind} does not support purpose {args.purpose}")
    if args.developer_dir and args.kind != "ios":
        parser.error("--developer-dir is only supported for ios")
    def inspect():
        if args.kind == "wechat":
            try:
                return wechat_report(args.purpose, args.project)
            except (OSError, ValueError, subprocess.SubprocessError, RuntimeError) as error:
                return failed_report(args.kind, args.purpose, str(error), args.project)
        mode = "native" if args.kind == "android" and args.purpose == "build" else args.purpose
        command = [sys.executable, str(SKILLS / f"{args.kind}-app-building/scripts/env-check.py"), mode, "--json"]
        if args.project:
            command += ["--project", args.project]
        if args.developer_dir:
            command += ["--developer-dir", args.developer_dir]
        result = subprocess.run(command, check=True, stdout=subprocess.PIPE, text=True, encoding="utf-8")
        return json.loads(result.stdout)

    try:
        report = (make_report(args.kind, args.purpose, [], project=args.project,
                              developer_dir=args.developer_dir) if args.register else inspect())
    except subprocess.CalledProcessError as error:
        if error.stdout:
            sys.stdout.write(error.stdout)
        return error.returncode
    emit_report(bind_artifacts(report, artifacts))
    return 0
