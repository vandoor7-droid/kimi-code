#!/usr/bin/env bash
# Preserve existing DAL statements and add this package's signing fingerprint.
set -eu
python3 - "${1:?usage: make-assetlinks.sh <twa-dir> <pwa-dir>}" "${2:?usage: make-assetlinks.sh <twa-dir> <pwa-dir>}" <<'PYTHON'
import json, os, pathlib, re, shutil, subprocess, sys, tempfile
root, pwa = map(pathlib.Path, sys.argv[1:])
password = os.environ.get('KEYSTORE_PASS', '')
if not password:
    sys.exit('ERROR: KEYSTORE_PASS must be set explicitly')
manifest = json.loads((root / 'twa-manifest.json').read_text())
key = pathlib.Path(manifest['signingKey']['path'])
if not key.is_absolute():
    key = root / key
if not key.is_file():
    sys.exit('ERROR: keystore does not exist')
candidates = []
if os.environ.get('JAVA_HOME'):
    candidates.append(pathlib.Path(os.environ['JAVA_HOME']) / 'bin/keytool')
config = pathlib.Path.home() / '.bubblewrap/config.json'
if config.is_file() and not any(os.access(c, os.X_OK) for c in candidates):
    jdk = json.loads(config.read_text()).get('jdkPath')
    if jdk:
        candidates += [pathlib.Path(jdk) / 'Contents/Home/bin/keytool', pathlib.Path(jdk) / 'bin/keytool']
if shutil.which('keytool'):
    candidates.append(pathlib.Path(shutil.which('keytool')))
keytool = next((str(c) for c in candidates if c.is_file() and os.access(c, os.X_OK)), None)
if not keytool:
    sys.exit('ERROR: keytool not found')
result = subprocess.run([keytool, '-J-Duser.language=en', '-list', '-v', '-keystore', str(key),
                         '-alias', manifest['signingKey']['alias'], '-storepass:env', 'KEYSTORE_PASS'],
                        capture_output=True, text=True)
match = re.search(r'SHA256:\s*((?:[0-9A-Fa-f]{2}:){31}[0-9A-Fa-f]{2})(?![0-9A-Fa-f:])', result.stdout)
if result.returncode or not match:
    sys.exit('ERROR: cannot read a valid SHA-256 fingerprint; check the keystore, alias, and password')
sha = match.group(1).upper()
out = pwa / '.well-known/assetlinks.json'
out.parent.mkdir(parents=True, exist_ok=True)
if out.is_symlink():
    sys.exit('ERROR: refusing to overwrite a symlinked assetlinks.json')
statements = json.loads(out.read_text()) if out.exists() else []
if not isinstance(statements, list) or any(not isinstance(s, dict) for s in statements):
    sys.exit('ERROR: existing assetlinks.json must be an array of statements; original file kept')
relation = 'delegate_permission/common.handle_all_urls'
for statement in statements:
    target = statement.get('target', {})
    if (relation in statement.get('relation', []) and target.get('namespace') == 'android_app'
            and target.get('package_name') == manifest['packageId']):
        fingerprints = target.setdefault('sha256_cert_fingerprints', [])
        if not isinstance(fingerprints, list):
            sys.exit('ERROR: existing fingerprints are not an array; original file kept')
        if sha not in fingerprints:
            fingerprints.append(sha)
        break
else:
    statements.append({'relation': [relation], 'target': {'namespace': 'android_app',
                       'package_name': manifest['packageId'], 'sha256_cert_fingerprints': [sha]}})
fd, tmp = tempfile.mkstemp(prefix='.assetlinks-', dir=out.parent)
try:
    with os.fdopen(fd, 'w') as stream:
        json.dump(statements, stream, ensure_ascii=False, indent=2)
        stream.write('\n')
    os.chmod(tmp, out.stat().st_mode & 0o777 if out.exists() else 0o644)
    os.replace(tmp, out)
finally:
    if os.path.exists(tmp):
        os.unlink(tmp)
print(f"WROTE {out}\npackage: {manifest['packageId']}\nsha256: {sha}")
print(f"verify HTTPS 200 and JSON content at: https://{manifest['host']}/.well-known/assetlinks.json")
PYTHON
