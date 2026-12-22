#!/usr/bin/env python3
"""Read .app metadata; does not certify code signature or installability."""
import argparse
import hashlib
import json
import plistlib
import struct
from pathlib import Path


def macho_platforms(data):
    """Read LC_BUILD_VERSION from all thin/fat Mach-O slices without executing them."""
    magic = data[:4]
    if magic in (b'\xca\xfe\xba\xbe', b'\xca\xfe\xba\xbf', b'\xbe\xba\xfe\xca', b'\xbf\xba\xfe\xca'):
        endian = '>' if magic[0] == 0xca else '<'
        wide = magic in (b'\xca\xfe\xba\xbf', b'\xbf\xba\xfe\xca')
        count = struct.unpack_from(endian + 'I', data, 4)[0]
        if not 1 <= count <= 16:
            raise ValueError('Invalid Mach-O slice count')
        result = set()
        for index in range(count):
            offset, size = struct.unpack_from(endian + ('QQ' if wide else 'II'), data, 8 + index * (32 if wide else 20) + 8)
            if size < 28 or offset + size > len(data):
                raise ValueError('Invalid Mach-O slice bounds')
            result.update(macho_platforms(data[offset:offset + size]))
        return result
    formats = {b'\xcf\xfa\xed\xfe': ('<', 32), b'\xce\xfa\xed\xfe': ('<', 28),
               b'\xfe\xed\xfa\xcf': ('>', 32), b'\xfe\xed\xfa\xce': ('>', 28)}
    if magic not in formats:
        raise ValueError('Executable is not a Mach-O binary')
    endian, cursor = formats[magic]
    count, command_bytes = struct.unpack_from(endian + 'II', data, 16)
    end = cursor + command_bytes
    if end > len(data) or count > 65536:
        raise ValueError('Invalid Mach-O load commands')
    result = set()
    for _ in range(count):
        cmd, size = struct.unpack_from(endian + 'II', data, cursor)
        if size < 8 or cursor + size > end:
            raise ValueError('Invalid Mach-O command length')
        if cmd == 0x32 and size >= 24:
            result.add(struct.unpack_from(endian + 'I', data, cursor + 8)[0])
        cursor += size
    return result


def payload_fingerprint(app):
    """SHA-256 over every regular file in the .app (sorted relative path + bytes).

    Debug builds put the implementation in *.debug.dylib next to a stub launcher —
    hashing only the main executable misses implementation and resource changes."""
    digest = hashlib.sha256()
    for item in sorted(app.rglob('*')):
        if item.is_file() and not item.is_symlink():
            digest.update(item.relative_to(app).as_posix().encode())
            digest.update(b'\x00')
            digest.update(item.read_bytes())
            digest.update(b'\x00')
    return digest.hexdigest()


def inspect_app(path):
    app = Path(path).expanduser().resolve(strict=True)
    if not app.is_dir() or app.suffix != '.app':
        raise ValueError('Expected an existing .app directory')
    plist = app / 'Info.plist'
    if not plist.exists():
        plist = app / 'Contents' / 'Info.plist'
    with plist.open('rb') as f:
        info = plistlib.load(f)
    signals = set(info.get('CFBundleSupportedPlatforms', []))
    if info.get('DTPlatformName'):
        signals.add(info['DTPlatformName'])
    mapping = {'iPhoneSimulator': 'ios-simulator', 'iphonesimulator': 'ios-simulator',
               'iPhoneOS': 'ios-device', 'iphoneos': 'ios-device',
               'MacOSX': 'macos', 'macosx': 'macos'}
    kinds = {mapping[s] for s in signals if s in mapping}
    if len(kinds) > 1:
        raise ValueError('Contradictory platform metadata: ' + repr(sorted(signals)))
    kind = next(iter(kinds), 'unknown')
    bid = info.get('CFBundleIdentifier')
    executable = info.get('CFBundleExecutable')
    if not isinstance(bid, str) or not bid or '$(' in bid:
        raise ValueError('Missing or unresolved CFBundleIdentifier')
    if not isinstance(executable, str) or not executable or Path(executable).name != executable:
        raise ValueError('Invalid CFBundleExecutable')
    executable_path = (app / 'Contents' / 'MacOS' / executable
                       if plist.parent.name == 'Contents' else app / executable)
    if not executable_path.is_file() or not executable_path.resolve().is_relative_to(app):
        raise ValueError('Executable missing or outside app: ' + str(executable_path))
    executable_bytes = executable_path.read_bytes()
    platforms = macho_platforms(executable_bytes)
    binary_kinds = { {1: 'macos', 2: 'ios-device', 7: 'ios-simulator'}.get(v, 'unsupported') for v in platforms }
    if binary_kinds and (len(binary_kinds) != 1 or kind not in ('unknown', *binary_kinds)):
        raise ValueError('Mach-O platform disagrees with Info.plist: ' + str(sorted(platforms)))
    if kind == 'unknown' and len(binary_kinds) == 1:
        kind = next(iter(binary_kinds))
    if kind == 'unsupported':
        raise ValueError('This helper supports iOS device, simulator and macOS app platforms')
    opening = {
        'ios-simulator': 'Install and launch with Xcode Simulator/simctl; cannot double-click as a Mac app or install on iPhone.',
        'ios-device': 'Requires compatible device and valid signing/provisioning; metadata alone does not prove installability.',
        'macos': 'Open as a macOS application, subject to OS compatibility and signing checks.',
        'unknown': 'Platform unresolved; inspect Mach-O build platform before choosing a launch method.'
    }
    return {'app': str(app), 'artifact_kind': kind, 'platform_evidence': sorted(signals),
            'bundle_id': bid, 'product_version': info.get('CFBundleShortVersionString'),
            'build_number': info.get('CFBundleVersion'), 'executable': str(executable_path),
            'minimum_os': info.get('MinimumOSVersion', info.get('LSMinimumSystemVersion')),
            'opening': opening[kind], 'signature_verified': False,
            'classification_basis': 'Info.plist and Mach-O LC_BUILD_VERSION',
            'macho_platforms': sorted(platforms), 'binary_platform_verified': bool(binary_kinds),
            'executable_sha256': hashlib.sha256(executable_bytes).hexdigest(),
            'payload_sha256': payload_fingerprint(app)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('app')
    args = parser.parse_args()
    try:
        print(json.dumps(inspect_app(args.app), ensure_ascii=False, indent=2))
    except (OSError, ValueError, struct.error, plistlib.InvalidFileException) as e:
        parser.exit(1, str(e) + '\n')


if __name__ == '__main__':
    main()
