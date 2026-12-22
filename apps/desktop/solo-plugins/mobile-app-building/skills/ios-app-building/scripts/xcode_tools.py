"""On-demand iOS interaction/debug CLI; never registered as a session MCP server."""

import argparse
import hashlib
import json
import os
import sys
import tempfile
from pathlib import Path

from ios_tools import xcode_env

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "mobile-app-preview/scripts"))
from node_runtime import ensure_node, node_environment, npm_cli  # noqa: E402

PACKAGE = "xcodebuildmcp@2.7.0"
# Upstream CLI/daemon exposes all workflows regardless of enabledWorkflows.
# Restrict the callable workflows here; the config alone is not a CLI guard.
WORKFLOWS = ("ui-automation", "debugging")


def isolated_config(env, project, udid):
    # Reuse upstream CLI state only for this project/device/Xcode combination.
    # Do not load or overwrite the project's own .xcodebuildmcp configuration.
    identity = json.dumps([PACKAGE, str(project), udid, env["DEVELOPER_DIR"]])
    key = hashlib.sha256(identity.encode()).hexdigest()[:24]
    directory = Path(tempfile.gettempdir()) / f"kimi-ios-tools-{os.getuid()}" / key
    config_directory = directory / ".xcodebuildmcp"
    config_directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    descriptor, temporary = tempfile.mkstemp(dir=config_directory, prefix="config-")
    try:
        with os.fdopen(descriptor, "w") as output:
            json.dump({"schemaVersion": 1, "enabledWorkflows": list(WORKFLOWS),
                       "experimentalWorkflowDiscovery": False,
                       "disableXcodeAutoSync": True}, output)
        os.replace(temporary, config_directory / "config.yaml")
    finally:
        Path(temporary).unlink(missing_ok=True)
    env.update({
        "XCODEBUILDMCP_CWD": str(directory),
        "XCODEBUILDMCP_ENABLED_WORKFLOWS": ",".join(WORKFLOWS),
        "XCODEBUILDMCP_EXPERIMENTAL_WORKFLOW_DISCOVERY": "false",
        "XCODEBUILDMCP_DISABLE_XCODE_AUTO_SYNC": "true",
        "XCODEBUILDMCP_HEADLESS_LAUNCH": "1",
        "XCODEBUILDMCP_SENTRY_DISABLED": "true",
        # CLI reconnects on demand; unlike a hosted stdio MCP, idle exit is safe.
        "XCODEBUILDMCP_DAEMON_IDLE_TIMEOUT_MS": "600000",
    })
    env.pop("XCODEBUILDMCP_TEST_FORCE_TOOL_EXPOSURE", None)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", required=True, help="Existing .xcodeproj or .xcworkspace")
    parser.add_argument("--udid", required=True, help="Verified task-owned simulator UDID")
    parser.add_argument("--developer-dir")
    parser.add_argument("workflow", choices=(*WORKFLOWS, "daemon"))
    parser.add_argument("args", nargs=argparse.REMAINDER, help="CLI command and its flags; use --help")
    options = parser.parse_args(argv)
    if sys.platform != "darwin":
        parser.error("iOS interaction requires macOS; Android and WeChat do not use this command")
    project = Path(options.project).expanduser().resolve()
    if project.suffix not in (".xcodeproj", ".xcworkspace") or not project.is_dir():
        parser.error("--project must be an existing .xcodeproj or .xcworkspace")
    if options.workflow == "daemon" and options.args not in (["status"], ["stop"]):
        parser.error("only this task's daemon status/stop are supported")
    if any(arg.split("=", 1)[0] in ("--socket", "--profile", "--simulator-id", "--simulator-name")
           for arg in options.args):
        parser.error("use --project and --udid to select this task, not upstream target overrides")
    try:
        env = xcode_env(options.developer_dir)
        node = ensure_node(env=env, require_npm=True)
        env = node_environment(node, env)
        isolated_config(env, project, options.udid)
        command = [options.workflow, *options.args]
        # The CLI does not use MCP session defaults. Bind every device call explicitly.
        if (options.workflow == "ui-automation" or
                options.workflow == "debugging" and options.args[:1] == ["attach"]):
            if options.args and options.args[0] not in ("--help", "-h"):
                command.extend(["--simulator-id", options.udid])
        os.execvpe(node, [node, npm_cli(node, "npx"), "-y", PACKAGE, *command], env)
    except (OSError, ValueError) as error:
        print(f"iOS tools unavailable: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
