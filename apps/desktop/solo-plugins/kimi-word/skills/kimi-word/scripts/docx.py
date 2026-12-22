#!/usr/bin/env python3
"""docx.py — build a .docx from a docx-js script, or validate/repair a .docx.

Most-used commands (copy them verbatim, replacing the paths; use absolute
paths, all arguments are positional):

  python3 docx.py build /abs/path/create.js /abs/path/output.docx
      Run a docx-js script and deliver a validated .docx:
      node --check -> docx-js lint -> generate -> auto-fix/validate.
      The output path is the SECOND argument; there is no --output flag.
  python3 docx.py validate /abs/path/file.docx
      Validate/repair a .docx with the verify engine (whole file in
      scope, deterministic defects auto-repaired). Exit 0 = PASS.
      `build` already runs this gate; call it separately only for files
      produced outside `build` (e.g. python-docx output).
  python3 docx.py check-docx /abs/path/dir-containing-create-js
      Check the docx npm package resolves for a build script directory.
      The vendored copy bundled with the plugin is materialized
      automatically (offline-safe, always wins); MISSING is reported
      only when every source failed.
  python3 docx.py render /abs/path/file.docx /abs/path/qa-dir
      Visual QA through doc-k (the Kimi Word preview engine), final view:
      qa-dir/contact-sheet.png (read first), page-NN.png, report.json
      (page count, near-blank pages, doc-k fidelity verdict). Needs node,
      a Chromium-family browser and network access to kimi.com; exit 4/5/6
      = unavailable -> no retry, one-line disclosure, deliver; never LibreOffice.

Less common:

  python3 docx.py lint /abs/path/create.js [more.js ...]
      Run only the docx-js lint rules (build runs them too).
  python3 docx.py md2docx /abs/path/file.md [--citation citation.jsonl] [--style footnote|endnote|hyperlink] [--output-dir <dir>]
      Convert Markdown to .docx. Platform citation markers ([^123^])
      plus a companion citation.jsonl become real footnotes/endnotes;
      standard or plain Markdown goes to bare pandoc — see
      references/md2docx.md. md2docx is the ONLY command with --flags.

Exit codes: 0 success | 1 build/validation failure | 2 command-line
usage error (wrong/unknown arguments) | 3 output file not writable
(locked by Word/WPS or no write permission; the validated build is kept
as a temp file next to the target) | render only: 4 no node/browser,
5 doc-k unreachable, 6 render failed.
"""

import difflib
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

# Windows consoles/pipes default to the legacy ANSI code page (cp1252/cp936):
# the engine's CJK messages must never crash the gate there.
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

SCRIPT_DIR = Path(__file__).resolve().parent
SKILL_DIR = SCRIPT_DIR.parent
VENDOR_DOCX_DIR = SKILL_DIR / "vendor" / "docx"


def die(message, hint=None, code=1):
    print(f"Error: {message}", file=sys.stderr)
    if hint:
        print(hint, file=sys.stderr)
    sys.exit(code)


COMMANDS = ("build", "validate", "lint", "md2docx", "check-docx", "render")

_COMMAND_FORMS = {
    "build": (
        "docx.py build <script.js> <output.docx>",
        "python3 docx.py build /abs/path/create.js /abs/path/output.docx"),
    "validate": (
        "docx.py validate <file.docx>",
        "python3 docx.py validate /abs/path/file.docx"),
    "lint": (
        "docx.py lint <script.js> [more.js ...]",
        "python3 docx.py lint /abs/path/create.js"),
    "md2docx": (
        "docx.py md2docx <file.md> [--citation citation.jsonl] [--style footnote|endnote|hyperlink] [--output-dir <dir>]",
        "python3 docx.py md2docx /abs/path/file.md --citation /abs/path/citation.jsonl"),
    "check-docx": (
        "docx.py check-docx [start-dir]",
        "python3 docx.py check-docx /abs/path/dir-containing-create-js"),
    "render": (
        "docx.py render <file.docx> <qa-dir>",
        "python3 docx.py render /abs/path/file.docx /abs/path/qa-dir"),
}


def usage_error(message, command=None, extra_hint=None):
    """Exit 2 with a targeted message — what is wrong, the correct form and
    one copy-pasteable example — never a bare usage dump."""
    hint = None
    if command:
        form, example = _COMMAND_FORMS[command]
        hint = f"Correct form: {form}\nExample:      {example}"
    if extra_hint:
        hint = f"{hint}\n{extra_hint}" if hint else extra_hint
    if hint is None:
        hint = "Run `python3 docx.py help` for the full command list."
    die(message, hint=hint, code=2)


def need_cmd(name):
    if shutil.which(name) is None:
        die(f"Missing required command: {name}")


def run(cmd, **kwargs):
    return subprocess.run(cmd, **kwargs)


def run_lint(scripts):
    env = dict(os.environ)
    env["PYTHONPATH"] = str(SCRIPT_DIR) + os.pathsep + env.get("PYTHONPATH", "")
    return run([sys.executable, str(SCRIPT_DIR / "lint_docx_js.py"), *scripts], env=env).returncode


def run_validate(file):
    if not Path(file).is_file():
        die(f"DOCX not found: {file}")
    # Single validation engine: verify.py, no baseline = full gen mode
    # (checks and repairs cover the whole file). verify.py manages its
    # own sys.path and exits 0 on PASS / non-zero on FAIL.
    return run([sys.executable, str(SCRIPT_DIR / "verify" / "verify.py"), file]).returncode


LXML_INSTALL_HINT = (
    "Install it with: python3 -m pip install --user lxml\n"
    "(on a slow network use a mirror: python3 -m pip install --user lxml "
    "-i https://pypi.tuna.tsinghua.edu.cn/simple)")


def _lxml_missing():
    """The verify engine imports lxml at module top level, and it runs under
    this same interpreter (sys.executable) — probe here at the call boundary
    instead of letting an ImportError traceback leak out of the gate."""
    try:
        return importlib.util.find_spec("lxml") is None
    except Exception:
        return True


def run_md2docx(md, rest):
    need_cmd("pandoc")
    if not md or not Path(md).is_file():
        die(f"Markdown not found: {md}")
    env = dict(os.environ)
    env["PYTHONPATH"] = str(SCRIPT_DIR / "md2docx") + os.pathsep + env.get("PYTHONPATH", "")
    sys.exit(run([sys.executable, str(SCRIPT_DIR / "md2docx" / "md2docx_convert.py"), md, *rest], env=env).returncode)


# ---------- docx npm package resolution ----------

def _strip_comments(source):
    source = re.sub(r"/\*[\s\S]*?\*/", "", source)
    return re.sub(r"//.*$", "", source, flags=re.MULTILINE)


def script_looks_like_esm(path):
    src = _strip_comments(Path(path).read_text(encoding="utf-8", errors="replace"))
    return bool(re.search(
        r"\bimport\s+(?:[\s*{]|\w)|\bexport\s+(?:async\s+)?(?:function|class|const|let|var|default|\{)",
        src, flags=re.MULTILINE))


def script_uses_docx_package(path):
    src = _strip_comments(Path(path).read_text(encoding="utf-8", errors="replace"))
    return bool(re.search(
        r"from\s+[\"']docx[\"']|import\s*\([\"']docx[\"']\)|require\s*\(\s*[\"']docx[\"']\s*\)",
        src))


def package_type_is_module(start_dir):
    d = Path(start_dir).resolve()
    while True:
        pkg = d / "package.json"
        if pkg.is_file():
            try:
                return json.loads(pkg.read_text(encoding="utf-8")).get("type") == "module"
            except Exception:
                return False
        if d.parent == d:
            return False
        d = d.parent


def find_docx(start_dir):
    """Walk up from start_dir looking for node_modules/docx (Node's own rule)."""
    d = Path(start_dir).resolve()
    while True:
        if (d / "node_modules" / "docx" / "package.json").is_file():
            return d / "node_modules" / "docx"
        if d.parent == d:
            return None
        d = d.parent


def _npm_on_path():
    names = ["npm"] + (["npm.cmd"] if sys.platform.startswith("win") else [])
    for name in names:
        path = shutil.which(name)
        if path:
            return path
    return None


def _npm_argv(npm, *args):
    # Windows cannot exec a .cmd/.bat directly; go through cmd.exe. The
    # /s /c "\"...\"" form quotes the whole command line so metacharacters
    # (&, %) in arguments such as a --prefix path survive the shell.
    if npm.lower().endswith((".cmd", ".bat")):
        line = " ".join(f'"{a}"' for a in (npm, *args))
        return ["cmd", "/s", "/c", f'"{line}"']
    return [npm, *args]


def _npm_global_root():
    npm = _npm_on_path()
    if not npm:
        return None
    try:
        out = subprocess.run(_npm_argv(npm, "root", "-g"),
                             capture_output=True, text=True, timeout=20)
    except Exception:
        return None
    if out.returncode != 0:
        return None
    lines = [line.strip() for line in out.stdout.splitlines() if line.strip()]
    return Path(lines[-1]) if lines else None


def _global_candidate_roots():
    """Roots that may hold a global docx install, as (label, path) pairs."""
    roots = []
    for entry in os.environ.get("NODE_PATH", "").split(os.pathsep):
        entry = entry.strip()
        if entry:
            roots.append(("NODE_PATH", Path(entry)))
    npm_root = _npm_global_root()
    if npm_root is not None:
        roots.append(("npm root -g", npm_root))
    roots.append(("well-known path", Path("/home/kimi/.npm-global/lib/node_modules")))
    roots.append(("well-known path", Path.home() / ".npm-global" / "lib" / "node_modules"))
    roots.append(("well-known path", Path("/usr/local/lib/node_modules")))
    roots.append(("well-known path", Path("/usr/lib/node_modules")))
    roots.append(("well-known path", Path("/opt/homebrew/lib/node_modules")))  # Apple Silicon
    appdata = os.environ.get("APPDATA")
    if appdata:
        roots.append(("well-known path", Path(appdata) / "npm" / "node_modules"))
    seen, unique = set(), []
    for label, root in roots:
        key = str(root)
        if key not in seen:
            seen.add(key)
            unique.append((label, root))
    return unique


def _bundled_npm_candidates():
    """Best-effort probe for node runtimes bundled with the Kimi desktop /
    daimon installs, which carry their own npm (typically no npm on PATH)."""
    home = Path.home()
    candidates = []
    if sys.platform.startswith("win"):
        local = os.environ.get("LOCALAPPDATA")
        if local:
            base = Path(local)
            candidates += [
                base / "kimi-desktop" / "node" / "npm.cmd",
                base / "kimi-desktop" / "runtime" / "node" / "npm.cmd",
                base / "Programs" / "kimi-desktop" / "resources" / "node" / "npm.cmd",
            ]
        candidates.append(home / ".kimi" / "daimon-bundle" / "node" / "npm.cmd")
    else:
        candidates += [
            home / ".kimi" / "daimon-bundle" / "node" / "bin" / "npm",
            home / ".kimi" / "node" / "bin" / "npm",
        ]
        if sys.platform == "darwin":
            candidates.append(home / "Library" / "Application Support"
                              / "kimi-desktop" / "node" / "bin" / "npm")
    return candidates


def _find_npm():
    npm = _npm_on_path()
    if npm:
        return npm
    for candidate in _bundled_npm_candidates():
        if candidate.is_file():
            return str(candidate)
    return None


def _find_node():
    """node for `render`: PATH first, then the node runtimes bundled with
    the Kimi desktop / daimon installs (their npm sits next to the node
    binary). Work-side Windows machines typically have no global node —
    gating render on PATH alone would misreport that as E_NO_BROWSER."""
    on_path = shutil.which("node")
    if on_path:
        return on_path
    exe = "node.exe" if sys.platform.startswith("win") else "node"
    for candidate in _bundled_npm_candidates():
        if candidate.is_file():
            node = candidate.parent / exe
            if node.is_file():
                return str(node)
    return None


def _npm_run_env(npm):
    """Env for running npm: when npm comes from a bundled runtime instead of
    PATH, its sibling bin directory must be prepended to PATH or the npm
    shebang (#!/usr/bin/env node) cannot find node and the install fails."""
    if _npm_on_path():
        return None
    env = dict(os.environ)
    env["PATH"] = str(Path(npm).parent) + os.pathsep + env.get("PATH", "")
    return env


def _copy_package_closure(name, source_root, dest_modules, seen, missing):
    """Copy <name> from source_root into dest_modules, then recurse into the
    dependencies its package.json declares (they are looked up in the same
    root first, then in the package's own nested node_modules). Plain copies
    only: creating symlinks on Windows needs privileges."""
    if name in seen:
        return
    seen.add(name)
    dest = dest_modules / name
    if not (dest / "package.json").is_file():
        shutil.copytree(source_root / name, dest, dirs_exist_ok=True)
    try:
        pkg = json.loads((dest / "package.json").read_text(encoding="utf-8"))
        deps = list(pkg.get("dependencies") or {})
    except Exception:
        deps = []
    for dep in deps:
        if (dest_modules / dep / "package.json").is_file():
            continue
        if (dest / "node_modules" / dep / "package.json").is_file():
            continue  # a nested copy already satisfies it
        for cand_root in (source_root, source_root / name / "node_modules"):
            if (cand_root / dep / "package.json").is_file():
                _copy_package_closure(dep, cand_root, dest_modules, seen, missing)
                break
        else:
            missing.append(dep)


def _materialize_docx(global_root, script_dir):
    """Copy docx and its dependency closure from a global root into
    <script_dir>/node_modules; returns True when docx is in place."""
    dest_modules = Path(script_dir) / "node_modules"
    missing = []
    try:
        _copy_package_closure("docx", Path(global_root), dest_modules, set(), missing)
    except OSError:
        return False
    if missing:
        print(f"⚠ global copy could not resolve these dependencies: {', '.join(missing)}")
    return (dest_modules / "docx" / "package.json").is_file()


def _vendored_docx_version():
    try:
        return json.loads((VENDOR_DOCX_DIR / "package.json")
                          .read_text(encoding="utf-8")).get("version")
    except Exception:
        return None


def _materialize_vendored_docx(script_dir):
    """Copy the vendored docx package (a self-contained UMD bundle with no
    dependencies, shipped under vendor/docx/) into <script_dir>/node_modules;
    returns True when docx is in place. Offline-safe: plain file copies of
    three known files, nothing downloaded. The vendored copy is the pinned
    build dependency: a node_modules/docx already sitting in the workspace
    only survives when it IS the vendored version — anything else (an older
    materialization, an npm-installed different version) is overwritten so
    every machine builds with the same docx."""
    dest = Path(script_dir) / "node_modules" / "docx"
    vendored = _vendored_docx_version()
    try:
        pkg = dest / "package.json"
        if pkg.is_file():
            try:
                existing = json.loads(pkg.read_text(encoding="utf-8")).get("version")
            except Exception:
                existing = None
            if existing and existing == vendored and find_docx(script_dir):
                return True  # already the vendored copy, resolvable
        dest.mkdir(parents=True, exist_ok=True)
        for name in ("index.js", "package.json", "LICENSE"):
            shutil.copyfile(VENDOR_DOCX_DIR / name, dest / name)
        if pkg.is_file():
            print(f"▶ Materializing vendored docx {vendored or ''} into "
                  f"{Path(script_dir) / 'node_modules'}")
    except OSError:
        return False
    return (dest / "package.json").is_file()


def ensure_docx(script_dir):
    """Layered resolution of the docx npm package for script_dir.

    Layer 1: materialize the vendored copy bundled with the plugin — the
    pinned version always wins, so every machine builds with the same docx
    (skipped when DOCX_PY_NO_VENDOR is set). Layer 2: local lookup
    (find_docx). Layer 3: discover a global install (NODE_PATH,
    `npm root -g`, well-known roots) and materialize it into
    script_dir/node_modules. Layer 4: `npm install docx` into script_dir
    (npmmirror registry first, default registry as retry) — the last
    resort, bounded to fail fast. Returns (found_path_or_None, attempts);
    failures only fall through to the next layer, they never raise — not
    even unexpected ones (an unreadable directory, a disappearing home
    dir).
    """
    attempts = []
    try:
        if not os.environ.get("DOCX_PY_NO_VENDOR"):
            if _materialize_vendored_docx(script_dir):
                found = find_docx(script_dir)
                if found:
                    return found, attempts
            attempts.append("materialize vendored docx (offline-safe)")

        found = find_docx(script_dir)
        if found:
            return found, attempts
        attempts.append("local node_modules lookup from the script directory upward")

        for label, root in _global_candidate_roots():
            if not (root / "docx" / "package.json").is_file():
                continue
            print(f"▶ Found global docx under {root} ({label}); "
                  f"materializing it into {Path(script_dir) / 'node_modules'}")
            if _materialize_docx(root, script_dir):
                found = find_docx(script_dir)
                if found:
                    return found, attempts
            attempts.append(f"materialize global install at {root} ({label})")

        npm = _find_npm()
        if npm:
            for extra, label in ((["--registry=https://registry.npmmirror.com"], "npmmirror registry"),
                                 ([], "default registry")):
                cmd = _npm_argv(npm, "install", "--prefix", str(script_dir), "docx",
                                "--no-audit", "--no-fund", "--no-save", "--no-package-lock",
                                "--fetch-retries=1", "--fetch-timeout=45000", *extra)
                print(f"▶ Installing docx into {script_dir} via npm ({label})")
                try:
                    rc = subprocess.run(cmd, timeout=90, env=_npm_run_env(npm)).returncode
                except Exception:
                    rc = 1
                if rc == 0:
                    found = find_docx(script_dir)
                    if found:
                        return found, attempts
                attempts.append(f"npm install docx ({label})")
        else:
            attempts.append("npm not found; automatic install unavailable")
        return None, attempts
    except Exception as exc:
        attempts.append(f"automatic resolution aborted unexpectedly: {exc!r}")
        return None, attempts


def _missing_docx_lines(script_dir, attempts):
    lines = [
        "MISSING docx npm package.\n",
        "Install it in the build script's project directory:",
        f'  cd "{script_dir}" && npm install docx\n',
        "Node resolves bare imports from the script directory upward;",
        "a global or unrelated install only becomes visible once it is",
        "materialized into the script directory.",
    ]
    if attempts:
        lines.append("\nAutomatic resolution was attempted and failed:")
        lines.extend(f"  - {a}" for a in attempts)
    return lines


def _dir_has_docx_script(start_dir):
    """True when a top-level .js/.mjs/.cjs file in start_dir imports/requires
    docx; materialization only runs for directories that actually need the
    package."""
    try:
        for entry in sorted(Path(start_dir).iterdir()):
            if (entry.is_file() and entry.suffix in (".js", ".mjs", ".cjs")
                    and script_uses_docx_package(entry)):
                return True
    except OSError:
        pass
    return False


def check_docx(start_dir="."):
    if not Path(start_dir).is_dir():
        print(f"MISSING docx npm package (start directory does not exist: {start_dir}).")
        return 1
    found = find_docx(start_dir)
    if found:
        print(f"FOUND docx: {found}")
        return 0
    script_dir = Path(start_dir).resolve()
    attempts = []
    if _dir_has_docx_script(script_dir):
        found, attempts = ensure_docx(script_dir)
        if found:
            print(f"FOUND docx: {found}")
            return 0
    for line in _missing_docx_lines(script_dir, attempts):
        print(line)
    return 1


# ---------- build ----------

def run_build(script, output):
    need_cmd("node")
    script_path = Path(script)
    if not script_path.is_file():
        die(f"Script not found: {script}")
    if not output:
        usage_error("build expects an output .docx path as the second argument.",
                    command="build")

    script_dir = script_path.resolve().parent
    output_path = Path(output).resolve()
    try:
        output_path.parent.mkdir(parents=True, exist_ok=True)
    except OSError as exc:
        die(f"无法创建输出目录：{output_path.parent}（{exc.strerror or exc}）。",
            hint="请把命令的第二个参数（输出路径）改到一个可写的目录后重新运行同一命令。", code=3)
    # Generate to a temp name in the same directory, then replace: a failed
    # build must not destroy the previous deliverable (the old code
    # unlinked it before node even ran).
    try:
        fd, gen_tmp = tempfile.mkstemp(prefix=output_path.name + ".",
                                       suffix=".docx", dir=output_path.parent)
        os.close(fd)
    except OSError as exc:
        die(f"无法在输出目录创建临时文件：{output_path.parent}（{exc.strerror or exc}）。",
            hint="目录可能不可写或已满；请把命令的第二个参数（输出路径）改到一个可写的目录后重新运行同一命令。",
            code=3)
    gen_path = Path(gen_tmp)
    gen_path.unlink()               # the script must create argv[2] itself

    exec_script = script_path
    temp_script = None
    if (script_path.suffix == ".js" and not package_type_is_module(script_dir)
            and script_looks_like_esm(script_path)):
        try:
            fd, tmp = tempfile.mkstemp(prefix=script_path.stem + ".docx-build.",
                                       suffix=".mjs", dir=script_dir)
            os.close(fd)
        except OSError as exc:
            die(f"无法在脚本目录创建临时文件：{script_dir}（{exc.strerror or exc}）。",
                hint="ESM .js 脚本需要在该目录写一个临时 .mjs 副本；请确认目录可写，或把脚本改名为 .mjs 后重新运行。")
        shutil.copyfile(script_path, tmp)
        temp_script = Path(tmp)
        exec_script = temp_script

    keep_gen = False            # file-lock branch keeps the generated temp file
    try:
        print("▶ Syntax check")
        if run(["node", "--check", str(exec_script)]).returncode != 0:
            die("syntax check failed (node --check) — the error is above")

        print("▶ docx-js lint")
        if run_lint([str(script_path)]) != 0:
            die("docx-js lint failed — the findings are above")

        if script_uses_docx_package(script_path):
            found, attempts = ensure_docx(script_dir)
            if not found:
                hint = (f'Install it in the script\'s project directory:\n'
                        f'  cd "{script_dir}" && npm install docx\n'
                        f'Check again with: docx.py check-docx "{script_dir}"')
                if attempts:
                    hint += ("\nAutomatic resolution was attempted and failed:\n"
                             + "".join(f"  - {a}\n" for a in attempts))
                die(f'Cannot find npm package "docx" for {script_dir}.', hint=hint)

        print("▶ Generate")
        if run(["node", str(exec_script), str(gen_path)]).returncode != 0:
            die("generation failed (node exited non-zero) — the error "
                "is above")
        if not gen_path.is_file():
            die(f"Generation finished but output was not written: {output_path}",
                hint="The script must write process.argv[2].")

        print("▶ Auto-fix and validate")
        if _lxml_missing():
            # The document is already generated; only the gate cannot run.
            # Deliver with the skip disclosed instead of dying on a traceback.
            print("⚠ gate: skipped (lxml missing) — the document was built "
                  "but could not be validated")
            print(LXML_INSTALL_HINT)
        elif run_validate(str(gen_path)) != 0:
            die("validation gate failed — the violations are above")

        try:
            os.replace(gen_path, output_path)
        except OSError:
            # Windows locks files opened in Word/WPS: os.replace then fails
            # with PermissionError (WinError 5). Keep the temp file so the
            # passed build is not lost, and exit with a dedicated code.
            keep_gen = True
            print(f"错误：无法写入目标文件（可能正被 Word/WPS 等程序占用，或当前用户没有写入权限）：{output_path}",
                  file=sys.stderr)
            print("本次构建已通过校验，内容没有丢失，无需修改脚本。按以下任一方式处理：",
                  file=sys.stderr)
            print(f"  1. 生成结果已完整保留在临时文件：{gen_path}", file=sys.stderr)
            print("  2. 请用户关闭 Word/WPS 等占用该文件的程序，然后重新运行同一条命令即可；",
                  file=sys.stderr)
            print(f"  3. 或者把命令的第二个参数（输出路径）改成一个新文件名重新运行，另存为新文档；"
                  f"也可以在关闭占用后直接把上面的临时文件重命名为 {output_path.name}。",
                  file=sys.stderr)
            sys.exit(3)
        print(f"✓ Done: {output_path}")
    finally:
        if temp_script is not None:
            temp_script.unlink(missing_ok=True)
        if not keep_gen:
            gen_path.unlink(missing_ok=True)  # no-op after a successful replace


USAGE = __doc__


RENDER_SCRIPT = SCRIPT_DIR / "render" / "dock_render.mjs"


def run_render(file, out_dir):
    """Visual QA through doc-k (dock_render.mjs). Output is passed through
    verbatim; exit 4/5 mean the check could not run (no node/browser,
    doc-k unreachable) and must be disclosed, never replaced by LibreOffice."""
    src = Path(file)
    if not src.is_file():
        die(f"File not found: {file}", code=2)
    if src.suffix.lower() != ".docx":
        usage_error(f"render expects a .docx file, got: {file}", command="render")
    node = _find_node()
    if node is None:
        print("E_NO_BROWSER: node is not installed (neither on PATH nor in the bundled "
              "Kimi runtimes), so the doc-k render cannot run.", file=sys.stderr)
        print("Visual QA is unavailable here — do not retry and do not render with LibreOffice; "
              "say so in one line and deliver on the validation gate (docx.py validate).", file=sys.stderr)
        return 4
    proc = run([node, str(RENDER_SCRIPT), str(src.resolve()), str(Path(out_dir).resolve())])
    return proc.returncode


def _flag_hint(rest):
    """Models often reach for --output/--file style flags; every command
    except md2docx takes positional paths only."""
    flags = [a for a in rest if a.startswith("--")]
    if flags:
        return (f"This command takes positional paths only — {flags[0]} is not a "
                "supported flag (only md2docx has --flags). Pass the paths in the "
                "order shown above.")
    return None


def main():
    args = sys.argv[1:]
    if not args or args[0] in ("help", "-h", "--help"):
        print(USAGE)
        return 0
    cmd, rest = args[0], args[1:]
    if cmd == "build":
        if len(rest) != 2:
            usage_error(
                f"build expects exactly 2 arguments (<script.js> <output.docx>), "
                f"got {len(rest)}: {' '.join(rest) or '(none)'}.",
                command="build", extra_hint=_flag_hint(rest))
        run_build(rest[0], rest[1])
        return 0
    if cmd == "validate":
        if len(rest) != 1:
            usage_error(
                f"validate expects exactly 1 argument (<file.docx>), "
                f"got {len(rest)}: {' '.join(rest) or '(none)'}.",
                command="validate", extra_hint=_flag_hint(rest))
        if _lxml_missing():
            # The user explicitly asked for validation: fail loudly (exit 2)
            # with the install path, instead of a leaked ImportError.
            print("Error: the validation gate could not run — lxml is not installed.",
                  file=sys.stderr)
            print(LXML_INSTALL_HINT, file=sys.stderr)
            return 2
        return run_validate(rest[0])
    if cmd == "lint":
        if not rest:
            usage_error("lint expects at least 1 script path, got none.",
                        command="lint")
        return run_lint(rest)
    if cmd == "md2docx":
        if not rest or rest[0].startswith("--"):
            usage_error("md2docx expects the Markdown file as its first argument, "
                        f"got: {' '.join(rest) or '(none)'}.",
                        command="md2docx")
        run_md2docx(rest[0], rest[1:])
        return 0
    if cmd == "check-docx":
        if len(rest) > 1:
            usage_error(
                f"check-docx expects at most 1 argument ([start-dir]), "
                f"got {len(rest)}: {' '.join(rest)}.",
                command="check-docx")
        return check_docx(rest[0] if rest else ".")
    if cmd == "render":
        if len(rest) != 2:
            usage_error(
                f"render expects exactly 2 arguments (<file.docx> <qa-dir>), "
                f"got {len(rest)}: {' '.join(rest) or '(none)'}.",
                command="render", extra_hint=_flag_hint(rest))
        return run_render(rest[0], rest[1])
    suggestion = difflib.get_close_matches(cmd, COMMANDS, n=1, cutoff=0.5)
    message = f"unknown command: {cmd!r}."
    if suggestion:
        message += f" Did you mean {suggestion[0]!r}?"
    usage_error(
        message,
        command=suggestion[0] if suggestion else None,
        extra_hint=f"Valid commands: {', '.join(COMMANDS)} (or `help`).\n"
                   "Most common: python3 docx.py build /abs/path/create.js /abs/path/output.docx")


if __name__ == "__main__":
    sys.exit(main())
