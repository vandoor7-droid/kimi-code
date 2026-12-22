"""Find Node or prepare a verified portable runtime outside the installed plugin.

Build, preview and WeChat entry points share this runtime. Read-only checks never download.
No administrator privileges, registry changes, or persistent PATH edits are used.
"""
import argparse
import hashlib
import http.client
import json
import os
import platform
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.request
import zipfile
import uuid
from contextlib import contextmanager
from pathlib import Path, PurePosixPath

VERSION = "24.21.0"
# Official https://nodejs.org/dist/v24.21.0/SHASUMS256.txt; pin before executing.
ARCHIVES = {
    ("win32", "x64"): ("zip", "158f7685b44de51f6c0df1d153526cbcd3e1bc739a8dfc607721cef75de9e541"),
    ("win32", "arm64"): ("zip", "8779b1bde1d39f8d420e3b57aa657b39891af434d3de44a919044cec06785921"),
    ("darwin", "x64"): ("tar.gz", "1462cb3b3046b815cf8ea436d3da450ec1a9f11dac7e5a46b0ada5305d7e8097"),
    ("darwin", "arm64"): ("tar.gz", "bed7eea5325e1108f32ce5228ddd6a5f0f08a499ee42aa7442aea583702f6057"),
    ("linux", "x64"): ("tar.gz", "6e1db87ef58b8819e5d5402eff1536491b18edd8eb7bee5ef7897876e88dc5ff"),
    ("linux", "arm64"): ("tar.gz", "724282c3b43aec998aa9527380465b45d229e021b58035f5f4f63095eabfe5d5"),
}


class NodeRuntimeError(OSError):
    pass


def host_target(host=None, machine=None):
    host = host or sys.platform
    machine = (machine or platform.machine()).lower()
    arch = {"amd64": "x64", "x86_64": "x64", "x64": "x64",
            "arm64": "arm64", "aarch64": "arm64"}.get(machine)
    if (host, arch) not in ARCHIVES:
        raise NodeRuntimeError(f"NODE_RUNTIME_UNSUPPORTED: {host}/{machine}; provide MOBILE_APP_NODE pointing to Node 20+")
    return host, arch


def cache_root(env, host):
    if env.get("MOBILE_APP_NODE_CACHE"):
        return Path(env["MOBILE_APP_NODE_CACHE"]).expanduser().absolute()
    if host == "win32" and env.get("LOCALAPPDATA"):
        return Path(env["LOCALAPPDATA"]) / "mobile-app-building/Cache/node"
    return Path.home() / ".cache/mobile-app-building/node"


def node_version(path, env):
    try:
        result = subprocess.run([str(path), "--version"], env=env, capture_output=True,
                                text=True, timeout=10)
        match = re.fullmatch(r"v(\d+)\.(\d+)\.(\d+)\s*", result.stdout)
        if result.returncode == 0 and match and int(match[1]) >= 20:
            return ".".join(match.groups())
    except (OSError, subprocess.TimeoutExpired):
        pass
    return None


def digest(path):
    sha = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            sha.update(block)
    return sha.hexdigest()


def npm_cli(node, tool="npm"):
    """Resolve a package-manager CLI from the selected Node installation."""
    binary = Path(node).resolve()
    bases = [binary.parent / "node_modules/npm/bin",
             binary.parent.parent / "lib/node_modules/npm/bin"]
    for base in bases:
        if all((base / name).is_file() for name in ("npm-cli.js", "npx-cli.js")):
            return str((base / f"{tool}-cli.js").resolve())
    raise NodeRuntimeError("NODE_RUNTIME_TOOLCHAIN_INCOMPLETE: selected Node lacks its npm/npx CLIs; provide a complete Node installation or unset MOBILE_APP_NODE to prepare one automatically")


def npm_ready(node, env):
    try:
        result = subprocess.run([str(node), npm_cli(node), "--version"],
                                env=node_environment(node, env), capture_output=True,
                                text=True, timeout=10)
        return result.returncode == 0 and bool(re.fullmatch(r"\d+\.\d+\.\d+\s*", result.stdout))
    except (OSError, subprocess.TimeoutExpired):
        return False


def cached_node(directory, host, env):
    binary = directory / ("node.exe" if host == "win32" else "bin/node")
    try:
        receipt = json.loads((directory / ".runtime.json").read_text(encoding="utf-8"))
        approved = {checksum for (system, _), (_, checksum) in ARCHIVES.items() if system == host}
        if (receipt["version"] == VERSION and receipt["archive_sha256"] in approved
                and receipt["binary_sha256"] == digest(binary)):
            if node_version(binary, env) == VERSION:
                return binary.resolve()
    except (OSError, ValueError, KeyError):
        pass
    return None


def existing_node(env, host, require_npm=False):
    explicit = env.get("MOBILE_APP_NODE")
    if explicit:
        path = Path(explicit).expanduser().absolute()
        if path.is_file() and node_version(path, env):
            if require_npm and not npm_ready(path, env):
                raise NodeRuntimeError("NODE_RUNTIME_TOOLCHAIN_INCOMPLETE: MOBILE_APP_NODE lacks working npm/npx; select a complete installation or unset the override for automatic setup")
            return path.resolve()
        raise NodeRuntimeError("NODE_RUNTIME_INVALID: MOBILE_APP_NODE must identify a runnable Node 20+ executable")
    candidates = [shutil.which("node", path=env.get("PATH", ""))]
    if host == "win32":
        for key, suffix in [("ProgramFiles", "nodejs/node.exe"),
                            ("ProgramW6432", "nodejs/node.exe"),
                            ("LOCALAPPDATA", "Programs/nodejs/node.exe")]:
            # dict(os.environ) uses uppercase keys on Windows; tests and
            # explicit child environments may use the usual mixed spelling.
            value = env.get(key) or env.get(key.upper())
            if value:
                candidates.append(str(Path(value) / suffix))
    for candidate in candidates:
        if candidate and Path(candidate).is_file() and node_version(candidate, env) and (not require_npm or npm_ready(candidate, env)):
            return Path(candidate).resolve()
    return None


def download(url, destination, expected, report, deadline_seconds=120):
    deadline = time.monotonic() + deadline_seconds
    size = destination.stat().st_size if destination.exists() else 0
    if size > 128 * 1024 * 1024:
        destination.unlink()
        size = 0
    if size and digest(destination) == expected:
        return
    last_report = 0
    request = urllib.request.Request(url, headers={"Range": f"bytes={size}-"} if size else {})
    report(f"NODE_RUNTIME downloading Node {VERSION} from nodejs.org")
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            if not response.geturl().startswith("https://nodejs.org/dist/"):
                raise NodeRuntimeError("NODE_RUNTIME_DOWNLOAD_FAILED: unexpected download redirect")
            if response.status == 206:
                match = re.fullmatch(r"bytes (\d+)-(\d+)/(\d+)", response.headers.get("Content-Range", ""))
                if not match or int(match[1]) != size or not size <= int(match[2]) < int(match[3]):
                    raise NodeRuntimeError("NODE_RUNTIME_DOWNLOAD_FAILED: invalid resume response")
                total = int(match[3])
            elif response.status == 200:
                size = 0  # Server ignored Range: replace, never append a full archive.
                length = response.headers.get("Content-Length", "")
                total = int(length) if length.isdigit() else None
            else:
                raise NodeRuntimeError("NODE_RUNTIME_DOWNLOAD_FAILED: unexpected HTTP status")
            with destination.open("ab" if size else "wb") as output:
                while True:
                    if time.monotonic() >= deadline:
                        raise NodeRuntimeError(f"NODE_RUNTIME_DOWNLOAD_FAILED: download exceeded {deadline_seconds} seconds; partial download retained for retry")
                    block = response.read(256 * 1024)
                    if not block:
                        break
                    size += len(block)
                    if size > 128 * 1024 * 1024:
                        raise NodeRuntimeError("NODE_RUNTIME_DOWNLOAD_FAILED: archive exceeded size limit")
                    output.write(block)
                    output.flush()  # Preserve progress even if the bounded worker is killed.
                    if time.monotonic() - last_report >= 5:
                        report(f"NODE_RUNTIME downloaded {size // (1024 * 1024)} MiB")
                        last_report = time.monotonic()
            if total is not None and size < total:
                raise NodeRuntimeError("NODE_RUNTIME_DOWNLOAD_FAILED: incomplete archive; partial download retained for retry")
    except urllib.error.HTTPError as error:
        if error.code == 416:
            destination.unlink(missing_ok=True)
        raise NodeRuntimeError(f"NODE_RUNTIME_DOWNLOAD_FAILED: HTTP {error.code}; retry to prepare Node") from error
    except (OSError, urllib.error.URLError, http.client.HTTPException) as error:
        if size > 128 * 1024 * 1024:
            destination.unlink(missing_ok=True)
        if isinstance(error, NodeRuntimeError):
            raise
        raise NodeRuntimeError(f"NODE_RUNTIME_DOWNLOAD_FAILED: {error}; existing APK/app remains usable") from error
    if digest(destination) != expected:
        destination.unlink(missing_ok=True)
        raise NodeRuntimeError("NODE_RUNTIME_CHECKSUM_FAILED: downloaded archive rejected before extraction or execution")


def extract_archive(archive, directory, bundle):
    """Only extract bounded members under the expected bundle; defer symlinks."""
    def member_path(name):
        path = PurePosixPath(name)
        if "\\" in name or ":" in name or path.is_absolute() or ".." in path.parts or not path.parts or path.parts[0] != bundle:
            raise NodeRuntimeError("NODE_RUNTIME_ARCHIVE_INVALID: unsafe archive path")
        return directory.joinpath(*path.parts)

    total = 0
    if archive.suffix == ".zip":
        with zipfile.ZipFile(archive) as source:
            for info in source.infolist():
                dest = member_path(info.filename)
                total += info.file_size
                if total > 512 * 1024 * 1024 or (info.external_attr >> 16) & 0o170000 == 0o120000:
                    raise NodeRuntimeError("NODE_RUNTIME_ARCHIVE_INVALID: oversized archive or ZIP symlink")
                if info.is_dir():
                    dest.mkdir(parents=True, exist_ok=True)
                else:
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    with source.open(info) as src, dest.open("xb") as out:
                        shutil.copyfileobj(src, out)
    else:
        links = []
        with tarfile.open(archive, "r:gz") as source:
            for info in source:
                dest = member_path(info.name)
                total += info.size
                if total > 512 * 1024 * 1024:
                    raise NodeRuntimeError("NODE_RUNTIME_ARCHIVE_INVALID: oversized archive")
                if info.isdir():
                    dest.mkdir(parents=True, exist_ok=True)
                elif info.isfile():
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    with source.extractfile(info) as src, dest.open("xb") as out:
                        shutil.copyfileobj(src, out)
                    dest.chmod(info.mode & 0o777)
                elif info.issym():
                    links.append((dest, info.linkname))
                else:
                    raise NodeRuntimeError("NODE_RUNTIME_ARCHIVE_INVALID: unsupported archive member")
        root = (directory / bundle).resolve()
        for dest, target in links:
            if PurePosixPath(target).is_absolute() or "\\" in target or ":" in target:
                raise NodeRuntimeError("NODE_RUNTIME_ARCHIVE_INVALID: unsafe archive link")
            try:
                (dest.parent / target).resolve().relative_to(root)
            except (ValueError, RuntimeError) as error:
                raise NodeRuntimeError("NODE_RUNTIME_ARCHIVE_INVALID: escaping archive link") from error
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.symlink_to(target)


def publish_runtime(prepared, target, host, env, report, timeout=10):
    """Publish atomically; Windows may briefly retain an executed PE/file handle."""
    deadline = time.monotonic() + timeout
    reported = False
    while True:
        try:
            prepared.rename(target)
            return
        except OSError as error:
            if cached_node(target, host, env):
                return  # A concurrent caller published the same verified bundle.
            if host != "win32" or getattr(error, "winerror", None) not in (5, 32):
                raise
            if time.monotonic() >= deadline:
                raise NodeRuntimeError("NODE_RUNTIME_CACHE_PUBLISH_FAILED: Windows could not move the verified runtime into its cache; check file access/execution policy or retry with a writable MOBILE_APP_NODE_CACHE") from error
            if not reported:
                report("NODE_RUNTIME waiting for Windows to release setup files (up to 10 seconds)")
                reported = True
            time.sleep(0.2)


def cleanup_staging(staging):
    # Park only this caller's archive, never an extracted or executable runtime.
    for archive in staging.glob("node-v*.*"):
        if archive.is_file() and archive.name.endswith((".zip", ".tar.gz")):
            try:
                partials = staging.parent / ".downloads"
                partials.mkdir(exist_ok=True)
                archive.rename(partials / f"{uuid.uuid4().hex}-{archive.name}")
            except OSError:
                pass  # Cache persistence must not mask the original failure.
    shutil.rmtree(staging, ignore_errors=True)


@contextmanager
def runtime_staging(root, requested=None):
    staging = Path(requested) if requested else Path(tempfile.mkdtemp(prefix=".node-setup-", dir=root))
    if requested:
        staging.mkdir(mode=0o700)  # exclusive: never reuse someone else's directory
    try:
        yield staging
    finally:
        cleanup_staging(staging)


def bounded_node(env, install, host, machine, require_npm, deadline, report):
    """Bound *all* setup work, including probes, download, extraction and publish.

    Network read timeouts alone are not a total deadline. Run preparation in a
    disposable worker so a stalled read or extractor cannot consume fallback time.
    The worker publishes only a fully validated runtime via the existing rename.
    """
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise TimeoutError('Node preparation budget exhausted; use native fallback')
    staging = cache_root(env, host) / ('.node-setup-' + uuid.uuid4().hex)
    options = dict(install=install, host=host, machine=machine,
                   require_npm=require_npm, _staging=str(staging))
    command = [sys.executable, str(Path(__file__).resolve()), '--resolve-runtime', json.dumps(options)]
    try:
        result = subprocess.run(command, env=env, capture_output=True, text=True,
                                encoding='utf-8', errors='replace', timeout=remaining)
        if result.stderr.strip():
            report(result.stderr.strip())
        if time.monotonic() >= deadline:
            raise TimeoutError('Node preparation budget exhausted; use native fallback')
        if result.returncode:
            raise NodeRuntimeError(result.stderr.strip() or 'Node preparation failed')
        return json.loads(result.stdout)['node']
    except subprocess.TimeoutExpired as error:
        raise TimeoutError('Node preparation budget exhausted; use native fallback') from error
    finally:
        # Also covers a worker killed before its context manager could clean up.
        # This unique staging path is never the published runtime cache.
        cleanup_staging(staging)


def ensure_node(*, env=None, install=True, host=None, machine=None, report=None, require_npm=False,
                deadline=None, _staging=None):
    env = dict(os.environ if env is None else env)
    host = host or sys.platform
    report = report or (lambda message: print(message, file=sys.stderr, flush=True))
    if deadline is not None:
        return bounded_node(env, install, host, machine, require_npm, deadline, report)
    found = existing_node(env, host, require_npm)
    if found:
        return str(found)
    host, arch = host_target(host, machine)
    extension, checksum = ARCHIVES[host, arch]
    system = "win" if host == "win32" else host
    bundle = f"node-v{VERSION}-{system}-{arch}"
    root = cache_root(env, host)
    target = root / bundle
    found = cached_node(target, host, env)
    if found:
        if not require_npm or npm_ready(found, env):
            return str(found)
        # Preserve a usable Node-only cache and any running consumers. Prepare a
        # complete bundle alongside it rather than replacing that installation.
        target = root / (bundle + "-toolchain")
        found = cached_node(target, host, env)
        if found and npm_ready(found, env):
            return str(found)
    if not install:
        raise NodeRuntimeError("NODE_RUNTIME_SETUP_REQUIRED: required Node/npm tools missing; the entry point will automatically prepare the pinned portable runtime")
    if target.exists():
        raise NodeRuntimeError(f"NODE_RUNTIME_CACHE_INVALID: cached runtime failed validation at {target}; set MOBILE_APP_NODE to a valid Node 20+ or choose a fresh MOBILE_APP_NODE_CACHE")
    root.mkdir(parents=True, exist_ok=True)
    # Each caller owns a unique staging directory. An interrupted download never
    # becomes an installed runtime; concurrent callers cannot overwrite it.
    with runtime_staging(root, _staging) as staging:
        archive = staging / f"{bundle}.{extension}"
        for partial in (root / ".downloads").glob(f"*-{archive.name}"):
            try:
                partial.rename(archive)  # Atomically claim; concurrent callers cannot share it.
                break
            except FileNotFoundError:
                continue
        download(f"https://nodejs.org/dist/v{VERSION}/{archive.name}", archive, checksum, report)
        try:
            extract_archive(archive, staging, bundle)
        except (tarfile.TarError, zipfile.BadZipFile, EOFError, ValueError, RuntimeError) as error:
            raise NodeRuntimeError(f"NODE_RUNTIME_ARCHIVE_INVALID: {error}") from error
        archive.unlink()
        prepared = staging / bundle
        binary = prepared / ("node.exe" if host == "win32" else "bin/node")
        if node_version(binary, env) != VERSION:
            raise NodeRuntimeError("NODE_RUNTIME_EXECUTION_FAILED: downloaded Node cannot run on this host; check OS/app execution policy")
        if require_npm and not npm_ready(binary, env):
            raise NodeRuntimeError("NODE_RUNTIME_TOOLCHAIN_INCOMPLETE: downloaded runtime lacks working npm/npx")
        (prepared / ".runtime.json").write_text(json.dumps({"version": VERSION,
            "archive_sha256": checksum, "binary_sha256": digest(binary)}), encoding="utf-8")
        publish_runtime(prepared, target, host, env, report)
        found = cached_node(target, host, env)
        if not found or (require_npm and not npm_ready(found, env)):
            raise NodeRuntimeError("NODE_RUNTIME_CACHE_INVALID: installed runtime failed validation")
    report(f"NODE_RUNTIME ready: Node {VERSION} cached for later previews")
    return str(found)


def node_environment(node, env=None):
    child = dict(os.environ if env is None else env)
    child["MOBILE_APP_NODE"] = str(node)
    child["MOBILE_APP_PYTHON"] = str(Path(sys.executable).absolute())
    child["PATH"] = str(Path(node).parent) + os.pathsep + child.get("PATH", "")
    return child


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--resolve-runtime', help=argparse.SUPPRESS)
    parser.add_argument("--with-npm", action="store_true", help="Require the selected Node installation to include working npm/npx")
    parser.add_argument("--check", action="store_true", help="Read-only dependency check; never install")
    parser.add_argument("--run", nargs=argparse.REMAINDER, help="Prepare Node, then run a script with its arguments")
    args = parser.parse_args()
    if args.run is not None and (args.check or not args.run):
        parser.error("--run requires a script and cannot accompany --check")
    try:
        if args.resolve_runtime is not None:
            print(json.dumps({'node': ensure_node(**json.loads(args.resolve_runtime))}))
            return 0
        node = ensure_node(install=not args.check, require_npm=args.with_npm)
        if args.run is not None:
            return subprocess.call([node, *args.run], env=node_environment(node))
        print(json.dumps({"node": node, "version": node_version(node, os.environ)}))
        return 0
    except (OSError, ValueError, tarfile.TarError, zipfile.BadZipFile) as error:
        print(str(error), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
