#!/usr/bin/env python3
"""pwa-icons.py - zero-dependency PWA placeholder icons (192/512 PNG, solid bg + circular glyph).

Usage: python3 pwa-icons.py <pwa-dir> [--bg '#3F6AF5'] [--fg '#FFFFFF'] [--force]
Output: <pwa-dir>/icons/icon-192.png, icon-512.png, plus a manifest icons field snippet.
Placeholder icons only guarantee "packable and installable"; replace them with real
designs for production delivery.
"""
import argparse
import os
import struct
import sys
import zlib


def hex_rgb(s):
    s = s.lstrip("#")
    if len(s) != 6:
        raise ValueError("color must be #RRGGBB: %r" % s)
    return tuple(int(s[i:i + 2], 16) for i in (0, 2, 4))


def write_png(path, size, bg, fg):
    rows = []
    cx = cy = (size - 1) / 2.0
    r_outer = size * 0.34
    r_inner = size * 0.22
    raw = bytearray()
    for y in range(size):
        raw.append(0)  # filter type 0
        for x in range(size):
            d = ((x - cx) ** 2 + (y - cy) ** 2) ** 0.5
            if d <= r_inner:
                px = bg
            elif d <= r_outer:
                px = fg
            else:
                px = bg
            raw.extend(px)
        rows.append(raw)
    def chunk(tag, data):
        c = struct.pack(">I", len(data)) + tag + data
        return c + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
    ihdr = struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)  # 8-bit RGB
    png = (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr)
           + chunk(b"IDAT", zlib.compress(bytes(raw), 9)) + chunk(b"IEND", b""))
    with open(path, "wb") as fh:
        fh.write(png)


def main():
    ap = argparse.ArgumentParser(description="generate PWA placeholder icons (192/512 PNG)")
    ap.add_argument("pwa_dir", help="PWA root directory (icons are written under its icons/)")
    ap.add_argument("--bg", default="#3F6AF5", help="background color #RRGGBB (default #3F6AF5)")
    ap.add_argument("--fg", default="#FFFFFF", help="glyph color #RRGGBB (default #FFFFFF)")
    ap.add_argument("--force", action="store_true", help="replace existing placeholder icons")
    args = ap.parse_args()

    bg, fg = hex_rgb(args.bg), hex_rgb(args.fg)
    out_dir = os.path.join(args.pwa_dir, "icons")
    os.makedirs(out_dir, exist_ok=True)
    targets = [os.path.join(out_dir, "icon-%d.png" % size) for size in (192, 512)]
    if any(os.path.islink(path) for path in targets):
        ap.error("refusing to write through a linked icon path")
    existing = [path for path in targets if os.path.lexists(path)]
    if existing and not args.force:
        ap.error("refusing to replace existing icons: %s (use --force only when intended)" % ", ".join(existing))
    for size in (192, 512):
        path = os.path.join(out_dir, "icon-%d.png" % size)
        write_png(path, size, bg, fg)
        print("WROTE %s (%dx%d)" % (path, size, size))
    print()
    print("the icons field of manifest.json should include:")
    print('''  "icons": [
    { "src": "/icons/icon-192.png", "sizes": "192x192", "type": "image/png" },
    { "src": "/icons/icon-512.png", "sizes": "512x512", "type": "image/png" }
  ]''')
    return 0


if __name__ == "__main__":
    sys.exit(main())
