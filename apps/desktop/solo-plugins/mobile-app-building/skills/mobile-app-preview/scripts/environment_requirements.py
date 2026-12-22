"""Project toolchain requirements; no host package selection or network access."""

import re
import os
import xml.etree.ElementTree as ET
import plistlib
from dataclasses import dataclass
from pathlib import Path

try:
    import tomllib as toml
except ImportError:
    try:
        import tomli as toml
    except ImportError:
        toml = None


@dataclass(frozen=True)
class JdkRequirement:
    minimum: int
    maximum: int
    recommended: int
    source: str

    def accepts(self, major):
        return self.minimum <= major <= self.maximum


# Runtime support, not Java compilation toolchain support. Verified 2026-10-30:
# https://docs.gradle.org/current/userguide/compatibility.html#java_runtime
GRADLE_JAVA_RUNTIME = (
    (17, (7, 3)), (18, (7, 5)), (19, (7, 6)), (20, (8, 3)),
    (21, (8, 5)), (22, (8, 8)), (23, (8, 10)), (24, (8, 14)),
    (25, (9, 1)), (26, (9, 4)), (27, (9, 8)),
)
JDK_LTS = (17, 21, 25)


def jdk_requirement(project=None):
    pinned = None
    source = 'Project JDK constraint'
    maximum = None
    if project:
        project = Path(project)
        # Explicit runtime selections only. Java sourceCompatibility alone does
        # not determine the JDK that can run the project's Gradle wrapper.
        for name, pattern in (
            ('gradle/gradle-daemon-jvm.properties', r'(?m)^\s*toolchainVersion\s*[=:]\s*(\d+)\s*$'),
            ('.java-version', r'^\s*(\d+)(?:\.|\s|$)'),
        ):
            try:
                content = (project / name).read_text(encoding='utf-8')
            except (OSError, UnicodeError):
                continue
            match = re.search(pattern, content)
            if match:
                pinned = int(match.group(1))
                source = name
                break
            if content.strip() and (name == '.java-version' or 'toolchainVersion' in content):
                raise ValueError('Cannot resolve the project JDK version in ' + name)
        wrapper = project / 'gradle/wrapper/gradle-wrapper.properties'
        try:
            properties = wrapper.read_text(encoding='utf-8')
        except FileNotFoundError:
            properties = None
        if properties is not None:
            match = re.search(
                r'(?m)^\s*distributionUrl\s*[=:]\s*\S*/gradle-(\d+\.\d+(?:\.\d+)?)-(?:bin|all)\.zip\s*$',
                properties,
            )
            if not match:
                raise ValueError('Cannot determine Gradle runtime compatibility from the project wrapper')
            version = tuple(int(part) for part in match.group(1).split('.'))[:2]
            if not (7, 3) <= version <= (9, 8):
                raise ValueError('Gradle ' + match.group(1) + ' is outside the verified Android JDK compatibility table')
            maximum = max(major for major, since in GRADLE_JAVA_RUNTIME if version >= since)
            source = 'Gradle ' + match.group(1) + (' / ' + source if pinned else '')
    if pinned is not None:
        if pinned < 17 or pinned > (maximum if maximum is not None else 27):
            raise ValueError(f'Project JDK {pinned} conflicts with the verified runtime requirements ({source}); resolve project configuration before installing')
        return JdkRequirement(pinned, pinned, pinned, source)
    # No project constraint means no installation recommendation yet.
    if maximum is None:
        return None
    recommended = max(major for major in JDK_LTS if major <= maximum)
    return JdkRequirement(17, maximum, recommended, source)


def recommended_jdk_major(project=None):
    """Recommended download major; readiness must use jdk_requirement.accepts."""
    requirement = jdk_requirement(project)
    return requirement.recommended if requirement else None



def android_project_files(project):
    if not project:
        return []
    files = []
    visited = 0
    for directory, children, names in os.walk(project):
        children[:] = [name for name in children if not name.startswith('.') and name not in {'build', 'node_modules', 'sdk'}]
        visited += 1
        if visited > 2048 or len(files) > 256:
            raise ValueError('Project has too many Gradle paths to inspect safely')
        files.extend(Path(directory) / name for name in names if name in {'build.gradle', 'build.gradle.kts'})
    return sorted(files)


def _read_gradle_file(path):
    if path.stat().st_size > 2 * 1024 * 1024:
        raise ValueError('Gradle configuration is too large to inspect safely')
    return path.read_text(encoding='utf-8')


def _gradle_text(content):
    # Preserve offsets/newlines; comments and quoted examples must not become declarations.
    tokens = re.compile(r'''"""[\s\S]*?"""|\x27\x27\x27[\s\S]*?\x27\x27\x27|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|/\*[\s\S]*?\*/|//[^\n]*''')
    blank = lambda value: re.sub(r'[^\n]', ' ', value)
    text = tokens.sub(lambda m: blank(m[0]) if m[0].startswith('/') else m[0], content)
    code = tokens.sub(lambda m: blank(m[0]), text)
    return text, code


def _android_catalog(project, enabled):
    if not enabled:
        return {}, {}
    try:
        content = _read_gradle_file(project / 'gradle/libs.versions.toml')
    except FileNotFoundError:
        return {}, {}
    if toml is None:
        # Keep the old scalar-catalog support on older standalone Python hosts.
        # Work's managed Python supplies tomllib; never install a parser during a check.
        sections = re.findall(r'(?ms)^\[versions\]\s*\n(.*?)(?=^\[|\Z)', content)
        entries = re.findall(r'''(?m)^\s*([\w-]+)\s*=\s*["']([\d.]+)["']\s*(?:#.*)?$''', sections[0]) if len(sections) == 1 else []
        versions = dict(entries) if len(dict(entries)) == len(entries) else {}
        return _catalog_accessors(versions), {}
    try:
        data = toml.loads(content)
    except ValueError:
        return {}, {}
    return _catalog_accessors(data.get('versions', {})), _catalog_accessors(data.get('plugins', {}))


def _catalog_accessors(entries):
    result = {}
    if isinstance(entries, dict):
        for name, value in entries.items():
            accessor = re.sub(r'[-_]', '.', name)
            result[accessor] = value if accessor not in result else None
    return result


def _numeric_version(value):
    return value if isinstance(value, str) and re.fullmatch(r'\d+(?:\.\d+)*', value) else None


def _static_gradle_value(expression, text, code, versions, offset):
    expression = expression.strip()
    literal = re.fullmatch(r'''(?:([0-9.]+)|"([0-9.]+)"|'([0-9.]+)')''', expression)
    if literal:
        return _numeric_version(next(v for v in literal.groups() if v is not None))
    catalog = re.fullmatch(r'libs\.versions\.([\w.]+)\.get\(\)(?:\.to(?:Int|Integer)\(\))?', expression)
    if catalog:
        return _numeric_version(versions.get(catalog[1]))
    if not re.fullmatch(r'[A-Za-z_]\w*', expression):
        return None
    # Only a top-level integer val/def used once as the setting value. Other uses
    # (reassignment, shadowing, interpolation or computation) remain unresolved.
    name = re.escape(expression)
    if len(re.findall(r'\b' + name + r'\b', text)) != 2:
        return None
    constant = re.search(r'(?m)^[ \t]*(?:val|def)[ \t]+' + name + r'[ \t]*(?::[ \t]*Int)?[ \t]*=[ \t]*(\d+)[ \t]*;?[ \t]*(?=\n|$)', code)
    if constant and constant.start() < offset:
        prefix = code[:constant.start()]
        if prefix.count('{') == prefix.count('}'):
            return constant[1]
    return None


def _gradle_setting_values(text, code, names, versions):
    values = []
    for match in re.finditer(r'\b(?:' + names + r')\b[ \t]*(=|\()?[ \t]*([^\n;}]*)(?=[\n;}]|$)', text):
        if not code[match.start():match.start() + 1].strip():
            continue
        if re.search(r'\b(?:val|var|def)\s*$', code[:match.start()]):
            continue
        expression = match[2].strip()
        if match[1] == '(':
            expression = expression[:-1] if expression.endswith(')') else ''
        values.append(_static_gradle_value(expression, text, code, versions, match.start()))
    return values


def _agp_versions(text, code, versions, plugins):
    found = []
    for match in re.finditer(r'''\bid\s*(?:\(\s*)?["']com\.android\.(?:application|library)["']\s*\)?\s+version\s+([^\n;}]+)''', text):
        if code[match.start():match.start() + 1].strip():
            expression = re.sub(r'\s+apply\s+(?:false|true)\s*$', '', match[1])
            found.append(_static_gradle_value(expression, text, code, versions, match.start()))
    for match in re.finditer(r'\balias\s*\(\s*libs\.plugins\.([\w.]+)\s*\)', code):
        entry = plugins.get(match[1])
        if isinstance(entry, str):
            plugin_id, _, value = entry.partition(':')
        elif isinstance(entry, dict):
            plugin_id, value = entry.get('id'), entry.get('version')
        else:
            found.append(None)
            continue
        if plugin_id in ('com.android.application', 'com.android.library'):
            if isinstance(value, dict):
                value = versions.get(re.sub(r'[-_]', '.', str(value['ref']))) if set(value) == {'ref'} else None
            found.append(_numeric_version(value))
    return found


def android_requirements(project):
    project = Path(project)
    catalog_enabled = True
    for path in project.glob('settings.gradle*'):
        _, code = _gradle_text(_read_gradle_file(path))
        if 'projectDir' in code:
            return None, None
        if re.search(r'\b(?:versionCatalogs|defaultLibrariesExtensionName)\b', code):
            catalog_enabled = False  # Custom catalog wiring must not be mistaken for default libs.
    versions, plugins = _android_catalog(project, catalog_enabled)
    sdk_values, build_values, agp_versions = [], [], []
    for path in android_project_files(project):
        text, code = _gradle_text(_read_gradle_file(path))
        sdk_values.extend(_gradle_setting_values(text, code, 'compileSdk|compileSdkVersion', versions))
        build_values.extend(_gradle_setting_values(text, code, 'buildToolsVersion', versions))
        agp_versions.extend(_agp_versions(text, code, versions, plugins))
    sdk = sdk_values[0] if sdk_values and len(set(sdk_values)) == 1 else None
    if sdk is not None and not sdk.isdigit():
        sdk = None
    build = build_values[0] if build_values and len(set(build_values)) == 1 else None
    # Only the already-verified AGP default; conflicting/unknown plugin versions cannot supply it.
    if not build_values and agp_versions and len(set(agp_versions)) == 1:
        if agp_versions[0] and re.fullmatch(r'8\.9\.\d+', agp_versions[0]):
            build = '35.0.0'
    return sdk, build


def ios_runtime_requirement(developer_dir, project):
    value = {"type": "ios-runtime"}
    # Project constraints must survive unavailable SDK download metadata.
    root = Path(project or '.')
    if root.suffix == '.xcworkspace':
        workspace = root / 'contents.xcworkspacedata'
        if workspace.stat().st_size > 2 * 1024 * 1024:
            raise ValueError('Workspace is too large to inspect safely')
        try:
            document = ET.fromstring(workspace.read_text(encoding='utf-8'))
        except ET.ParseError as error:
            raise ValueError('Cannot read workspace project references') from error
        if document.findall('.//Group'):
            raise ValueError('Resolve grouped workspace deployment targets from Xcode build settings')
        locations = [entry.get('location', '') for entry in document.findall('.//FileRef')]
        if not locations or any(not name.startswith('group:') or not name.endswith('.xcodeproj') for name in locations):
            raise ValueError('Cannot resolve workspace project deployment targets')
        projects = [root.parent / name.removeprefix('group:') / 'project.pbxproj' for name in locations]
    else:
        projects = [root / 'project.pbxproj'] if root.suffix == '.xcodeproj' else list(root.glob('*.xcodeproj/project.pbxproj'))
    targets = []
    for path in projects:
        if path.stat().st_size > 2 * 1024 * 1024:
            raise ValueError('Project settings are too large to inspect safely')
        content = path.read_text(encoding='utf-8')
        declarations = re.findall(r'IPHONEOS_DEPLOYMENT_TARGET\s*=\s*([^;]+);', content)
        if not declarations:
            raise ValueError('Project deployment target is unresolved (possibly xcconfig); inspect Xcode build settings before installing')
        for declaration in declarations:
            target = declaration.strip().strip('"')
            if not re.fullmatch(r'\d+(?:\.\d+){0,3}', target):
                raise ValueError('Cannot resolve project iOS deployment target; inspect build settings before installing')
            targets.append(target)
    if targets:
        value['deploymentTarget'] = max(targets, key=version_tuple)
    if developer_dir:
        try:
            sdk = Path(developer_dir) / 'Platforms/iPhoneSimulator.platform/Developer/SDKs/iPhoneSimulator.sdk'
            system = plistlib.loads((sdk / 'System/Library/CoreServices/SystemVersion.plist').read_bytes())
            value.update(sdkVersion=system['ProductVersion'], sdkBuild=system['ProductBuildVersion'])
        except (OSError, ValueError, KeyError, TypeError, plistlib.InvalidFileException):
            pass
    return value


def version_tuple(value):
    parts = tuple(map(int, value.split('.')))
    return parts + (0,) * (4 - len(parts))
