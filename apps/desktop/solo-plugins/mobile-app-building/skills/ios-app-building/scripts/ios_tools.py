"""Process-local Xcode selection and bounded commands; never change xcode-select."""
import os
import signal
import subprocess
from contextlib import nullcontext
from pathlib import Path


def xcode_env(developer_dir=None):
    env = os.environ.copy()
    # Kimi Work's selected Xcode wins so the emitted receipt's developerDir matches
    # what Work compares against; plain DEVELOPER_DIR/XCODE_PATH are the local fallbacks.
    explicit = developer_dir or env.get('KIMI_XCODE_DEVELOPER_DIR') or env.get('DEVELOPER_DIR') or env.get('XCODE_PATH')
    candidates = [explicit] if explicit else ['/Applications/Xcode.app/Contents/Developer']
    if not explicit:
        try:
            selected = subprocess.run(['xcode-select', '-p'], check=False, capture_output=True, text=True, timeout=10)
            if selected.returncode == 0:
                candidates.insert(0, selected.stdout.strip())
        except (OSError, subprocess.TimeoutExpired):
            pass
    for candidate in candidates:
        path = Path(candidate).expanduser()
        if path.suffix == '.app':
            path /= 'Contents/Developer'
        if (path / 'usr/bin/xcodebuild').is_file():
            env['DEVELOPER_DIR'] = str(path.resolve())
            return env
    raise ValueError('Full Xcode is required; specify it with --developer-dir or DEVELOPER_DIR. The native source target is preserved — never silently switch to a PWA/Theos.')


def run(argv, env, timeout=120, log=None):
    """Preserve full logs and stop this command's process group on timeout."""
    with (Path(log).open('w') if log else nullcontext(subprocess.PIPE)) as stream:
        p = subprocess.Popen(argv, env=env, text=True, stdout=stream,
                             stderr=subprocess.STDOUT if log else subprocess.PIPE, start_new_session=True)
        try:
            out, err = p.communicate(timeout=timeout)
        except (subprocess.TimeoutExpired, KeyboardInterrupt):
            os.killpg(p.pid, signal.SIGTERM)
            try:
                p.communicate(timeout=5)
            except subprocess.TimeoutExpired:
                os.killpg(p.pid, signal.SIGKILL)
                p.communicate()
            raise ValueError(f'Command timed out/interrupted: {argv[0]}; log {log}') from None
        if p.returncode:
            detail = f'Full log: {log}' if log else (err or out or '').strip()[-3000:]
            raise ValueError(f'Command failed exit={p.returncode}: {argv[0]}; {detail}')
        return out or ''
