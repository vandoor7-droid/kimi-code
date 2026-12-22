# Native project builds

Read the project's conventions and nearby code first. Directory name, scheme, target, product name, and Bundle ID can all differ; for CocoaPods/multi-project setups, prefer their workspace. For cross-platform projects, run their own generation step first, then build the generated iOS workspace.

Refresh the [shared environment report](../../mobile-app-preview/references/environment-checks.md#check) for `ios --purpose build` before compilation. Missing Xcode defers compilation, not source work.

```bash
# generate the minimal project per minimal-xcode-project.md, then build with xcode-build.sh
bash "<skill-dir>/scripts/xcode-build.sh" "<directory or project file>" --scheme <Scheme>
# When one scheme builds multiple apps: --target <ActualAppTarget>
# To run this build's artifact: --run --udid <task-UDID> --boot
```

Scripts preserve existing sources; the template is generated only when a name and bundle id are given explicitly and the directory is empty. The SwiftUI/iOS 17 template is just a baseline for new projects — it does not force migrating old projects or raising their OS version. Icons, features, and signing for a production app are completed per the task.

Builds default to `generic/platform=iOS Simulator` with `CODE_SIGNING_ALLOWED=NO`, affecting only the current build without modifying signing configuration. No simulator needs to be booted for a build-only task. Runtime and architecture must match before an actual install; a `simctl install` failure must stop the workflow. The scripts support common Xcode app projects; package-only projects, unusual build systems, and test targets use the project's own commands — do not force them through the scripts.

`--run` installs and verifies the simulator build; a simulator-only ZIP is exported only when `--export-dir` is supplied explicitly.

Each `.ios-build/run-*` contains this run's complete build.log, build-settings.json, and build-receipt.json. DerivedData is shared per project and configuration at `.ios-build/derived-data/<configuration>` as an incremental build cache (xcodebuild itself handles SDK/Xcode changes); freshness is proven by the build settings, inspect_app, and the receipt, not by rebuilding from scratch every run. Clean up only this task's own old directories; never delete the global DerivedData. `-showBuildSettings -json` must use the same selector/scheme/configuration/SDK/destination as the build; locate the artifact from the real app target's TARGET_BUILD_DIR/FULL_PRODUCT_NAME.

When unit/UI tests are needed, run `xcodebuild test -destination 'platform=iOS Simulator,id=<UDID>'` for the relevant scheme and save the test output/xcresult. Do not force the full test suite onto a pure copy change; cover the behavior around state, storage, cancellation, and concurrency changes.

[Apple command-line build notes](https://developer.apple.com/library/archive/technotes/tn2339/_index.html).
