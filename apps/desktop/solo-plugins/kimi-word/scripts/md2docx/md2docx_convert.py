#!/usr/bin/env python3
"""Compatibility shim — forwards to the real converter script.

The real tool lives at skills/kimi-word/scripts/md2docx/md2docx_convert.py
under the plugin root, but models sometimes call
<plugin-root>/scripts/md2docx/md2docx_convert.py (dropping the doubled
skills/kimi-word segment) and hit Errno 2. This shim resolves the real
script relative to its own __file__ and re-executes it with the same
interpreter and arguments, so either path works identically.
Cross-platform: macOS, Linux, Windows.
"""

import os
import subprocess
import sys


def main():
    plugin_root = os.path.dirname(os.path.dirname(os.path.dirname(
        os.path.abspath(__file__))))
    real = os.path.join(plugin_root, 'skills', 'kimi-word', 'scripts',
                        'md2docx', 'md2docx_convert.py')
    if not os.path.isfile(real):
        print(
            "md2docx_convert.py shim: real script not found at:\n"
            f"  {real}\n"
            "Expected layout: <plugin-root>/skills/kimi-word/scripts/md2docx/md2docx_convert.py\n"
            "Locate it with: ls <plugin-root>/skills/*/scripts/md2docx/md2docx_convert.py\n"
            "If it is genuinely missing, reinstall the kimi-word plugin.",
            file=sys.stderr,
        )
        sys.exit(2)
    argv = [sys.executable, real] + sys.argv[1:]
    if sys.platform == 'win32':
        # os.execv on Windows is emulated by the CRT: it does not wait for the
        # child and does not propagate its exit code, so the harness would see
        # the shim exit 0 while the converter is still running (or failing).
        # subprocess.call blocks and forwards the exit code.
        sys.exit(subprocess.call(argv))
    # POSIX: real process replacement — exit code and signal behavior are the
    # child's by construction, with no wrapper process left behind.
    try:
        os.execv(sys.executable, argv)
    except OSError:
        # execv can be blocked in restricted environments — fall back to a
        # child process; the exit code still propagates.
        sys.exit(subprocess.call(argv))


if __name__ == "__main__":
    main()
