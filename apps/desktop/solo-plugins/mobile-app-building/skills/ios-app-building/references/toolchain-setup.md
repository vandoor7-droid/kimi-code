# macOS toolchain

Native builds use the user's full local Xcode; the CLT alone does not include the iOS SDK/runtimes. The [shared environment check](../../mobile-app-preview/references/environment-checks.md#check) with purpose `build` checks build dependencies; `simulator` also checks runtimes. A simulator build does not require device signing or an Apple account.

Selection order: explicit `--developer-dir` / DEVELOPER_DIR / XCODE_PATH, then the current xcode-select, then probing the common `/Applications/Xcode.app`. Non-standard locations and Xcode betas are supported, but a wrong explicit path fails — no silent version switching. All changes apply to the current process only.

When Xcode is missing and configuration is authorized, install it from [Apple's official channel](https://developer.apple.com/xcode/); follow the actual prompts for account sign-in, license acceptance, or administrator rights. When a runtime is missing, download the target platform in Xcode Settings, or use Apple's currently supported `xcodebuild -downloadPlatform iOS` option; download sizes depend on the current version — do not blindly start a multi-GB download for a source-only task.

A sandbox unable to reach CoreSimulator/local services does not mean Xcode is uninstalled. Preserve the actual error, run authorized verification through the host's permission mechanism, and do not delete devices or reinstall SDKs. Without macOS/Xcode, continue the native source work and clearly state that it was not built. Resume dependent stages after configuration and a fresh check; switch to a PWA only when the user accepts web delivery.

XcodeBuildMCP CLI is an optional interaction aid; its Node version follows the plugin-pinned npm package requirements and does not affect the standalone Python/Xcode scripts.

[Apple component download notes](https://developer.apple.com/documentation/xcode/downloading-and-installing-additional-xcode-components).

## On-demand iOS tools

The plugin does not register a global XcodeBuildMCP server. Android, WeChat, environment checks and source-only iOS work do not start it. Only invoke this CLI when an iOS task needs native interaction or LLDB diagnosis. Browser interaction remains preferred for functional acceptance.

Use the verified `.xcodeproj`/`.xcworkspace` and task-owned UDID on every invocation. `<skill-dir>` is the installed `ios-app-building` directory. Inspect command help for supported flags; CLI names use hyphens, not MCP underscores.

```bash
python3 "<skill-dir>/scripts/xcode_tools.py" --project "/absolute/App.xcodeproj" --udid "<task-UDID>" ui-automation --help
python3 "<skill-dir>/scripts/xcode_tools.py" --project "/absolute/App.xcodeproj" --udid "<task-UDID>" ui-automation snapshot-ui
python3 "<skill-dir>/scripts/xcode_tools.py" --project "/absolute/App.xcodeproj" --udid "<task-UDID>" ui-automation tap --element-ref "<current-ref>"
python3 "<skill-dir>/scripts/xcode_tools.py" --project "/absolute/App.xcodeproj" --udid "<task-UDID>" debugging attach --bundle-id "<app-bundle-id>"
```

The wrapper supplies `--simulator-id` for UI commands and debugger attach. Do not pass it again or switch targets through `--json`. Refresh UI references after navigation/layout changes; verify the resulting App state. For later debugger commands, use the returned debug session ID and their `--help`. Detach when finished. Do not reuse a debug session ID after daemon exit; attach again if more debugging is needed.

Node provisioning, pinned XcodeBuildMCP 2.7.0, telemetry-off and headless launch remain enforced. Xcode selection is the same as builds; an explicit `--developer-dir` or `KIMI_XCODE_DEVELOPER_DIR` wins. A missing Xcode fails this optional tool without changing the source delivery. Build/device/preview lifecycle still uses the ownership-aware platform scripts, not XcodeBuildMCP CLI lifecycle commands.

CLI state is isolated by project, task UDID and selected Xcode, leaving project configuration untouched. Stateful tools start/reuse the upstream CLI daemon on demand. With no in-flight requests or active operations, it exits after 10 minutes of inactivity (checked every 30 seconds); later commands can start it again. This is the CLI daemon timeout, not the hosted stdio MCP timeout. For explicit task cleanup, use the same wrapper arguments with `daemon status` or `daemon stop`; stopping this helper does not shut down the simulator or its browser preview. Do not stop other tasks' processes.

## Native interaction recovery

Check the selected Xcode/runtime, task device, app readiness, and current UI target before retrying. For input failures, inspect focus and the actual field value; for unavailable accessibility, inspect the current tool error and app logs. Use a supported input or inspection route suited to the installed tools, and verify the resulting app state. Follow the [native window policy](verification.md#native-window-policy); native inspection does not authorize foregrounding Simulator by default.

Retry only after addressing an observed condition. If the failure persists, use the documented browser/native validation path and report the remaining gap. Keep recovery scoped to this task's device and processes; preserve app requirements when a tool cannot exercise them. A browser-visible change caused by native CLI is not evidence of browser input; do not repeat passed checks merely to change the interaction route.
