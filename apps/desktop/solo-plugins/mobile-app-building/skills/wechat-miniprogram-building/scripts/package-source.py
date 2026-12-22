#!/usr/bin/env python3
"""Build a source archive from source roots/config, never a recursive project dump."""

import argparse
import json
import os
import re
import tempfile
import zipfile
from pathlib import Path, PurePosixPath

SUFFIXES = {
    ".js",
    ".json",
    ".ts",
    ".tsx",
    ".jsx",
    ".vue",
    ".wxml",
    ".wxss",
    ".wxs",
    ".css",
    ".scss",
    ".sass",
    ".less",
    ".html",
    ".svg",
    ".png",
    ".jpg",
    ".jpeg",
    ".gif",
    ".webp",
    ".ico",
    ".ttf",
    ".woff",
    ".woff2",
    ".mp3",
    ".mp4",
    ".wav",
    ".wasm",
    ".md",
    ".txt",
}
SKIP_DIRS = {"node_modules", ".git", ".svn", "output", "coverage", "__pycache__"}
SKIP_NAMES = {"dummy.key", "preview.credentials.json", "project.private.config.json"}
# Credential names match on separator word boundaries, avoiding false positives
# on legitimate helpers like classPrivateFieldGet; camelCase key files are
# covered by extension (.key/.pem/.p12/.pfx) and BEGIN PRIVATE KEY content scans.
CRED_NAME_RE = re.compile(
    r"(^|[._-])(credentials?|secrets?|private)([._-]|$)", re.IGNORECASE
)
ROOT_FILES = {
    "project.config.json",
    "package.json",
    "package-lock.json",
    "pnpm-lock.yaml",
    "yarn.lock",
    "README.md",
    "tsconfig.json",
}


def inside(root, target):
    return target == root or root in target.parents


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("project")
    parser.add_argument("output")
    parser.add_argument(
        "--include",
        action="append",
        default=[],
        help="Additional project-relative source file/directory",
    )
    parser.add_argument(
        "--exclude",
        action="append",
        default=[],
        help="Exclude an actual credential/file path (relative to project or absolute)",
    )
    args = parser.parse_args()
    root = Path(args.project).resolve(strict=True)
    out = Path(args.output).resolve()
    if inside(root, out) or out.exists():
        raise ValueError("output must be outside the project directory and must not exist yet")
    cfg = json.loads((root / "project.config.json").read_text(encoding="utf-8"))
    source_cfg = os.path.normpath(cfg.get("miniprogramRoot", "."))
    source = (root / source_cfg).resolve(strict=True)
    if not inside(root, source) or not (source / "app.json").is_file():
        raise ValueError("invalid miniprogramRoot or missing app.json")
    source_arc = PurePosixPath(Path(source_cfg).as_posix())

    def arcname(p):
        # The configured root may be a symlink pointing inside the project
        # (allowed by assertNoExternalLinks); archive under the configured
        # relative root name (e.g. miniprogram/) rather than the link target's
        # real directory name, or the IDE cannot find app.json when the user
        # imports per project.config.json.
        if inside(source, p):
            rel = p.relative_to(source).as_posix()
            return rel if str(source_arc) == "." else (source_arc / rel).as_posix()
        return p.relative_to(root).as_posix()
    roots = [source]
    if cfg.get("cloudfunctionRoot"):
        roots.append(root / cfg["cloudfunctionRoot"])
    roots.extend(root / value for value in args.include)
    explicit_files = {p.resolve() for p in roots if p.is_file()}
    exclude = {(root / value).resolve() for value in args.exclude}
    if os.environ.get("WX_PRIVATE_KEY"):
        exclude.add(Path(os.environ["WX_PRIVATE_KEY"]).resolve())
    def walk_tree(base):
        # Yield (logical, real) file pairs. Internal symlinks (the same class
        # assertNoExternalLinks allows) are materialized at the link's logical
        # path after containment and cycle checks, so a linked page directory is
        # packed instead of silently dropped; links that are external, broken,
        # excluded, or cyclic yield a None real path and are listed as omitted.
        pending = [(base, base, (base,))]
        while pending:
            logical_dir, real_dir, chain = pending.pop()
            with os.scandir(real_dir) as entries:
                listing = sorted(entries, key=lambda e: e.name)
            for entry in listing:
                logical = logical_dir / entry.name
                real = Path(entry.path)
                if entry.is_symlink():
                    target = real.resolve()
                    if not inside(root, target):
                        yield logical, None
                    elif target.is_dir():
                        if target in chain or any(inside(e, target) for e in exclude):
                            yield logical, None
                        else:
                            pending.append((logical, target, chain + (target,)))
                    elif target.is_file():
                        yield logical, target
                    else:
                        yield logical, None
                elif entry.is_dir(follow_symlinks=False):
                    if entry.name in SKIP_DIRS or entry.name.startswith("."):
                        continue
                    if any(inside(e, real.resolve()) for e in exclude):
                        continue
                    pending.append((logical, real, chain))
                else:
                    yield logical, real

    pairs = []
    for name in ROOT_FILES:
        p = root / name
        if p.is_symlink():
            target = p.resolve()
            pairs.append((p, target if inside(root, target) and target.is_file() else None))
        elif p.is_file():
            pairs.append((p, p))
    for base in roots:
        if base.is_symlink() or not inside(root, base.resolve(strict=True)):
            raise ValueError("external paths or symlinks are not allowed as include roots: " + str(base))
        if base.is_file():
            pairs.append((base, base))
            continue
        pairs.extend(walk_tree(base))
    unique = {}
    for pair in pairs:
        unique.setdefault(pair[0], pair)
    selected = []
    omitted = []
    for logical, real in sorted(unique.values(), key=lambda pair: pair[0].as_posix()):
        arc = arcname(logical)
        resolved = real if real is None else real.resolve()
        if (
            real is None
            # FIFO/socket/device files: read_bytes would block forever; pack regular files only
            or not real.is_file()
            or not inside(root, resolved)
            or resolved in exclude
            or any(inside(e, resolved) for e in exclude)
            or logical.name.startswith(".")
            or logical.name in SKIP_NAMES
            or CRED_NAME_RE.search(logical.name)
            or logical.suffix.lower()
            in {".key", ".pem", ".p12", ".pfx", ".zip", ".gz", ".tar"}
            or (
                logical.suffix.lower() not in SUFFIXES
                and logical.name not in ROOT_FILES
                and resolved not in explicit_files
            )
        ):
            omitted.append(arc)
            continue
        data = real.read_bytes()
        if re.search(rb"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----", data):
            raise ValueError("private key content detected; packaging aborted: " + arc)
        selected.append((arc, data))
    if not any(n == arcname(source / "app.json") for n, _ in selected):
        raise ValueError("app.json missing after filtering")
    out.parent.mkdir(parents=True, exist_ok=True)
    # Publish the finished zip atomically, without replacing an existing archive.
    fd, temp = tempfile.mkstemp(prefix=".miniprogram-", suffix=".zip", dir=out.parent)
    os.close(fd)
    try:
        with zipfile.ZipFile(temp, "w", zipfile.ZIP_DEFLATED) as z:
            for name, data in selected:
                z.writestr(name, data)
        # Delivery self-check: every page app.json references must exist in the
        # archive, so an omitted link can never ship a package whose configured
        # pages are missing.
        with zipfile.ZipFile(temp) as z:
            names = set(z.namelist())
        app_cfg = json.loads((source / "app.json").read_text(encoding="utf-8"))
        app_arc = arcname(source / "app.json")
        base_arc = app_arc.rsplit("/", 1)[0] + "/" if "/" in app_arc else ""
        pages = list(app_cfg.get("pages") or [])
        for sub in app_cfg.get("subpackages") or app_cfg.get("subPackages") or []:
            prefix = (sub.get("root") or "").strip("/")
            pages.extend((prefix + "/" + p) if prefix else p for p in sub.get("pages") or [])
        missing = [
            page
            for page in pages
            if base_arc + page + ".wxml" not in names
            or not any(
                base_arc + page + ext in names for ext in (".js", ".ts", ".jsx", ".tsx")
            )
        ]
        if missing:
            raise ValueError(
                "app.json references pages missing from the archive: " + ", ".join(missing)
            )
        os.link(temp, out)
    finally:
        Path(temp).unlink(missing_ok=True)
    print(
        "PACKAGE_OK "
        + json.dumps(
            {"zip": str(out), "files": [n for n, _ in selected], "omitted": omitted},
            ensure_ascii=False,
        )
    )


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, zipfile.BadZipFile) as error:
        raise SystemExit("PACKAGE_FAIL " + str(error))
