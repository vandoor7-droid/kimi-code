# Minimal Xcode project

For a **new or empty destination** where a single-target SwiftUI app fits the task, and Xcode 16+, use the checked-in generator for the Xcode project skeleton:

```bash
python3 "<skill-dir>/scripts/new-project.py" "<destination>" --name <Name> --bundle-id <real.reverse.domain.id>
```

`--min-ios` defaults to `17.0` and accepts numeric versions from `15.0` upward. The command creates a native SwiftUI entry point, a compile-only starter `ContentView.swift`, and a `.xcodeproj` with file-system-synchronized groups. Adding Swift files under `<Name>/` then needs no `project.pbxproj` edit. The generator validates inputs and refuses to overwrite existing work. **Replace the starter view with the requested design and architecture**; the placeholder does not define the app's feature or UI structure. Keep the real Bundle ID.

The generated target uses `GENERATE_INFOPLIST_FILE=YES`. Do not add a physical `<Name>/Info.plist` or set `INFOPLIST_FILE` in this synchronized app target: Xcode 16 then produces `Info.plist` twice and the build fails. Add app metadata with `INFOPLIST_KEY_*` build settings; verify the final plist in the built `.app`.

Build with the skill's normal script; inspect its complete build log on failure:

```bash
bash "<skill-dir>/scripts/xcode-build.sh" "<destination>" --scheme <Name>
```

If the user already has a project, modify that project. If they have loose sources in a non-empty directory, determine their intended build system before changing it. UIKit, multiple targets, extensions, and cross-platform apps need a project shaped for those requirements; this small scaffold does not prescribe them. On Xcode 15 or earlier, create a project using that Xcode's own template; the synchronized-group template is unsupported there. Do not retry a handwritten pbxproj after a failed build.
