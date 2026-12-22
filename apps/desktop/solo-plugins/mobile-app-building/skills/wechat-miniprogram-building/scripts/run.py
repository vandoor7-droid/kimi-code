"""Run bundled WeChat commands with the shared, automatically prepared Node."""
import argparse
import subprocess
import sys
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPTS.parents[1] / "mobile-app-preview/scripts"))
from node_runtime import ensure_node, node_environment  # noqa: E402

COMMANDS = {
    "environment": "environment.js",
    "setup": "setup.mjs",
    "compile": "compile.js",
    "open-ide": "open-ide.mjs",
    "recheck-preview": "recheck-preview.mjs",
    "browser-preview": "browser-preview.mjs",
    "preview": "preview.js",
}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=COMMANDS)
    parser.add_argument("args", nargs=argparse.REMAINDER)
    args = parser.parse_args()
    try:
        help_only = args.command in {"open-ide", "preview"} and args.args in (["--help"], ["-h"])
        node = ensure_node(require_npm=not help_only and (args.command in {"setup", "compile", "browser-preview", "recheck-preview"}))
        env = node_environment(node)
        # Static compilation prepares/reuses the same pinned compiler cache as
        # explicit setup. It never starts the IDE or requires account credentials.
        if args.command == "compile" and len(args.args) == 2:
            result = subprocess.call([node, str(SCRIPTS / "setup.mjs"), args.args[0]], env=env)
            if result:
                return result
        return subprocess.call([node, str(SCRIPTS / COMMANDS[args.command]), *args.args], env=env)
    except OSError as error:
        print(f"WECHAT_TOOL_UNAVAILABLE: {error}; source delivery remains available", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
