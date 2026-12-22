#!/usr/bin/env python3
"""aao.py - android-app-operator CLI.

Operate an Android device over adb: screenshot, compressed UI tree,
tap/swipe/type/key, launch/stop apps, wait for elements.

Usage:
  aao.py doctor | devices
  aao.py screenshot [-o out.png]
  aao.py ui-tree [--raw] [--filter re] [--max n]
  aao.py tap <index> | <x> <y>
  aao.py swipe <x1> <y1> <x2> <y2> | up|down|left|right
  aao.py type <index> <text>     # tap field center, then type
  aao.py type --focused <text>   # NO tap: type into the currently focused field.
                                 # Use this in dialogs / when the keyboard is already up:
                                 # a stale-coordinate tap lands on the scrim and DISMISSES
                                 # the dialog. Flow: tap field once (keyboard pops), then
                                 # `type --focused`.
  aao.py key back|home|enter|tab|delete|search|menu|volume_up|volume_down|<keycode>
  aao.py launch <pkg> [--activity <component>] | stop <pkg>
  aao.py wait <seconds>
  aao.py wait-for --text|--desc|--id <regex> [--timeout n]

Text input:
  - ASCII: `input text` (space -> %s, shell specials escaped).
  - ASCII containing a literal %: never sent as a single `input text` call —
    the device silently expands %s to a space (AOSP Input.java sendText, no
    error). With ADBKeyBoard the text goes through the base64 broadcast below;
    without it, aao falls back to splitting the text around each % into
    separate `input text` segments (a lone % segment is not a placeholder)
    and prints a WARN.
  - non-ASCII (e.g. Chinese): requires ADBKeyBoard on the device
    (install: references/toolchain-setup.md). aao automatically switches IME to
    AdbIME, sends the text as base64 via `am broadcast -a ADB_INPUT_B64`, then
    restores the previous IME. `doctor` reports whether ADBKeyBoard is installed.

Conventions:
  - stdout carries result data only (for LLM consumption); diagnostics go to stderr.
  - Errors: `ERROR: <code> <message>` on stderr.
  - Exit codes: 0 ok | 1 bad args | 2 adb missing | 3 no online device |
    4 uiautomator dump failed | 5 element not found | 6 wait timeout | 7 app not installed.
  - State file in the OS temp directory caches the last ui-tree element
    table; tap/type by index depend on it. Index-based ops REFUSE state older than
    120s or invalidated by input (re-run `aao.py ui-tree`); explicit coordinate
    taps are exempt.
    Set AAO_SESSION to isolate concurrent tasks sharing one serial.
    The serial is sanitized to [A-Za-z0-9._-] for the file name; the file is
    written atomically (temp + rename, mode 0600) and a symlink at that path
    is never followed or trusted (load refuses it: re-run `aao.py ui-tree`).
"""

import argparse
import base64
import difflib
import json
import os
import re
import shlex
import stat
import struct
import subprocess
import sys
import tempfile
import time
import xml.etree.ElementTree as ET
from pathlib import Path

from android_tools import AndroidError, discover, find_adb as resolve_adb, parse_devices, pick_device

VERSION = "1.0.0"
STALE_SECONDS = 120
DUMP_RETRIES = 3
DUMP_RETRY_INTERVAL = 1.0
REMOTE_DUMP_DIR = "/data/local/tmp"
ADBKEYBOARD_IME = "com.android.adbkeyboard/.AdbIME"

KEYCODES = {
    "back": 4, "home": 3, "enter": 66, "tab": 61, "delete": 67,
    "search": 84, "menu": 82, "volume_up": 24, "volume_down": 25,
}

INTERACTIVE_ATTRS = ("clickable", "scrollable", "focusable", "checkable", "long-clickable")


class AaoError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def die(code, message):
    sys.stderr.write("ERROR: %d %s\n" % (code, message))
    sys.exit(code)


def warn(message):
    sys.stderr.write("WARN: %s\n" % message)


def info(message):
    sys.stderr.write("%s\n" % message)


# ---------------------------------------------------------------- adb plumbing

def find_adb():
    try:
        path = resolve_adb() or discover()["adb"]
    except AndroidError as exc:
        die(2, str(exc))
    if path:
        return path
    die(2, "adb not found. Set AAO_ADB=/path/to/adb, or install: "
           "brew install --cask android-platform-tools (macOS) / "
           "download https://developer.android.com/tools/releases/platform-tools")


def run_adb(args, serial=None, capture=True, timeout=30, binary=False):
    adb = find_adb()
    cmd = [adb]
    if serial:
        cmd += ["-s", serial]
    cmd += args
    try:
        proc = subprocess.run(cmd, check=False, capture_output=capture, timeout=timeout)
    except subprocess.TimeoutExpired:
        raise AaoError(3, "adb command timed out: {}".format(" ".join(args)))
    if proc.returncode != 0:
        err = (proc.stderr or b"").decode("utf-8", "replace").strip()
        raise AaoError(3, "adb failed ({}): {}".format(" ".join(args), err))
    if not capture:
        return b"" if binary else ""
    return proc.stdout if binary else proc.stdout.decode("utf-8", "replace")


def list_devices():
    return list(parse_devices(run_adb(["devices"])).items())


def resolve_serial(requested):
    try:
        return pick_device(dict(list_devices()), requested)
    except AndroidError as exc:
        die(3, str(exc))


def shell(serial, command, timeout=30):
    return run_adb(["shell", command], serial=serial, timeout=timeout)


def device_prop(serial, prop):
    return shell(serial, "getprop %s" % prop).strip()


def screen_size(serial):
    out = shell(serial, "wm size")
    m = re.search(r"(\d+)x(\d+)", out)
    if not m:
        raise AaoError(3, "cannot read screen size: %s" % out.strip())
    return int(m.group(1)), int(m.group(2))


def current_focus(serial):
    out = shell(serial, "dumpsys window | grep -E 'mCurrentFocus|mFocusedApp'")
    pkg, act = "", ""
    m = re.search(r"mCurrentFocus=\S+\s+\S+\s+([\w.]+)/([\w.$]+)\}", out)
    if m:
        pkg, act = m.group(1), m.group(2)
    return pkg, act


def has_adbkeyboard(serial):
    return "adbkeyboard" in shell(serial, "pm list packages").lower()


def local_temp_dir(platform=None):
    return tempfile.gettempdir() if (platform or os.name) == 'nt' else '/tmp'


def state_path(serial, platform=None):
    # The serial comes from adb output; sanitize it to a single file-name component so
    # / and .. cannot write outside the OS temp directory. Concurrent tasks can set AAO_SESSION to
    # namespace their own state files (sanitized the same way).
    safe = re.sub(r"[^A-Za-z0-9._-]", "_", serial)
    session = re.sub(r"[^A-Za-z0-9._-]", "_", os.environ.get("AAO_SESSION", ""))
    suffix = ("-" + session) if session else ""
    return os.path.join(local_temp_dir(platform), "aao-%s%s.json" % (safe, suffix))


def write_state(serial, elements):
    # Write a temp file first, then atomically replace: a planted same-name symlink is
    # replaced wholesale and writes never traverse links; mkstemp guarantees 0600
    # permissions, and readers never see a half-written JSON
    path = state_path(serial)
    fd, tmp = tempfile.mkstemp(prefix=".aao-", dir=os.path.dirname(path))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump({"ts": time.time(), "serial": serial, "elements": elements}, fh)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def invalidate_state(serial):
    # A tap, text entry or key can shift the UI immediately (notably when the
    # keyboard opens). Age alone cannot make cached element coordinates safe.
    try:
        os.unlink(state_path(serial))
    except FileNotFoundError:
        pass


# ---------------------------------------------------------------- ui tree

def remote_dump_path(attempt):
    # Unique per process and attempt: uiautomator can exit 0 without writing a new
    # dump (AOSP DumpCommand null-root / idle-timeout branches return normally), so a
    # shared fixed path would keep serving a stale tree from an earlier run — with a
    # fresh timestamp written into local state, defeating the 120s freshness guard.
    return "%s/aao-ui-%d-%d-%d.xml" % (REMOTE_DUMP_DIR, os.getpid(), time.time_ns(), attempt)


def dump_ui_xml(serial):
    last_err = ""
    for attempt in range(1, DUMP_RETRIES + 1):
        remote = remote_dump_path(attempt)
        try:
            out = shell(serial, "uiautomator dump %s" % remote, timeout=30)
            # Accept only the file this attempt just wrote: the unique path cannot
            # pre-exist, so a non-empty file here is proof of a fresh dump.
            proof = shell(serial, "if test -s %s; then echo aao-dump-ok; fi" % remote,
                          timeout=10).strip()
            if proof != "aao-dump-ok":
                said = out.strip().splitlines()
                hint = ("; device said: " + said[-1][:200]) if said else ""
                raise AaoError(4, "uiautomator dump produced no new file%s" % hint)
            xml_text = run_adb(["exec-out", "cat", remote], serial=serial)
            start = xml_text.find("<?xml")
            if start < 0:
                start = xml_text.find("<hierarchy")
            if start < 0:
                raise AaoError(4, "dump output has no XML")
            root = ET.fromstring(xml_text[start:])
            return root
        except (AaoError, ET.ParseError) as exc:
            last_err = str(exc)
            if attempt < DUMP_RETRIES:
                time.sleep(DUMP_RETRY_INTERVAL)
        finally:
            try:
                shell(serial, "rm -f %s" % remote, timeout=10)
            except AaoError:
                pass  # best-effort remote cleanup
    die(4, "uiautomator dump failed after %d retries: %s" % (DUMP_RETRIES, last_err))


def parse_bounds(bounds):
    m = re.match(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]", bounds or "")
    if not m:
        return None
    l, t, r, b = (int(m.group(i)) for i in range(1, 5))
    return l, t, r, b


def collect_elements(root, width, height):
    """Filter, dedup, sort. Returns list of element dicts."""
    kept = []

    def walk(node, depth):
        attrs = node.attrib
        text = attrs.get("text", "")
        desc = attrs.get("content-desc", "")
        cls = attrs.get("class", "")
        interactive = any(attrs.get(a) == "true" for a in INTERACTIVE_ATTRS)
        editable = "EditText" in cls
        if interactive or editable or text or desc:
            b = parse_bounds(attrs.get("bounds"))
            if b:
                l, t, r, bt = b
                area = max(0, r - l) * max(0, bt - t)
                on_screen = r > 0 and bt > 0 and l < width and t < height
                if area >= 9 and on_screen:
                    kept.append({
                        "depth": depth,
                        "text": text,
                        "desc": desc,
                        "id": attrs.get("resource-id", ""),
                        "cls": cls.rsplit(".", 1)[-1],
                        "bounds": b,
                        "flags": "".join([
                            "c" if attrs.get("clickable") == "true" else "",
                            "s" if attrs.get("scrollable") == "true" else "",
                            "e" if editable else "",
                            "k" if attrs.get("checkable") == "true" else "",
                            "l" if attrs.get("long-clickable") == "true" else "",
                        ]),
                    })
        for child in node:
            walk(child, depth + 1)

    walk(root, 0)

    # dedup: same (text, desc, bounds) -> keep deepest
    best = {}
    order = []
    for el in kept:
        key = (el["text"], el["desc"], el["bounds"])
        if key not in best:
            order.append(key)
            best[key] = el
        elif el["depth"] > best[key]["depth"]:
            best[key] = el
    elements = [best[k] for k in order]
    elements.sort(key=lambda e: (e["bounds"][1], e["bounds"][0]))
    for i, el in enumerate(elements):
        el["index"] = i
    return elements


def truncate(s, n=30):
    s = s.replace("\n", " ")
    return s if len(s) <= n else s[: n - 1] + "…"


def format_element(el, screen_area):
    l, t, r, b = el["bounds"]
    cx, cy = (l + r) // 2, (t + b) // 2
    parts = ["[%d]" % el["index"]]
    parts.append(el["flags"] if el["flags"] else "-")
    label = el["text"] or el["desc"]
    if label:
        parts.append('"%s"' % truncate(label))
    if el["id"]:
        parts.append("id=%s" % el["id"])
    parts.append("cls=%s" % el["cls"])
    parts.append("@%d,%d" % (cx, cy))
    if (r - l) * (b - t) > screen_area * 0.5:
        parts.append("bounds=[%d,%d][%d,%d]" % (l, t, r, b))
    return " ".join(parts)


def load_state(serial, require_fresh=False):
    path = state_path(serial)
    if os.path.islink(path):
        die(5, "state file %s is a symlink; refusing to trust it, re-run `aao.py ui-tree`" % path)
    if not os.path.isfile(path):
        die(5, "no ui-tree state at %s; run `aao.py ui-tree` first" % path)
    fd = None
    try:
        fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
        opened = os.fstat(fd)
        entry = os.stat(path, follow_symlinks=False)
        # Windows has no O_NOFOLLOW. Before reading, reject reparse points and
        # require the opened regular file to still be the path's exact object.
        if (not stat.S_ISREG(opened.st_mode) or not stat.S_ISREG(entry.st_mode) or
                getattr(entry, "st_file_attributes", 0) & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400) or
                not opened.st_ino or
                (opened.st_dev, opened.st_ino) != (entry.st_dev, entry.st_ino)):
            raise OSError("state file is a link or changed during open")
    except OSError as exc:
        if fd is not None:
            os.close(fd)
        die(5, "cannot read state file %s safely: %s" % (path, exc))
    with os.fdopen(fd, "r", encoding="utf-8") as fh:
        state = json.load(fh)
    age = time.time() - state.get("ts", 0)
    if age > STALE_SECONDS:
        if require_fresh:
            die(5, "stale ui-tree (%.0fs old > %ds); element indexes shift as UI changes, "
                   "re-run `aao.py ui-tree` before index-based tap/type"
                   % (age, STALE_SECONDS))
        warn("stale ui-tree (%.0fs old > %ds); element indexes may have shifted, "
             "re-run `aao.py ui-tree`" % (age, STALE_SECONDS))
    return state


def element_by_index(serial, index):
    # Indexes drift as the UI changes: a stale index tap can land on the wrong element
    # (a dialog was once dismissed by accident this way). Index-based ops therefore
    # require a fresh ui-tree; explicit-coordinate taps are exempt (independent API).
    state = load_state(serial, require_fresh=True)
    elements = state.get("elements", [])
    if index < 0 or index >= len(elements):
        die(5, "index %d out of range (0..%d); re-run `aao.py ui-tree`"
               % (index, len(elements) - 1))
    return elements[index]


# ---------------------------------------------------------------- commands

def cmd_doctor(args):
    failures = 0

    def check(ok, label, level="FAIL"):
        nonlocal failures
        if ok:
            print("OK   %s" % label)
        else:
            print("%s %s" % (level, label))
            if level == "FAIL":
                failures += 1

    adb = None
    try:
        adb = find_adb()
        out = subprocess.run([adb, "version"], check=False, capture_output=True, timeout=15)
        ver = out.stdout.decode("utf-8", "replace").splitlines()[0]
        check(True, "adb: %s (%s)" % (ver, adb))
    except SystemExit:
        check(False, "adb not found (set AAO_ADB or install platform-tools)")
        print("DOCTOR RESULT: FAIL")
        return 1

    devices = list_devices()
    online = [(s, st) for s, st in devices if st == "device"]
    check(bool(online), "online devices: %d" % len(online))
    for s, st in devices:
        if st != "device":
            check(False, "%s state=%s" % (s, st), level="WARN")
            continue
        model = device_prop(s, "ro.product.model")
        release = device_prop(s, "ro.build.version.release")
        try:
            w, h = screen_size(s)
            check(True, "%s model=%s android=%s size=%dx%d" % (s, model, release, w, h))
        except AaoError as exc:
            check(False, "%s %s" % (s, exc))
        t0 = time.time()
        try:
            root = dump_ui_xml(s)
            n = sum(1 for _ in root.iter())
            check(True, "%s uiautomator dump ok (%d nodes, %.1fs)" % (s, n, time.time() - t0))
        except SystemExit:
            check(False, "%s uiautomator dump failed" % s)
        if has_adbkeyboard(s):
            check(True, "%s ADBKeyBoard installed (non-ASCII input available)" % s)
        else:
            check(False, "%s ADBKeyBoard not installed (non-ASCII `type` unavailable)" % s,
                  level="WARN")

    print("DOCTOR RESULT: %s" % ("FAIL" if failures else "PASS"))
    return 1 if failures else 0


def cmd_devices(args):
    for serial, state in list_devices():
        model = device_prop(serial, "ro.product.model") if state == "device" else "-"
        print("%s\t%s\t%s" % (serial, state, model))
    return 0


def capture_screen(serial):
    """Capture a PNG; rendered content and interaction require separate review."""
    data = run_adb(["exec-out", "screencap", "-p"], serial=serial, binary=True, timeout=30)
    if len(data) < 24 or not data.startswith(b"\x89PNG\r\n\x1a\n"):
        die(3, "screencap did not return a PNG (got %d bytes)" % len(data))
    return data


def cmd_screenshot(args):
    serial = resolve_serial(args.serial)
    path = args.output or os.path.join(local_temp_dir(), "aao-%s-%d.png" % (serial, int(time.time())))
    data = capture_screen(serial)
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    with open(path, "wb") as fh:
        fh.write(data)
    width, height = struct.unpack(">II", data[16:24])
    print("%s %dx%d" % (path, width, height))
    return 0


def build_tree(serial, max_elements=200, pattern=None):
    t0 = time.time()
    root = dump_ui_xml(serial)
    width, height = screen_size(serial)
    elements = collect_elements(root, width, height)
    if pattern:
        rx = re.compile(pattern)
        elements = [e for e in elements
                    if rx.search(e["text"]) or rx.search(e["desc"]) or rx.search(e["id"])]
        for i, el in enumerate(elements):
            el["index"] = i
    truncated = len(elements) > max_elements
    elements = elements[:max_elements]
    pkg, act = current_focus(serial)
    return root, elements, width, height, pkg, act, time.time() - t0, truncated


def print_tree(serial, elements, width, height, pkg, act, elapsed, truncated, save_state=True):
    screen_area = width * height
    header = "# ui-tree serial=%s pkg=%s act=%s nodes=%d dumped=%.1fs" % (
        serial, pkg or "?", act or "?", len(elements), elapsed)
    if truncated:
        header += " (truncated, use --max/--filter)"
    print(header)
    print("# flags: c=clickable s=scrollable e=editable k=checkable l=long-clickable "
          "| @x,y = tap point (center)")
    if len(elements) < 8:
        print("# HINT: few semantic nodes (WebView/self-drawn?), consider: screenshot")
    for el in elements:
        print(format_element(el, screen_area))
    if save_state:
        write_state(serial, elements)


def cmd_ui_tree(args):
    serial = resolve_serial(args.serial)
    if args.raw:
        root = dump_ui_xml(serial)
        print(ET.tostring(root, encoding="unicode"))
        return 0
    _, elements, w, h, pkg, act, elapsed, truncated = build_tree(
        serial, max_elements=args.max, pattern=args.filter)
    print_tree(serial, elements, w, h, pkg, act, elapsed, truncated)
    return 0


def cmd_tap(args):
    serial = resolve_serial(args.serial)
    if len(args.target) == 1:
        el = element_by_index(serial, int(args.target[0]))
        l, t, r, b = el["bounds"]
        x, y = (l + r) // 2, (t + b) // 2
        result = "TAPPED index=%d @%d,%d %s" % (el["index"], x, y,
              ('"{}"'.format(truncate(el["text"] or el["desc"]))) if (el["text"] or el["desc"]) else "")
    elif len(args.target) == 2:
        x, y = int(args.target[0]), int(args.target[1])
        result = "TAPPED @%d,%d" % (x, y)
    else:
        die(1, "tap expects <index> or <x> <y>")
    shell(serial, "input tap %d %d" % (x, y))
    invalidate_state(serial)
    print(result)
    if not args.no_wait:
        time.sleep(0.5)
    return 0


def cmd_swipe(args):
    serial = resolve_serial(args.serial)
    duration = args.duration_ms
    directions = ("up", "down", "left", "right")
    if len(args.coords) == 4:
        x1, y1, x2, y2 = (int(v) for v in args.coords)
    elif len(args.coords) == 1 and args.coords[0] in directions:
        w, h = screen_size(serial)
        cx, cy = w // 2, h // 2
        dx, dy = int(w * args.distance / 2), int(h * args.distance / 2)
        x1, y1, x2, y2 = {
            "up": (cx, cy + dy, cx, cy - dy),
            "down": (cx, cy - dy, cx, cy + dy),
            "left": (cx + dx, cy, cx - dx, cy),
            "right": (cx - dx, cy, cx + dx, cy),
        }[args.coords[0]]
    else:
        die(1, "swipe expects <x1> <y1> <x2> <y2> or up|down|left|right")
    shell(serial, "input swipe %d %d %d %d %d" % (x1, y1, x2, y2, duration))
    invalidate_state(serial)
    print("SWIPED %d,%d -> %d,%d %dms" % (x1, y1, x2, y2, duration))
    time.sleep(0.5)
    return 0


def encode_ascii_text(text):
    out = []
    specials = '\\"\'`$&|;<>()*?[]{}~#!^'
    for ch in text:
        if ch == " ":
            out.append("%s")
        elif ch in specials:
            out.append("\\" + ch)
        else:
            out.append(ch)
    return "".join(out)


def input_ascii(serial, text):
    if "%" not in text:
        shell(serial, "input text %s" % encode_ascii_text(text))
        return
    # The device-side `input text` silently expands %s to a space (AOSP Input.java
    # sendText, no error), so text containing a literal % must not go through a single
    # `input text` call. With ADBKeyBoard the whole text goes through the base64
    # broadcast (the same path as non-ASCII, fully isolated from %s placeholder
    # interpretation); without it, fall back to splitting the text around each % into
    # segments: a % alone in its own segment is not a %s placeholder, the other segments
    # contain no %, and the concatenated result matches the original.
    if has_adbkeyboard(serial):
        input_non_ascii(serial, text)
        return
    segments = re.findall(r"[^%]+|%", text)
    warn("ADBKeyBoard not installed; sending %% containing text as %d `input text` "
         "segments split around '%%' (slower; install ADBKeyBoard per "
         "references/toolchain-setup.md for single-shot input)" % len(segments))
    for segment in segments:
        shell(serial, "input text %s" % encode_ascii_text(segment))


def ensure_adbkeyboard_enabled(serial):
    out = shell(serial, "ime list -s")
    if ADBKEYBOARD_IME in out:
        return
    try:
        shell(serial, "ime enable %s" % ADBKEYBOARD_IME)
    except AaoError:
        # The IMS list lags right after installation (observed: enable reports
        # "Unknown input method"); retry once
        time.sleep(2)
        shell(serial, "ime enable %s" % ADBKEYBOARD_IME)


def input_non_ascii(serial, text):
    if not has_adbkeyboard(serial):
        die(1, "text contains non-ASCII characters and ADBKeyBoard is not installed. "
               "Install it per references/toolchain-setup.md to input the original text; "
               "do not ask the user to change their text to ASCII")
    ensure_adbkeyboard_enabled(serial)
    prev_ime = shell(serial, "settings get secure default_input_method").strip()
    if ADBKEYBOARD_IME in prev_ime:
        prev_ime = ""
    try:
        shell(serial, "ime set %s" % ADBKEYBOARD_IME)
        time.sleep(0.5)
        b64 = base64.b64encode(text.encode("utf-8")).decode("ascii")
        # Use ADB_INPUT_B64 rather than ADB_INPUT_TEXT: on Android 8+ `am` no longer
        # reliably accepts UTF-8 arguments (per the ADBKeyBoard README); base64 is pure
        # ASCII with no escaping issues
        shell(serial, "am broadcast -a ADB_INPUT_B64 --es msg %s" % b64)
        time.sleep(0.5)
    finally:
        if prev_ime:
            shell(serial, "ime set %s" % shlex.quote(prev_ime))
            info("IME restored to %s" % prev_ime)


def input_text(serial, text):
    if all(ord(c) < 128 for c in text):
        # Control characters (newline/return/tab etc.) are parsed as command separators
        # by the device shell — refuse them
        bad = [c for c in text if ord(c) < 32]
        if bad:
            if has_adbkeyboard(serial):
                input_non_ascii(serial, text)
                print("TYPED %d chars" % len(text))
                return 0
            die(1, "text contains control characters (e.g. newline) — adb shell would "
                   "treat them as command separators. Install ADBKeyBoard per "
                   "references/toolchain-setup.md to type them safely, or strip them first")
        input_ascii(serial, text)
    else:
        input_non_ascii(serial, text)
    print("TYPED %d chars" % len(text))


def cmd_type(args):
    serial = resolve_serial(args.serial)
    if args.focused:
        text = args.fields[0] if args.fields else None
        if text is None:
            die(1, "type --focused <text>")
        try:
            input_text(serial, text)
        finally:
            invalidate_state(serial)
        return 0
    if len(args.fields) != 2:
        die(1, "type expects <index> <text> or --focused <text>")
    el = element_by_index(serial, int(args.fields[0]))
    l, t, r, b = el["bounds"]
    shell(serial, "input tap %d %d" % ((l + r) // 2, (t + b) // 2))
    invalidate_state(serial)
    time.sleep(0.5)
    input_text(serial, args.fields[1])
    return 0


def cmd_key(args):
    serial = resolve_serial(args.serial)
    name = args.key.lower()
    if name in KEYCODES:
        code = KEYCODES[name]
    elif name.isdigit():
        code = int(name)
    else:
        die(1, "unknown key %s (known: %s or a keycode int)"
            % (args.key, ",".join(sorted(KEYCODES))))
    shell(serial, "input keyevent %d" % code)
    invalidate_state(serial)
    print("KEY %s (%d)" % (name, code))
    return 0


def cmd_launch(args):
    serial = resolve_serial(args.serial)
    out = shell(serial, "pm list packages")
    installed = [line.split(":", 1)[1].strip() for line in out.splitlines()
                 if line.startswith("package:")]
    if args.package not in installed:
        close = difflib.get_close_matches(args.package, installed, n=5, cutoff=0.4)
        hint = (" did you mean: {}".format(", ".join(close))) if close else ""
        die(7, f"package {args.package} not installed.{hint}")
    if args.activity:
        response = shell(serial, f"am start -W -n {shlex.quote(args.activity)}")
        if re.search(r"(?im)^\s*(Error|Exception)", response):
            raise AaoError(7, response.strip())
        print(f"LAUNCHED {args.package} (activity {args.activity})")
    else:
        shell(serial, f"monkey -p {shlex.quote(args.package)} -c android.intent.category.LAUNCHER 1")
        print(f"LAUNCHED {args.package}")
    time.sleep(2)
    invalidate_state(serial)
    return 0


def cmd_stop(args):
    serial = resolve_serial(args.serial)
    shell(serial, f"am force-stop {shlex.quote(args.package)}")
    invalidate_state(serial)
    print(f"STOPPED {args.package}")
    return 0


def cmd_wait(args):
    time.sleep(args.seconds)
    print("WAITED %.1fs" % args.seconds)
    return 0


def cmd_wait_for(args):
    serial = resolve_serial(args.serial)
    rx = re.compile(args.pattern)
    deadline = time.time() + args.timeout
    last = None
    while True:
        try:
            root, elements, w, h, pkg, act, elapsed, truncated = build_tree(serial)
        except SystemExit:
            elements, pkg, act, elapsed, truncated, w, h = [], "?", "?", 0, False, 0, 0
        last = (elements, w, h, pkg, act, elapsed, truncated)
        hits = []
        for el in elements:
            value = {"text": el["text"], "desc": el["desc"], "id": el["id"]}[args.field]
            if rx.search(value):
                hits.append(el)
        if hits:
            print_tree(serial, elements, w, h, pkg, act, elapsed, truncated)
            print("# wait-for matched %d element(s):" % len(hits))
            for el in hits:
                print(format_element(el, w * h))
            return 0
        if time.time() >= deadline:
            elements, w, h, pkg, act, elapsed, truncated = last
            print_tree(serial, elements[:15], w, h, pkg, act, elapsed, truncated,
                       save_state=False)
            die(6, "wait-for timed out after %ds: %s=%r not found (current tree above)"
                % (args.timeout, args.field, args.pattern))
        time.sleep(1.5)


# ---------------------------------------------------------------- argparse

class Parser(argparse.ArgumentParser):
    def error(self, message):
        sys.stderr.write("ERROR: 1 %s\n" % message)
        sys.exit(1)


def build_parser():
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("-s", "--serial", help="device serial (default: AAO_SERIAL, "
                        "ANDROID_SERIAL, or the only online device)")

    p = Parser(prog="aao.py", description="Operate an Android app over adb.")
    sub = p.add_subparsers(dest="command", required=True)

    sub.add_parser("doctor", parents=[common], help="check adb/device/uiautomator health")
    sub.add_parser("devices", parents=[common], help="list attached devices")

    sp = sub.add_parser("screenshot", parents=[common], help="capture screen to PNG")
    sp.add_argument("-o", "--output", help="output path (default <OS temp>/aao-<serial>-<ts>.png)")

    sp = sub.add_parser("ui-tree", parents=[common], help="dump compressed UI element table")
    sp.add_argument("--raw", action="store_true", help="print raw XML instead")
    sp.add_argument("--filter", help="regex over text/desc/id")
    sp.add_argument("--max", type=int, default=200, help="max elements (default 200)")

    sp = sub.add_parser("tap", parents=[common], help="tap <index> or <x> <y>")
    sp.add_argument("target", nargs="+", help="element index, or x y")
    sp.add_argument("--no-wait", action="store_true", help="skip the 0.5s post-tap sleep")

    sp = sub.add_parser("swipe", parents=[common],
                        help="swipe <x1> <y1> <x2> <y2> or up|down|left|right")
    sp.add_argument("coords", nargs="*", help="x1 y1 x2 y2, or up|down|left|right")
    sp.add_argument("--duration-ms", type=int, default=300)
    sp.add_argument("--distance", type=float, default=0.6,
                    help="fraction of screen for direction mode (default 0.6)")

    sp = sub.add_parser("type", parents=[common], help="type <index> <text> | --focused <text>")
    sp.add_argument("fields", nargs="*", help="index text, or text with --focused")
    sp.add_argument("--focused", action="store_true", help="type into the focused field")

    sp = sub.add_parser("key", parents=[common], help="send keyevent")
    sp.add_argument("key", help="back|home|enter|tab|delete|search|menu|"
                                "volume_up|volume_down|<keycode int>")

    sp = sub.add_parser("launch", parents=[common], help="launch an app")
    sp.add_argument("package")
    sp.add_argument("--activity", help="explicit component, e.g. com.pkg/.MainActivity")

    sp = sub.add_parser("stop", parents=[common], help="force-stop an app")
    sp.add_argument("package")

    sp = sub.add_parser("wait", parents=[common], help="sleep N seconds")
    sp.add_argument("seconds", type=float)

    sp = sub.add_parser("wait-for", parents=[common], help="poll ui-tree until pattern appears")
    sp.add_argument("--text", dest="field", action="store_const", const="text")
    sp.add_argument("--desc", dest="field", action="store_const", const="desc")
    sp.add_argument("--id", dest="field", action="store_const", const="id")
    sp.add_argument("pattern", help="regex matched against the chosen field")
    sp.add_argument("--timeout", type=int, default=15)

    return p


def main(argv):
    args = build_parser().parse_args(argv)
    handlers = {
        "doctor": cmd_doctor, "devices": cmd_devices, "screenshot": cmd_screenshot,
        "ui-tree": cmd_ui_tree, "tap": cmd_tap, "swipe": cmd_swipe, "type": cmd_type,
        "key": cmd_key, "launch": cmd_launch, "stop": cmd_stop, "wait": cmd_wait,
        "wait-for": cmd_wait_for,
    }
    if args.command == "wait-for" and not args.field:
        die(1, "wait-for needs one of --text/--desc/--id")
    try:
        return handlers[args.command](args)
    except AndroidError as exc:
        die(2, str(exc))
    except AaoError as exc:
        die(exc.code, str(exc))
    except ValueError as exc:
        die(1, str(exc))


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
