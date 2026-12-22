#!/usr/bin/env python3
"""Explicit optional workflows: local PWA scaffolding and simulator ZIP upload."""
import argparse
import hashlib
import html
import json
import os
import plistlib
import posixpath
import re
import shlex
import shutil
import stat
import struct
import subprocess
import tempfile
import zipfile
import zlib
from pathlib import Path, PurePosixPath


class OptionalError(Exception):
    def __init__(self, message, code=1):
        super().__init__(message)
        self.code = code


def validate_simulator_zip(path):
    """Inspect the archive in place; never extract user-controlled paths."""
    if not path.is_file() or path.suffix.lower() != '.zip':
        raise OptionalError('Only a .zip containing an iOS Simulator .app is accepted; IPA files and directories are not')
    try:
        with zipfile.ZipFile(path) as archive:
            members = archive.infolist()
            if not members:
                raise OptionalError('ZIP is empty')
            names, roots = set(), set()
            for item in members:
                name = item.filename
                parts = PurePosixPath(name).parts
                if (not parts or name.startswith('/') or '\\' in name or '\x00' in name
                        or '..' in parts or item.flag_bits & 1):
                    raise OptionalError('ZIP contains unsafe paths or encrypted entries')
                if name in names:
                    raise OptionalError('ZIP contains duplicate entries')
                names.add(name)
                roots.add(parts[0])
            if len(roots) != 1 or not next(iter(roots)).endswith('.app'):
                raise OptionalError('ZIP must contain exactly one root .app directory and no files outside it')
            app = next(iter(roots))
            for item in members:
                if stat.S_ISLNK(item.external_attr >> 16):
                    if item.file_size > 4096:
                        raise OptionalError('ZIP symlink target too long')
                    target = archive.read(item).decode('utf-8')
                    resolved = posixpath.normpath(posixpath.join(posixpath.dirname(item.filename), target))
                    if target.startswith('/') or '\\' in target or not resolved.startswith(app + '/'):
                        raise OptionalError('ZIP symlink points outside the .app')
            info_entry = archive.getinfo(app + '/Info.plist')
            if stat.S_ISLNK(info_entry.external_attr >> 16) or info_entry.file_size > 4 * 1024 * 1024:
                raise OptionalError('The root .app Info.plist must be a regular file of reasonable size')
            info = plistlib.loads(archive.read(info_entry))
            platforms = info.get('CFBundleSupportedPlatforms', [])
            platform = info.get('DTPlatformName', '')
            if (not isinstance(platforms, list) or any(p != 'iPhoneSimulator' for p in platforms)
                    or platform not in ('', 'iphonesimulator')
                    or not (platforms == ['iPhoneSimulator'] or platform == 'iphonesimulator')):
                raise OptionalError('Info.plist is not an iOS Simulator platform build; device builds are rejected')
            executable = info.get('CFBundleExecutable')
            if (not isinstance(executable, str) or not executable or executable in ('.', '..')
                    or '/' in executable or '\\' in executable):
                raise OptionalError('Info.plist CFBundleExecutable is invalid')
            binary = archive.getinfo(app + '/' + executable)
            if binary.is_dir() or not binary.file_size or stat.S_ISLNK(binary.external_attr >> 16):
                raise OptionalError('Simulator bundle lacks a regular, non-empty executable')
            bundle_id = info.get('CFBundleIdentifier')
            if not isinstance(bundle_id, str) or not bundle_id:
                raise OptionalError('Info.plist is missing a Bundle Identifier')
            return bundle_id
    except (zipfile.BadZipFile, KeyError, ValueError, TypeError, AttributeError, RuntimeError, UnicodeError) as error:
        raise OptionalError('Invalid ZIP or root .app/Info.plist; nothing was uploaded') from error


def api_token():
    token = os.environ.get('APPETIZE_API_TOKEN', '')
    if not token:
        config = Path(os.environ.get('XDG_CONFIG_HOME', str(Path.home() / '.config'))) / 'ios-app-building/appetize.env'
        if config.is_file():
            try:
                for line in config.read_text().splitlines():
                    fields = shlex.split(line, comments=True)
                    if fields and fields[0] == 'export':
                        fields = fields[1:]
                    if len(fields) == 1 and fields[0].startswith('APPETIZE_API_TOKEN='):
                        token = fields[0].partition('=')[2]
                        break
            except ValueError as error:
                raise OptionalError('Invalid API token config format; only simple assignments are accepted, shell is never executed', 2) from error
    if not token:
        raise OptionalError('Missing Appetize API token; an authorized account is required — set APPETIZE_API_TOKEN or a private config file', 2)
    if any(character in token for character in '\r\n\x00'):
        raise OptionalError('API token must not contain newlines or NUL characters', 2)
    return token


def upload(path, note):
    path = path.resolve()
    bundle_id = validate_simulator_zip(path)
    permission = os.environ.get('APPETIZE_RUN_PERMISSION', 'authenticated')
    if permission not in ('authenticated', 'public'):
        raise OptionalError('APPETIZE_RUN_PERMISSION accepts only authenticated or public')
    token = api_token()
    filename = str(path).replace('\\', '\\\\').replace('"', '\\"')
    print(f'Uploading simulator ZIP → Appetize (run={permission})', flush=True)
    with tempfile.TemporaryDirectory(prefix='ios-appetize-') as temporary:
        response = Path(temporary) / 'response.json'
        command = ['curl', '--disable', '--silent', '--output', str(response), '--write-out', '%{http_code}',
                   '--max-time', '300', '--request', 'POST', 'https://api.appetize.io/v1/apps',
                   '--header', '@-', '--form', f'file=@"{filename}"', '--form-string', 'platform=ios',
                   '--form-string', f'appPermissions.run={permission}']
        if note:
            command.extend(['--form-string', 'note=' + note])
        try:
            result = subprocess.run(command, input='X-API-KEY: ' + token + '\n',
                                    capture_output=True, text=True, timeout=310, check=False)
        except (OSError, subprocess.TimeoutExpired) as error:
            raise OptionalError('Appetize network request failed; diagnostics that may contain credentials were not printed', 3) from error
        if result.returncode:
            raise OptionalError('Appetize network request failed; the raw service response was not printed', 3)
        status = result.stdout.strip()
        if status == '401':
            raise OptionalError('Appetize credentials rejected (HTTP 401); check the authorized account/API token', 2)
        if status != '200':
            safe_status = status if re.fullmatch(r'[0-9]{3}', status) else 'unknown'
            raise OptionalError('Appetize upload failed, HTTP ' + safe_status + '; the raw service response was not printed', 3)
        try:
            body = json.loads(response.read_text())
            key = body.get('publicKey')
            if not isinstance(key, str) or not re.fullmatch(r'[A-Za-z0-9_-]+', key):
                raise ValueError()
        except (OSError, ValueError, AttributeError) as error:
            raise OptionalError('Appetize upload response lacks a valid publicKey; the raw service response was not printed', 3) from error
    print('UPLOAD_OK ' + json.dumps({'bundle_id': bundle_id, 'run_permission': permission,
                                    'runtime': 'unverified'}, ensure_ascii=False))
    print(f'APP_PAGE=https://appetize.io/app/{key}\nEMBED=https://appetize.io/embed/{key}')
    print('A successful upload does not mean the cloud run is verified; actually launch it and check the UI and interactions. Quotas follow the authorized account.')


def icon(path, size, color):
    background = tuple(int(color[index:index + 2], 16) for index in (1, 3, 5))
    center = (size - 1) / 2
    raw = bytearray()
    for y in range(size):
        raw.append(0)
        for x in range(size):
            distance = ((x - center) ** 2 + (y - center) ** 2) ** .5
            raw.extend((255, 255, 255) if size * .22 < distance <= size * .34 else background)

    def chunk(tag, data):
        return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data) & 0xFFFFFFFF)

    path.write_bytes(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 2, 0, 0, 0))
                     + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b''))


def new_pwa(directory, name, color):
    if not re.fullmatch(r'#[0-9A-Fa-f]{6}', color):
        raise OptionalError('Theme color must be #RRGGBB')
    if directory.is_symlink() or (directory.exists() and (not directory.is_dir() or any(directory.iterdir()))):
        raise OptionalError('Target directory must be empty; existing content or symlinks are never overwritten')
    directory.parent.mkdir(parents=True, exist_ok=True)
    escaped = html.escape(name, quote=True)
    page = f'''<!DOCTYPE html>
<html lang="en"><head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>{escaped}</title>
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="apple-mobile-web-app-title" content="{escaped}">
<meta name="theme-color" content="{color}">
<link rel="apple-touch-icon" href="./icons/apple-touch-icon.png">
<link rel="manifest" href="./manifest.json">
<style>
body {{ margin:0; font-family:-apple-system,sans-serif; background:{color}; color:#fff;
  display:flex; flex-direction:column; align-items:center; justify-content:center;
  min-height:100vh; padding:env(safe-area-inset-top) env(safe-area-inset-right)
  env(safe-area-inset-bottom) env(safe-area-inset-left); }}
button {{ font-size:1.1rem; padding:.7em 1.6em; border:0; border-radius:12px; }}
</style></head><body>
<h1>{escaped}</h1><p>PWA · Safari Share → Add to Home Screen</p>
<button id="btn">Tapped 0 times</button>
<script>
let n = 0; const b = document.getElementById('btn');
b.onclick = () => b.textContent = 'Tapped ' + (++n) + ' times';
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js');
</script></body></html>
'''
    manifest = {'name': name, 'short_name': name, 'start_url': './', 'scope': './', 'display': 'standalone',
                'background_color': color, 'theme_color': color, 'icons': [
                    {'src': './icons/icon-192.png', 'sizes': '192x192', 'type': 'image/png'},
                    {'src': './icons/icon-512.png', 'sizes': '512x512', 'type': 'image/png'}]}
    version = hashlib.sha256(page.encode()).hexdigest()[:12]
    worker = '''// Update CACHE_VERSION when changing deployed shell assets.
const CACHE_VERSION = "VERSION";
const BASE = self.registration.scope;
const PREFIX = 'ios-pwa:' + BASE + ':';
const CACHE = PREFIX + CACHE_VERSION;
const SHELL = ['./', './index.html', './manifest.json', './icons/apple-touch-icon.png',
               './icons/icon-192.png', './icons/icon-512.png'].map(p => new URL(p, BASE).href);
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith(PREFIX) && k !== CACHE)
    .map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url), scope = new URL(BASE);
  if (e.request.method !== 'GET' || url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;
  e.respondWith(fetch(e.request).catch(() => caches.open(CACHE).then(async c => {
    const hit = await c.match(e.request, {ignoreSearch:true});
    if (hit) return hit;
    if (e.request.mode === 'navigate') return c.match(new URL('./index.html', BASE).href);
    throw new Error('Resource unavailable offline');
  })));
});
'''.replace('"VERSION"', json.dumps(version))
    staging = Path(tempfile.mkdtemp(prefix='.pwa-', dir=directory.parent))
    try:
        (staging / 'icons').mkdir()
        (staging / 'index.html').write_text(page)
        (staging / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n')
        (staging / 'sw.js').write_text(worker)
        for filename, size in [('apple-touch-icon.png', 180), ('icon-192.png', 192), ('icon-512.png', 512)]:
            icon(staging / 'icons' / filename, size, color)
        staging.chmod(0o755)
        staging.rename(directory)
    finally:
        if staging.exists():
            shutil.rmtree(staging)
    print('PWA_CREATED ' + str(directory.resolve()))
    print('Assets support subpath hosting; use a site directory URL ending in / or index.html. Production deployment requires HTTPS.')
    print('Safari Add to Home Screen, offline, and interaction behavior are not yet verified; generated files do not mean deployed.')


def main():
    parser = argparse.ArgumentParser()
    commands = parser.add_subparsers(dest='command', required=True)
    upload_parser = commands.add_parser('upload')
    upload_parser.add_argument('zip', type=Path)
    upload_parser.add_argument('note', nargs='?', default='')
    pwa_parser = commands.add_parser('new-pwa')
    pwa_parser.add_argument('directory', type=Path)
    pwa_parser.add_argument('name')
    pwa_parser.add_argument('color', nargs='?', default='#3F6AF5')
    args = parser.parse_args()
    try:
        if args.command == 'upload':
            upload(args.zip, args.note)
        else:
            new_pwa(args.directory, args.name, args.color)
    except OptionalError as error:
        parser.exit(error.code, 'ERROR: ' + str(error) + '\n')
    except OSError:
        parser.exit(1, 'ERROR: File access failed; check input paths and read/write permissions\n')


if __name__ == '__main__':
    main()
