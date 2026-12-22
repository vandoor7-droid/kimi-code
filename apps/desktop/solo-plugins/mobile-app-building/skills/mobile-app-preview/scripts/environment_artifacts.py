"""Read bounded archive metadata to identify mobile project deliveries; never extract or execute."""
import json
import posixpath
import zipfile
from pathlib import Path, PurePosixPath

MAX_ENTRIES = 20000
MAX_CONFIG_BYTES = 256 * 1024


def safe_name(name):
    name = name.replace('\\', '/')
    if name.startswith('/') or '..' in name.split('/') or ':' in name:
        raise ValueError('unsafe archive path')
    return str(PurePosixPath(name))


def archive_kind(path, platform):
    if platform not in ('android', 'wechat') or Path(path).suffix.lower() != '.zip':
        return None
    try:
        with zipfile.ZipFile(path) as archive:
            entries = archive.infolist()
            if len(entries) > MAX_ENTRIES:
                return None
            files = {}
            for entry in entries:
                if entry.is_dir():
                    continue
                name = safe_name(entry.filename)
                if name in files or (entry.external_attr >> 16) & 0o170000 == 0o120000:
                    return None
                files[name] = entry

            def config(name):
                entry = files.get(name)
                if entry is None or entry.file_size > MAX_CONFIG_BYTES:
                    raise ValueError('missing or oversized configuration')
                value = json.loads(archive.read(entry).decode('utf-8-sig'))
                if not isinstance(value, dict):
                    raise ValueError('configuration must be an object')
                return value

            if platform == 'android':
                roots = [posixpath.dirname(n) for n in files if PurePosixPath(n).name in ('settings.gradle', 'settings.gradle.kts')]
                if len(roots) != 1:
                    return None
                prefix = roots[0] + '/' if roots[0] else ''
                for name in files:
                    if not name.startswith(prefix) or not name.endswith('/src/main/AndroidManifest.xml'):
                        continue
                    module = name[:-len('/src/main/AndroidManifest.xml')]
                    if (module + '/build.gradle' in files or module + '/build.gradle.kts' in files) and any(
                        n.startswith(module + '/src/') and n.endswith(('.kt', '.java')) for n in files
                    ):
                        return 'android-source'
                return None

            projects = [n for n in files if PurePosixPath(n).name == 'project.config.json']
            if len(projects) != 1:
                return None
            project = config(projects[0])
            if project.get('compileType', 'miniprogram') != 'miniprogram':
                return None
            source = project.get('miniprogramRoot', '')
            if not isinstance(source, str):
                return None
            source = safe_name(source)
            base = posixpath.normpath(posixpath.join(posixpath.dirname(projects[0]), source))
            prefix = base + '/' if base != '.' else ''
            app = config(prefix + 'app.json')
            pages = list(app.get('pages') or [])
            for sub in app.get('subpackages', app.get('subPackages', [])):
                pages.extend(posixpath.join(sub['root'], p) for p in sub.get('pages', []))
            if not pages or any(not isinstance(page, str) for page in pages):
                return None
            for page in pages:
                page = prefix + safe_name(page)
                if page + '.wxml' not in files or not any(page + ext in files for ext in ('.js', '.ts', '.jsx', '.tsx')):
                    return None
            return 'wechat-compiled' if '__compileDebugInfo__' in project else 'wechat-source'
    except (OSError, ValueError, TypeError, KeyError, AttributeError, RuntimeError, NotImplementedError, zipfile.BadZipFile):
        return None


def classify_artifacts(platform, artifacts):
    return {path: kind for path in artifacts if (kind := archive_kind(path, platform))}
