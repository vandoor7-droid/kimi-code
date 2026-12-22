# Toolchain: install only what the task needs

For Work tasks, run `python3 "<skill-dir>/../mobile-app-preview/scripts/check_environment.py" android --purpose build --project "<project>"` as a separate tool call. Use purpose `device` for device tooling or `twa` only for an explicit web-wrapper request. It emits the checklist report without installing tools or starting devices. Missing dependencies do not interrupt source generation; defer the affected build/preview stage until setup and a fresh report show its required checks ready. Configure only when requested or already authorized, then continue outstanding stages of the original task. Refresh-only requests perform no setup or build. Legacy `env-check.sh native|twa|device` remains a diagnostic/CI interface whose missing-dependency exit code is nonzero; do not use it for the Work checklist flow.

Common probe order: explicit JAVA_HOME / ANDROID_HOME (or ANDROID_SDK_ROOT), an existing Bubblewrap config, common desktop paths, and `~/.android-app-building/toolchain/`. adb also supports AAO_ADB / PATH. Do not mistake the macOS `/usr/bin/java` stub for an installed JDK.

For self-provisioning under `~/.android-app-building/toolchain/`, use `toolchain/sdk` and `toolchain/jdk-<version>` (e.g. `toolchain/jdk-17`). Build and preview reuse the plugin's discovery logic. Some probes also accept legacy `toolchain/android-sdk` and `toolchain/jdk` paths, but using one documented layout avoids mismatches between build and preview discovery.

## Native builds

Keep the project's wrapper and version constraints; the template baseline is JDK 17, AGP 8.9.1, Gradle 8.11.1, SDK Platform 34, and AGP uses Build Tools 35.0.0. These are example build settings, not environment check results or mandatory installation versions for every project. Install whatever an existing project's actual versions require; do not upgrade everything just because a newer version exists.

1. Reuse the selected installed JDK when the environment report accepts it. Otherwise use the report's recommended major and host/architecture download link (latest patch in that major). The checker respects `gradle/gradle-daemon-jvm.properties` or `.java-version`; without a pin it recommends the latest LTS supported by the project's actual Gradle wrapper (8.11.1 → JDK 21, while an installed JDK 17 remains usable). Without a wrapper or explicit JDK pin, the version is not determined yet: create the new project's wrapper (or inspect the existing project), then recheck to obtain an installation recommendation. Missing JDK/SDK does not prevent copying the bundled wrapper. Unknown/conflicting version constraints require investigation, not automatic installation or wrapper upgrades. A compatible Oracle JDK, Temurin, Corretto or Android Studio JBR is acceptable; do not replace one just to change vendors. Verify the download source and checksum. On macOS, JAVA_HOME usually points to `Contents/Home`; on Linux, to the JDK root.
2. Download the matching macOS/Linux package from the [Android command-line tools](https://developer.android.com/studio#command-tools) and place it in the official layout at `<sdk>/cmdline-tools/latest/`. Do not copy one Mac's fixed download URL onto Linux.
3. With JAVA_HOME and ANDROID_HOME set, install the project components with sdkmanager. Handle the official SDK license prompts; do not bypass the organization's license requirements.

```bash
"<sdk>/cmdline-tools/latest/bin/sdkmanager" --sdk_root="<sdk>" "platforms;android-34" "build-tools;35.0.0"
# only when device work is needed:
"<sdk>/cmdline-tools/latest/bin/sdkmanager" --sdk_root="<sdk>" "platform-tools"
```

With a warm cache you can use native-build.sh --offline; missing dependencies fail explicitly. Mirrors are not a default prerequisite; when the user/organization allows, configure a mirror (e.g. aliyun) in the project's gradle settings/init script — verify each concrete artifact's reachability for a new mirror first.

## Device verification

Connecting to a physical device and installing an APK manually only needs platform-tools and an authorized connection; `apk-verify.sh` also needs SDK Build Tools (`aapt`) to check the APK identity before installation. Without a device, install the emulator plus a system image **matching the host CPU architecture**, and create a dedicated test AVD. On arm64 hosts (Apple Silicon) only `arm64-v8a` images work — `x86`/`x86_64` images are a hard failure (QEMU2 refuses to boot them; it is not a slowdown), and `emulator-ensure` preflights this before wasting a boot. The reverse (arm64 image on an x86_64 host) fails the same way. Pure Kotlin/Java APKs are ABI-universal, so cross-architecture images are only ever needed for native-library testing — use a physical device there. Check the hypervisor/KVM via the [emulator acceleration requirements](https://developer.android.com/studio/run/emulator-acceleration); having headless flags does not mean every environment can run it.

```bash
"<sdk>/emulator/emulator" -accel-check
"<sdk>/emulator/emulator" -list-avds
bash "<skill-dir>/scripts/emulator-ensure.sh" <explicit-avd-name>
```

Images can be large downloads; check existing tools, disk, and network first — avoid installing the entire environment unconditionally for a small change.

## Optional Unicode test input

Use Unicode automation only when the changed flow or user requirement calls for it; do not add an IME to prepare unrelated fixture data. Run `aao.py doctor` for the selected device before preparing an input method. If that verification needs ADBKeyBoard, use a download actually listed in the [upstream README](https://github.com/senzhk/ADBKeyBoard#download-apk-from-release-page); do not guess release tags or APK filenames. Validate the HTTP response and APK package before installing on this task's device. Install only when needed and authorized; `aao.py type` restores the previous IME after input. A setup failure leaves compilation and ASCII validation available; report the Unicode test gap instead of repeatedly guessing URLs or changing the requested content.

## Extra TWA dependencies

Only TWA builds need Node.js 18+, the Bubblewrap CLI, and expect; native APK compilation does not. The optional browser preview separately needs Node 20+ and automatically prepares a verified portable runtime if none exists; see [preview operations](../../mobile-app-preview/references/operations.md). Optional `--browser-preview` in the platform environment check reports Node readiness without installing it; automatic setup is deferred to the preview entry point and does not block an otherwise usable build toolchain. Preview setup does not install Bubblewrap or change global PATH. Check existing TWA tools with the shared report's `--purpose twa`. The scripts are adapted to Bubblewrap 1.25.0: `npm install --prefix "<separate-tool-dir>" @bubblewrap/cli@1.25.0` and add its node_modules/.bin to PATH; run the wrapper-script regressions before upgrading. When expect is missing, install it with the OS package manager.

The scripts can use an existing ~/.bubblewrap/config.json; do not overwrite the user's existing JDK/SDK configuration. Docs: [sdkmanager](https://developer.android.com/tools/sdkmanager), [JDK and Gradle](https://developer.android.com/build/jdks), [Bubblewrap](https://github.com/GoogleChromeLabs/bubblewrap).
