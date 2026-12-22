"""Export a verified simulator .app without changing the installed/running app."""
import os
from pathlib import Path
import stat
import tempfile
import zipfile

from inspect_app import inspect_app


def export_simulator_app(app, output_dir):
    root = Path(app['app']).resolve()
    output = Path(output_dir).expanduser().resolve()
    if output.is_relative_to(root):
        raise ValueError('Export directory must be outside the .app bundle')
    output.mkdir(parents=True, exist_ok=True)
    # A unique delivery directory preserves older cards even after another build.
    delivery = Path(tempfile.mkdtemp(prefix='simulator-', dir=output))
    archive = delivery / (root.stem + '-ios-simulator.zip')
    try:
        with zipfile.ZipFile(archive, 'x', compression=zipfile.ZIP_DEFLATED,
                             strict_timestamps=False) as target:
            for path in sorted(root.rglob('*')):
                name = str(Path(root.name) / path.relative_to(root))
                if path.is_symlink():
                    link = os.readlink(path)
                    if Path(link).is_absolute() or not path.resolve().is_relative_to(root):
                        raise ValueError('App contains a symlink outside its bundle')
                    entry = zipfile.ZipInfo(name)
                    entry.create_system = 3
                    entry.external_attr = (stat.S_IFLNK | 0o777) << 16
                    target.writestr(entry, link)
                elif path.is_dir() or path.is_file():
                    target.write(path, name)
                else:
                    raise ValueError('App contains an unsupported file type')
        # Reject a build that changed while we were exporting it.
        if inspect_app(root)['payload_sha256'] != app['payload_sha256']:
            raise ValueError('App changed during export; retry after the build finishes')
        return str(archive)
    except BaseException:
        archive.unlink(missing_ok=True)
        delivery.rmdir()
        raise
