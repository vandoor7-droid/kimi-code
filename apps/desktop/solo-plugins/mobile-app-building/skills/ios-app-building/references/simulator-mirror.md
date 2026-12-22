# iOS Simulator browser preview

The optional browser preview lives in the plugin's [mobile-app-preview](../../mobile-app-preview/SKILL.md) skill. It works with Kimi Work versions that have no mobile preview code: the agent opens a localhost browser tab after verification. The viewer uses pinned `serve-sim` 0.1.46 for video and input; its native helper uses Apple simulator interfaces and depends on the selected Xcode/runtime. A live frame, a control WebSocket, and an app process are separate facts; verify the app's visible state and a real gesture before reporting success.

Resolve both skill directories from their installed locations for each call. The entry point prepares the required runtime and viewer dependencies; see [shared setup](../../mobile-app-preview/references/operations.md). After the App is built, installed and launched on the task simulator, start the preview before functional testing:

```bash
python3 "<ios-app-building-dir>/scripts/preview-running.py" --app "<verified.app>" --udid <task-UDID> --browser --preview-owner "<project.xcodeproj>" [--developer-dir "<Xcode.app>"]
```

For a fresh build, use the [bounded build, launch and preview stages](verification.md#bounded-caller-stages); no prior native functional acceptance is required. Add `--export-dir "<project>/artifacts"` to the browser command only if a simulator-only ZIP is explicitly needed.

The verifier checks that the installed payload matches the build, the app process is alive, and the device is booted. It starts a viewer for that exact device and may bring the verified app to the foreground; it does not boot, install, or switch devices. Open the returned `mobilePreview.url` with an available browser tool. A rebuild of the same app at the same build path can reuse this session when no new downloadable ZIP is requested; another project using the same bundle ID cannot take it over silently. If `--export-dir` was supplied, the Download action serves the exported ZIP, which is neither an iPhone IPA nor a source project. A historical URL or receipt does not prove the current app is still installed and running.

"Foreground" above means the app on the simulated iPhone, not the macOS Simulator window. The plugin invokes only XcodeBuildMCP interaction/debug CLI commands on demand, with `XCODEBUILDMCP_HEADLESS_LAUNCH=1`. Device lifecycle and viewer selection use the ownership-aware platform scripts. Browser touch does not require the native window to own Mac keyboard focus. Follow the [native window policy](verification.md#native-window-policy). Browser startup failure requests the native viewer; a later failed preview check uses the native handoff below. Do not foreground the native window for routine CLI debugging or a healthy browser preview.

For non-default Xcode paths, pass `--developer-dir` (an `.app` or `Contents/Developer` directory). The viewer and [on-demand native CLI](toolchain-setup.md#on-demand-ios-tools) use the same process-local Xcode selection as builds. Windows/Linux and hosts without full Xcode plus an installed iOS runtime cannot run local iOS Simulator. A successful match on one Xcode/iOS/host architecture does not imply every version or device is supported. The viewer requires Node 20+ and the pinned npm dependency.

For text-entry Apps, confirm that a browser field click shows the full software keyboard as described in [touch and software-keyboard recovery](keyboard-and-touch-recovery.md). Native window selection is relevant only when a demonstrated missing keyboard requires its menu control; it is not a routine preview prerequisite. Inspect the current frame before changing visibility or reusing pointer coordinates.

Closing the browser tab leaves the preview and simulator running; inactivity does not expire the preview. Explicit stopping invalidates its URL without shutting down the simulator. For resource cleanup, preserve delivered previews outside the requested scope; see [page lifecycle](../../mobile-app-preview/references/operations.md#page-lifecycle). To stop this task's preview:

```bash
python3 "<mobile-app-preview-dir>/scripts/node_runtime.py" --run "<mobile-app-preview-dir>/scripts/preview.mjs" stop --platform ios --device <task-UDID> --owner "<project.xcodeproj>"
```

If this browser preview cannot attach or deliver input, follow the [native handoff](../../mobile-app-preview/references/recovery.md#ios-fallback-handoff): keep the same verified app/device, open and confirm the native viewer for remaining checks, and retain a valid current browser preview with its input limitation labeled. Close only a wrong-target or unusable-frame preview; do not stop a working mirror merely because automation failed. To request the native window:

```bash
python3 "<ios-app-building-dir>/scripts/preview-running.py" --app "<verified.app>" --udid <task-UDID> --native [--developer-dir "<Xcode.app>"]
```

An already-running native app can ignore its `-CurrentDeviceUDID` launch argument. The native receipt reports `openRequested: true`, `status: unverified` and `visibleUdid: null`; confirm/select the task's UDID in that window before native interaction. These fields do not downgrade an independently working browser preview or require a native focus check for browser touch. Do not reopen a preview the user deliberately closed. Existing `sim-mirror.sh` remains a manual diagnostic tool, but avoid a second mirror for the same UDID while a standalone session is live.
