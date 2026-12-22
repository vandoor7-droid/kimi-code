# Preview failure and native fallback

Read only the section matching the observed failure. Follow the [shared recovery rule](../SKILL.md#diagnose-without-looping): proceed from new evidence, preserve script bounds, and stop unproductive repetition. Retain the verified artifact and any working preview capabilities.

## No device or dependency

No Android emulator is required to build an APK or verify it on a connected physical phone. No installed iOS simulator runtime is required for a generic simulator build when the Xcode SDK exists. Deliver the fresh artifact and disclose missing runtime validation. If the compiler/toolchain itself is missing, explain installation early; only continue source-only work after the user accepts that limitation.

Do not emit a preview URL when the helper did not start. A live HTTP endpoint with a blank viewer is not a working preview. Missing codecs, permissions, Node, or unsupported Xcode/runtime combinations should be reported specifically.

## Browser startup or input failure

Use the browser tool's documented action schema and current page geometry for the initial check. A failed browser tap does not establish an app failure. Correct an evident target/scaling mistake or address a specific helper error. If no supported correction remains, use the native viewer for required checks. Do not invent a new input protocol.

Keep the verified app and this task's selected device. The build/verifier attempts native fallback on startup failure. If the browser opens but has no usable frame/input, explicitly open the same native viewer:

```bash
python3 "<ios-dir>/scripts/preview-running.py" --native --app "<verified.app>" --udid <task-UDID> [--developer-dir "<Xcode.app>"]
bash "<android-dir>/scripts/emulator-ensure.sh" --serial <task-serial> --window --foreground --preview-owner "<project-root>"
```

The Android helper can restart a helper-owned headless AVD to expose a window. Run this as its own bounded call when the verifier returns `NATIVE_PREVIEW_DEFERRED`; preserve the same serial and project owner. Relaunch the verified App afterwards; if snapshot restoration removed or changed it, restore the exact verified APK with a preserving install before relaunch. Never restart an unrelated AVD or silently switch to another task's device. Without a verified APK, automatic fallback only foregrounds an already visible owned window, never restarts a headless AVD, and reports App verification as unavailable. For iOS, confirm the visible Simulator/Device Hub device matches the requested UDID; an existing native frontend may ignore launch arguments.

The iOS MCP launcher remains headless during supporting diagnosis and browser preview. Follow the [native window policy](../../ios-app-building/references/verification.md#native-window-policy); a shortcut that requires native focus is not a reason to routinely activate the viewer. Verify only the interactions relevant to the app change.

## iOS fallback handoff

If WebMCP is disabled or unavailable, first use another documented atomic browser click if one exists and browser control is permitted. Do not split press/release across model turns. If no supported input route exists, skip browser input qualification and use the native viewer for remaining checks; unavailable automation is not proof of broken App input.

For a failed frame/click/software-keyboard check or a required interaction that browser tools cannot perform, correct only an observed cause under the shared recovery rule. An unavailable browser action does not itself prove the viewer or App is broken. A `rejected` result reports a specific guard reason and sends no input; do not misreport it as a transport failure. When no supported correction remains:

1. Request the native viewer with `preview-running.py --native` above for the same verified App and UDID. Confirm/select the actual visible device and App; an open-request receipt is not confirmation. Verify the native software keyboard if that was the failed check. If native validation also fails, report that gap rather than claiming fallback success.
2. If the current frame is valid and bound to the same App/device, keep the browser tab and mirror available and label the specific input limitation. Do not close the tab or stop the mirror merely because WebMCP or another automation route failed. Close only a wrong-target, unsafe, or unusable-frame tab; when that cleanup is required, stop only this task's mirror with the same owner used to start it:

   ```bash
   python3 "<preview-dir>/scripts/node_runtime.py" --run "<preview-dir>/scripts/preview.mjs" stop --platform ios --device <task-UDID> --owner "<same-project-or-build-owner>"
   ```

   Closing a tab alone does not stop the service. The scoped stop invalidates its URL and removes its temporary download copy; preserve source/build/export artifacts outside that cache. Finish any active recording before stopping. If tab closure or stop cannot be confirmed, report it instead of killing unrelated processes. Do not shut down or erase the simulator, reinstall the App, or close other tasks' previews.
3. Bind available native CLI tools to the same verified UDID and complete only the remaining required checks, using current targets and actual App responses. If native tools are also unavailable, report the unverified checks. Deliver the native preview and functional results, briefly stating the browser limitation. Retain a current, correctly bound browser URL with input limitations labeled; omit only a wrong-target or unavailable-frame link. Do not repeat passed business acceptance solely because the viewing route changed. Respect an explicit request to retain a read-only browser view or stop automation altogether.

## Cleanup and Xcode identity

Native fallback cancellation first closes the helper's stdin and allows up to 30 seconds for cooperative process-tree cleanup. Only a helper that remains running after that grace is force-stopped and reported as `PREVIEW_CLEANUP_INCOMPLETE`; the session receipt and artifact are retained instead of being presented as a successful cleanup. The 30-second grace follows the official `automator.launch` startup bound and is validated against local cleanup timings; do not shorten it to make a test pass. If a future local p99 exceeds it, raise the grace rather than killing healthy cleanup.

Forced cleanup closes helper-owned pipes so descendants cannot postpone settlement. Its retained receipt has `cleanupIncomplete: true`; `status` reports `cleanup-incomplete`, while `stop` and automatic replacement do not claim success. Report the incomplete cleanup and inspect the bound native resources instead of repeatedly stopping or deleting evidence automatically.

An explicitly bound `developer-dir` always takes precedence for iOS fallback. An empty value uses the normal Xcode discovery path instead of failing immediately. Do not replace an explicit selection with the client's conflicting Xcode setting.

## Device or app runtime failure

If the app also fails in the native viewer, diagnose the app or device runtime using current logs. Keep device recovery scoped to this task. When the user explicitly requests browser recovery, the iOS preview's Restart simulator control reboots only its bound UDID, relaunches the verified app, and reconnects at the same URL; confirm current rendering and a relevant interaction afterward.

If recovery fails, disclose the error and retain the current artifact. For an unresponsive iOS click, hidden software keyboard or stale frame, use the [keyboard and touch recovery guide](../../ios-app-building/references/keyboard-and-touch-recovery.md) to distinguish touch from software-keyboard visibility.

## Ownership conflict or interrupted tool

A protected device must remain untouched. Use a different suitable device via the platform selection helper; if none is available, report the conflict and deliver the build without claiming runtime verification. Do not interpret a native fallback as permission to overwrite another project's app.

If an MCP tool fails, use its actual discovered schema and the platform toolchain troubleshooting path. Do not invent session-qualified tool names or spend repeated attempts reverse-engineering a WebSocket protocol. Use an available documented script/browser/native validation path and label remaining unverified actions.

If device ownership or lease recovery remains unresolved, use the platform selection helper to choose another suitable unprotected device, or report the runtime gap. Preserve ownership state and use supported recovery controls rather than manually editing private lock files.
