"""Shared, read-only tool discovery and bounded Android device commands."""

import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'mobile-app-preview/scripts'))
from operation_budget import remaining_timeout
from managed_operation import check_cancelled, run_child, cancellation_active

EMULATOR_BOOT_TIMEOUT = 600


def host_executable(name, platform=None):
    return name + ('.exe' if (platform or os.name) == 'nt' else '')


class AndroidError(Exception):
    pass


def run(args, timeout=30, **kwargs):
    if kwargs.get("text"):
        kwargs.setdefault("encoding", "utf-8")
        kwargs.setdefault("errors", "replace")
    try:
        check_cancelled()
        runner = run_child if cancellation_active() else subprocess.run
        p = runner(args, check=False, capture_output=True, timeout=remaining_timeout(timeout), **kwargs)
    except (OSError, subprocess.TimeoutExpired) as e:
        raise AndroidError(str(e)) from e
    if p.returncode:
        message = (p.stderr or p.stdout or b"")
        if isinstance(message, bytes):
            message = message.decode(errors="replace")
        raise AndroidError(f"command failed ({p.returncode}): {message[-2000:]}")
    return p.stdout


def executable(path):
    return bool(path and Path(path).is_file() and os.access(path, os.X_OK))


def project_sdk(project):
    """Read the usual Java-properties sdk.dir without executing project contents."""
    if project is None:
        return None
    try:
        text = (Path(project) / "local.properties").read_text()
    except FileNotFoundError:
        return None
    for line in text.splitlines():
        match = re.match(r"\s*sdk\.dir\s*[=:]\s*(.*)$", line)
        if match:
            raw = match.group(1).strip()
            # Java properties may escape backslashes; plain Windows paths are
            # also common in generated local.properties files.
            value = re.sub(r"\\([\\ :=])", r"\1", raw)
            path = Path(value).expanduser()
            if not path.is_absolute():
                path = Path(project) / path
            if not path.is_dir():
                raise AndroidError("sdk.dir in local.properties does not exist: " + str(path))
            return str(path.resolve())
    return None


def discover(project=None):
    home = Path.home()
    try:
        cfg = json.loads((home / ".bubblewrap/config.json").read_text())
    except (OSError, ValueError):
        cfg = {}
    if not isinstance(cfg, dict):
        cfg = {}
    java_home = None
    candidates = [os.environ.get("JAVA_HOME"), cfg.get("jdkPath")]
    if shutil.which("java"):
        candidates.append(str(Path(shutil.which("java")).resolve().parent.parent))
    candidates.extend([str(home / ".android-app-building/toolchain/jdk")])
    if os.name == 'nt':
        for program_files in [os.environ.get('ProgramFiles'), os.environ.get('ProgramFiles(x86)')]:
            if program_files:
                candidates.append(str(Path(program_files) / 'Android/Android Studio/jbr'))
    toolchain_dir = home / ".android-app-building/toolchain"
    if toolchain_dir.is_dir():
        # Self-provisioned JDKs land in toolchain/jdk-<ver> (e.g. jdk-17); accept any of them.
        candidates.extend(str(p) for p in sorted(toolchain_dir.glob("jdk-*")) if p.is_dir())
    for candidate in filter(None, candidates):
        for base in [Path(candidate) / "Contents/Home", Path(candidate)]:
            if executable(base / "bin" / host_executable("java")) and executable(base / "bin" / host_executable("javac")):
                try:
                    output = run([str(base / "bin" / host_executable("java")), "-version"], text=True)
                    # java prints its version to stderr; exit success rejects macOS stubs.
                    del output
                    java_home = str(base.resolve())
                    break
                except AndroidError:
                    pass
        if java_home:
            break
    sdk = None

    def sdk_usable(path):
        # An empty placeholder dir (e.g. toolchain/sdk left by an interrupted
        # provision) must not shadow a complete SDK elsewhere on the list.
        base = Path(path)
        return (any(base.glob('platforms/*/android.jar'))
                or executable(base / 'platform-tools' / host_executable('adb')))

    # Explicit selectors (env/project/bubblewrap) are trusted on existence alone;
    # usability is only enforced for the auto-discovered fallback paths, where a
    # placeholder dir must not shadow a complete SDK.
    explicit = [os.environ.get("ANDROID_HOME"), os.environ.get("ANDROID_SDK_ROOT"),
                (project_sdk(project) if not (os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT")) else None),
                cfg.get("androidSdkPath")]
    for candidate in explicit:
        if candidate and Path(candidate).is_dir():
            sdk = str(Path(candidate).resolve())
            break
    if not sdk:
        for candidate in [str(home / "Library/Android/sdk"), str(home / "Android/Sdk"),
                          str(Path(os.environ['LOCALAPPDATA']) / 'Android/Sdk') if os.environ.get('LOCALAPPDATA') else None,
                          str(home / "AppData/Local/Android/Sdk"),
                          str(home / ".android-app-building/toolchain/sdk"),
                          str(home / ".android-app-building/toolchain/android-sdk")]:
            if candidate and Path(candidate).is_dir() and sdk_usable(candidate):
                sdk = str(Path(candidate).resolve())
                break
    return {"java_home": java_home, "sdk": sdk, "adb": find_adb(sdk)}


def find_adb(sdk=None, platform=None):
    """Resolve the adb executable once for every caller: AAO_ADB override, then
    platform-tools inside the (given or env-provided) SDK, then PATH."""
    override = os.environ.get("AAO_ADB")
    if override:
        if not executable(override):
            raise AndroidError("AAO_ADB is not executable: " + override)
        return override
    for base in [sdk, os.environ.get("ANDROID_HOME"), os.environ.get("ANDROID_SDK_ROOT")]:
        candidate = Path(base) / "platform-tools" / host_executable("adb", platform) if base else None
        if executable(candidate):
            return str(candidate)
    return shutil.which(host_executable("adb", platform))


def build_environment(tools):
    if not tools["java_home"] or not tools["sdk"]:
        raise AndroidError("JDK and Android SDK are required; run env-check.py native, see toolchain-setup.md")
    env = dict(os.environ, JAVA_HOME=tools["java_home"], ANDROID_HOME=tools["sdk"])
    env["ANDROID_SDK_ROOT"] = tools["sdk"]
    return env


def adb(tools, args, serial=None, timeout=30, binary=False):
    if not tools["adb"]:
        raise AndroidError("adb is required; set AAO_ADB or install platform-tools")
    return run([tools["adb"], *(["-s", serial] if serial else []), *args],
               timeout=timeout, text=not binary)


def parse_devices(output):
    """Parse `adb devices` stdout into an insertion-ordered {serial: state} dict."""
    rows = [line.split() for line in output.splitlines()[1:]]
    return {row[0]: row[1] for row in rows if len(row) >= 2}


def devices(tools):
    return parse_devices(adb(tools, ["devices"]))


def pick_device(attached, requested=None, allow_none=False):
    """Choose a serial from ALL attached devices ({serial: state}); the single
    selection policy shared by every script here and by aao.py.

    Implicit selection happens only when exactly one device is attached and it is in
    the usable "device" state. Anything else — multiple attached devices, or attached
    devices in abnormal states (unauthorized/offline/...) — requires an explicit
    serial, so verification never silently lands on the wrong device. An explicit
    serial may still select any usable target, whatever else is attached.
    """
    requested = requested or os.environ.get("AAO_SERIAL") or os.environ.get("ANDROID_SERIAL")
    listing = ", ".join("%s(%s)" % item for item in attached.items()) or "none"
    online = [serial for serial, state in attached.items() if state == "device"]
    if requested:
        if requested in online:
            return requested
        raise AndroidError("requested device %s is not online or not authorized; will not "
                           "fall back to another device (attached: %s)" % (requested, listing))
    if len(attached) == 1 and online:
        return online[0]
    if not attached:
        if allow_none:
            return None
        raise AndroidError("no device attached; check USB debugging/authorization, "
                           "or run emulator-ensure.py")
    if len(online) > 1:
        reason = "multiple devices online"
    elif not online:
        reason = "no device in a usable state"
    else:
        reason = "multiple devices attached"
    raise AndroidError("%s (%s); specify one explicitly with --serial or AAO_SERIAL"
                       % (reason, listing))


def select_device(tools, requested=None, allow_none=False):
    return pick_device(devices(tools), requested, allow_none=allow_none)


def build_tool_candidates(sdk, tool, platform=None):
    """Tools under build-tools, sorted by numerically descending directory version;
    directories that do not parse as version numbers come last.

    Lexicographic sorting would put 9.0.0 ahead of 35.0.0 and pick the oldest tool.
    """
    candidates = []
    for path in (Path(sdk) / "build-tools").glob("*/" + host_executable(tool, platform)):
        try:
            key = tuple(int(piece) for piece in path.parent.name.split("."))
        except ValueError:
            key = None
        candidates.append((key, str(path)))
    versioned = sorted((c for c in candidates if c[0] is not None), reverse=True)
    unversioned = sorted(c for c in candidates if c[0] is None)
    return [Path(path) for _, path in versioned + unversioned]


def _apk_sha256(path):
    digest = hashlib.sha256()
    with Path(path).open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()

def package_id(apk, tools):
    sdk = tools["sdk"]
    candidates = build_tool_candidates(sdk, "aapt") if sdk else []
    if not candidates:
        raise AndroidError("aapt from the SDK build-tools is required to read the APK's real package name")
    # Windows aapt cannot load Unicode absolute operands. Its ASCII relative
    # operand works even when Python supplies a Unicode temporary cwd.
    apk_path = Path(apk).resolve(strict=True) if sys.platform == "win32" else None
    if apk_path is not None and not str(apk_path).isascii():
        try:
            with tempfile.TemporaryDirectory(prefix="kimi-aapt-") as folder:
                payload = Path(folder) / "payload.apk"
                copied = hashlib.sha256()
                with apk_path.open("rb") as source, payload.open("xb") as target:
                    for block in iter(lambda: source.read(1024 * 1024), b""):
                        target.write(block)
                        copied.update(block)
                identity = copied.hexdigest()
                if _apk_sha256(apk_path) != identity:
                    raise AndroidError("APK changed while creating its metadata snapshot")
                out = run([str(candidates[0].resolve(strict=True)), "dump", "badging", "payload.apk"],
                          text=True, cwd=folder)
                if _apk_sha256(payload) != identity or _apk_sha256(apk_path) != identity:
                    raise AndroidError("APK metadata snapshot or source changed during inspection")
        except OSError as error:
            raise AndroidError("cannot prepare/clean APK metadata snapshot: " + str(error)) from error
    else:
        out = run([str(candidates[0]), "dump", "badging", str(apk)], text=True)
    match = re.search(r"^package: name='([^']+)'", out, re.MULTILINE)
    if not match:
        raise AndroidError("cannot read the APK package name")
    return match.group(1)
