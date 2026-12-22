# Devices and runtime evidence

When devices/AVDs from previous tasks exist, obtain choices in one read-only call before selecting by name:

```bash
python3 "<skill-dir>/scripts/emulator-ensure.py" --inventory --preview-owner "<project-root>"
```

Prefer a task-owned compatible online device, including a headless emulator, otherwise an unused compatible AVD from the result. Do not infer ownership from an AVD name containing "notes" or "Kimi". `selectable` is a preflight hint; the normal startup/verification helpers still recheck ownership. A native fallback may restart only a headless emulator started by this helper for the same owner. Do not kill it or try names sequentially after ownership failures. If inventory is incomplete, resolve the reported uncertainty or disclose the runtime gap.

List devices first with adb devices or Mobile MCP. Always select a physical phone explicitly; with multiple emulators also pick an explicit serial — never default to the first in the list; the scripts support `--serial` / `AAO_SERIAL` / `ANDROID_SERIAL`. For offline/unauthorized, fix the connection and the authorization prompt on the phone first; do not quietly switch to another device. For install-only work, adb from PATH or `AAO_ADB` suffices — no full toolchain needed.

For task preview, select through `emulator-ensure.sh <available-avd-name> --preview-owner <project-root>` before installation. Without an AVD or explicit serial, it can reuse a single ownership-compatible online emulator, but will not guess among multiple candidates. If selection reports a foreign owner or ambiguity, choose an unused compatible AVD; do not retry the same blocked serial or inspect ownership files to bypass it. An empty screen or missing focused Activity does not prove that a device is free. Keep this owner in standalone selection calls; omitting it cannot check another preview's ownership.

With a working physical device, no emulator is needed. With no device but an AVD available:

```bash
bash "<skill-dir>/scripts/emulator-ensure.sh" <available-avd-name> --preview-owner "<project-root>"
bash "<skill-dir>/scripts/apk-verify.sh" "<apk>" <package> "<new-screenshot-prefix>" --serial <serial> --preview-owner "<project-root>"
```

Browser verification reuses the selected device without requiring a native window. New browser-only devices start headless; leave existing user windows alone. Use `--window` during selection only for native-only work. On browser failure, the verifier can activate an existing owned window; `NATIVE_PREVIEW_DEFERRED` means a headless-to-window restart needs a separate call with its own boot budget. Follow [native fallback](../../mobile-app-preview/references/recovery.md#browser-startup-or-input-failure), then confirm the current App and remaining interactions. A launch receipt alone does not establish a visible preview.

Emulator startup waits up to 240 seconds by default for Android boot readiness, leaving shutdown time within a 300-second tool call. Use `--timeout <seconds>` only when the caller's execution budget can accommodate that deadline and shutdown. Automated launches disable interactive crash reporting and retain startup logs. A running emulator process or an ADB connection alone does not establish boot completion.

The script checks the APK's real package name (needs SDK build-tools/aapt), installs and resolves the launch Activity, and saves a PNG, the UI XML when available, and a JSON with the APK SHA-256. `EVIDENCE_CAPTURED` only means the capture completed; report a pass only after personally viewing the screenshot and verifying interactions. A screenshot may show a system permission prompt or a TWA browser page — a file's existence alone is not acceptance.

When a physical device is missing, unauthorized, or refuses installation, read [physical-device troubleshooting](physical-device-troubleshooting.md). Do not load vendor-specific settings for an emulator or an already working phone.

Browser preview is attempted by default on an emulator; `--browser-preview` remains a compatible explicit flag. Use `--no-browser-preview` to request native-only validation.

## Preview compatibility

The standalone plugin preview receives the exact ADB path selected by the APK verifier, so a custom SDK does not require Kimi Work to rediscover it. The verifier probes `~/.android-app-building/toolchain/sdk` and the legacy `~/.android-app-building/toolchain/android-sdk`; `ANDROID_HOME` / `ANDROID_SDK_ROOT`, project `sdk.dir`, Bubblewrap configuration, and `AAO_ADB` may also select tools. Check the chosen path rather than reinstalling the SDK when ADB cannot find a device.

Android system version, image CPU architecture and APK native-library ABI must be compatible; a Pixel profile does not cover every vendor ROM or chipset. The standalone download action accepts one verified APK snapshot, not AAB/APKS/split sets. A device listed by ADB may still be unable to encode or accept input; verify video and touch independently. Host-platform support does not establish that this task's device, rendered UI or browser input has been verified. For browser failure, keep the same owned AVD and verified APK. After a separately budgeted headless-to-window restart, check the installed App; if snapshot restoration removed or changed it, install the exact verified APK with a preserving update before relaunch. Do not rebuild for a viewer change. Preserve the APK and disclose any remaining runtime gap.

## Software keyboard

For an App that accepts text, use the shared preview check: click a field and confirm the full software keyboard. Browser text forwarding or `aao type` success does not establish keyboard visibility. If it stays hidden, inspect the focused field, current IME and the device’s physical-keyboard setting before changing anything. If the device recognizes a physical keyboard, use its supported “show virtual/on-screen keyboard” setting on this task’s emulator and retry the same field. If the same field also fails natively, inspect App focus/IME behavior; do not rebuild or install another IME merely to make a preview check pass. Keep physical-phone settings under the user’s control. See Android’s [emulator input guidance](https://developer.android.com/studio/run/emulator#common-actions).

## Operation tools

The plugin uses its own adb scripts by default and does not register Mobile MCP. An already-connected Mobile MCP can be reused directly; otherwise use `python3 "<skill-dir>/scripts/aao.py" --help`. Refresh targets after navigation, dialogs, keyboard or other geometry changes, or when an action fails. Stable consecutive actions can share one tool call with a final observation; stop on failure rather than executing stale actions. Do not fetch a new tree solely because text or a counter changed. When the keyboard/dialogs move the layout, use `type --focused` to avoid stale coordinates. For unrelated setup data, use text supported by the current keyboard instead of installing another IME. When the changed behavior or user request actually requires non-ASCII input, prefer the browser's supported Unicode paste route; paste does not verify IME composition. For native-only input, check the [official ADBKeyBoard project](https://github.com/senzhk/ADBKeyBoard) before installing it on this task's device; the tool restores the previous IME afterwards. Do not alter user-provided text to conceal an unavailable Chinese input tool.

`aao` invalidates cached numeric element indices after input. Do not reuse those indices: use focused typing or previously observed coordinates only while geometry remains valid, otherwise refresh once before the next indexed action. Batching must retain the tool's stale-target checks.

First APK delivery to a user: give the computer adb install path or the phone file-transfer install path, and explain the install-source authorization per their actual model. Android-compatible systems can install APKs; do not promise that every device named HarmonyOS supports Android APKs. References: [Run on a device](https://developer.android.com/studio/run/device), [adb](https://developer.android.com/tools/adb).

If the user separately asks to connect Mobile MCP, `@mobilenext/mobile-mcp@1.0.4` (Node.js 20+) is verified to complete MCP initialize/tools/list; set `MOBILEMCP_DISABLE_TELEMETRY=1`. That version registers 32 tools including cloud-device features, with no configuration scoped down to local Android devices; after connecting, operate only the local device designated for this run. This configuration is not enabled automatically by this plugin.
