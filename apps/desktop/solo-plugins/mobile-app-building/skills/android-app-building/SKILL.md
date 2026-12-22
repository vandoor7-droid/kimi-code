---
name: android-app-building
description: 开发、修改、构建和验证原生 Android App（Kotlin、Gradle、APK）；用于用户明确选择安卓或已有 Android 工程的任务。
---

# Android app building

Use this skill when Android is explicit or established by the project; clarify an ambiguous platform. Preserve the project, package, signing and user changes. For UI work, load `app-ui-theme`.

`<skill-dir>` is this installed directory. Quote absolute paths. On Windows use Python 3 entry points and [Windows setup](references/windows-setup.md); shell state does not persist across calls.

## Generate, then build and preview when ready

1. Generate or update the native source. Before attempting a build, use [environment checks](../mobile-app-preview/references/environment-checks.md#check) with `android --purpose build`. Continue generating native source when dependencies are missing; defer only stages that need them. Read [native development](references/native-development.md) and [minimal project](references/minimal-android-project.md) as needed.
2. Before building, use a fresh report; required build checks must be `ready`. When setup is requested, follow [configure and resume](../mobile-app-preview/references/environment-checks.md#configure-and-resume) and [toolchain setup](references/toolchain-setup.md). Preserve existing work, and report actual check/build errors separately from missing dependencies.
3. With build prerequisites ready, build-only work uses `bash "<skill-dir>/scripts/native-build.sh" "<project>"` without a device or preview. Before runtime validation, run the shared check with `android --purpose device --project "<project>"`, then read [preview capability and acceptance](../mobile-app-preview/SKILL.md) and [device setup](references/device-setup.md). Missing device tools defer installation/preview, not compilation. Once ready, select/reserve a task device through the ownership-aware helper; preserve device data. Verify the exact `BUILD_OK` APK/package, adding `--no-browser-preview` for native-only work or no supported browser tool. A physical phone uses native verification. For a 300-second caller, separate compilation from `apk-verify` using [Windows setup](references/windows-setup.md); do not rebuild the same APK to launch it.
4. Verify behavior proportionate to the request, preferably through the working browser preview. Cover the requested behavior and relevant risks; if browser interaction is unavailable or blocked, continue the remaining checks on the same device with native tools. Reuse passed evidence rather than repeating the flow. Use [device setup](references/device-setup.md) for current `aao` target/input rules and supported non-ASCII input when needed.
5. Deliver current source and any verified `BUILD_OK` APK; disclose unperformed compilation or runtime checks. Before linking files, [associate their environment report](../mobile-app-preview/references/environment-checks.md#deliver-artifacts). Pair a qualified preview using [artifact link formatting](../mobile-app-preview/references/artifact-delivery.md). Never present an old APK as the current build.


No device does not block compilation; preview failure does not block a valid APK. Missing build tools prevent local compilation and must be disclosed. Read [release](references/release.md) only for signing/publication, and [TWA](references/twa-workflow.md) only for an explicitly requested web wrapper.
