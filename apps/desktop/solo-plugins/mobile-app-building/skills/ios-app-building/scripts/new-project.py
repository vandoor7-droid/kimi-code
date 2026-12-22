#!/usr/bin/env python3
"""Create a minimal native SwiftUI project in a new or empty directory.

The checked-in Xcode project template avoids hand-writing project.pbxproj on
every task. This command never modifies an existing non-empty project.
"""

import argparse
import os
import re
import shutil
import tempfile
from pathlib import Path


NAME = re.compile(r"[A-Z][A-Za-z0-9_]*\Z")
BUNDLE_ID = re.compile(r"[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z][A-Za-z0-9-]*){2,}\Z")
MIN_IOS = re.compile(r"\d+(?:\.\d+){1,2}\Z")


def create(destination: Path, name: str, bundle_id: str, min_ios: str) -> Path:
    if not NAME.fullmatch(name):
        raise ValueError(
            "App name must start with an uppercase letter and contain only letters, digits, or underscores"
        )
    if not BUNDLE_ID.fullmatch(bundle_id) or "$" in bundle_id:
        raise ValueError(
            "Bundle ID must be a literal reverse-domain identifier, such as com.company.product"
        )
    if not MIN_IOS.fullmatch(min_ios) or int(min_ios.split(".")[0]) < 15:
        raise ValueError("Minimum iOS version must be 15.0 or newer")
    if destination.is_symlink() or (
        destination.exists()
        and (not destination.is_dir() or any(destination.iterdir()))
    ):
        raise ValueError(
            "Destination must be a new or empty directory; existing work is never overwritten"
        )

    destination.parent.mkdir(parents=True, exist_ok=True)
    staged = Path(tempfile.mkdtemp(prefix=".ios-project-", dir=destination.parent))
    try:
        sources = staged / name
        sources.mkdir()
        project = staged / f"{name}.xcodeproj"
        project.mkdir()
        template = (
            Path(__file__).resolve().parent.parent / "templates/minimal-project.pbxproj"
        ).read_text()
        pbxproj = (
            template.replace("__APP_NAME__", name)
            .replace("__BUNDLE_ID__", bundle_id)
            .replace("__MIN_IOS__", min_ios)
        )
        (project / "project.pbxproj").write_text(pbxproj)
        (sources / f"{name}App.swift").write_text(
            "import SwiftUI\n\n@main\nstruct " + name + "App: App {\n"
            "    var body: some Scene {\n        WindowGroup {\n"
            "            ContentView()\n        }\n    }\n}\n"
        )
        (sources / "ContentView.swift").write_text(
            "import SwiftUI\n\n// Starter only: replace with the app requested by the user.\n"
            "struct ContentView: View {\n"
            '    var body: some View {\n        Text("Starter screen")\n'
            "    }\n}\n"
        )
        if destination.exists():
            destination.rmdir()  # succeeds only if still empty
        os.replace(staged, destination)
        return destination / f"{name}.xcodeproj"
    finally:
        if staged.exists():
            shutil.rmtree(staged)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path)
    parser.add_argument("--name", required=True)
    parser.add_argument("--bundle-id", required=True)
    parser.add_argument("--min-ios", default="17.0")
    args = parser.parse_args()
    project = create(
        args.destination.expanduser().absolute(),
        args.name,
        args.bundle_id,
        args.min_ios,
    )
    print(project)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError) as error:
        raise SystemExit(f"PROJECT_CREATE_FAIL {error}")
