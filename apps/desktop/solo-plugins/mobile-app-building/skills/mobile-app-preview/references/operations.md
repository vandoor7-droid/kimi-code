# Preview operations

Read only for starting, updating, or explicitly stopping a verified task preview. `<preview-dir>` is the mobile-app-preview skill directory; platform skill directories are its siblings.

Use the main skill's evidence-based recovery rule. Keep the command's timeout and ownership protections intact.

## Setup and start

Both viewers require Node 20+. Entry points that install packages also verify the selected Node's npm/npx CLIs; the Android viewer needs only Node. Build/verification entry points reuse compatible Node or automatically download and verify a portable runtime in the user's cache, just as the viewers prepare their pinned dependencies. No separate Node check, administrator privileges, or persistent PATH changes are needed. Setup failure preserves the build and reports the native fallback.

Resolve `<preview-dir>` from this installed skill's absolute location and sibling platform directories from its parent. Resolve them anew for each shell call; directories and variables are not inherited. For direct viewer commands, use the same runtime launcher:

```bash
python3 "<preview-dir>/scripts/node_runtime.py" --run "<preview-dir>/scripts/preview.mjs" status --platform android --device <task-device> --owner "<absolute-project-root>"
```

Use an available Python 3 interpreter (`py -3` on Windows when available). `MOBILE_APP_NODE` can select an existing Node executable, and `MOBILE_APP_NODE_CACHE` can select a writable cache. Invalid or incomplete explicit selections are reported. Direct commands that install packages use `node_runtime.py --with-npm --run ...`; package-manager calls run the selected Node's own CLI rather than an unrelated PATH wrapper. The runtime is pinned to Node 24.21.0 and official archive SHA-256 values; it is cached outside the plugin and source. Interrupted setup can be retried with the same command. `node_runtime.py --check` is an optional read-only diagnostic; invoking it without arguments prepares only Node.

iOS additionally requires macOS, full Xcode, and a compatible booted simulator; its first preview prepares the pinned serve-sim dependency in a lockfile-addressed user cache outside the replaceable plugin directory. Existing previews retain their lazy native addon/assets across plugin upgrades; do not delete that cache while a preview uses it. Android needs working ADB; its first preview downloads the pinned scrcpy server and verifies SHA-256. Select the same Xcode/ADB used for verification; see the platform toolchain reference for path selection.

For a new iOS build, use the [bounded build, launch and preview stages](../../ios-app-building/references/verification.md#bounded-caller-stages). Open the browser before functional testing; no prior native acceptance tour is needed.

For an app already installed and launched through another tool:

Use its current build/run receipt or `verification.log` to identify the verified device and existing preview URL first. Validate that URL's current frame and gesture; a working session needs no reinstall or new viewer. Do not scan every booted device merely to rediscover a device already identified by this project's current receipt. If the receipt/session is stale, use the platform's ownership-aware helpers instead of guessing from a matching bundle ID.

```bash
python3 "<ios-dir>/scripts/preview-running.py" --app "<verified.app>" --udid <task-UDID> --browser --preview-owner "<project.xcodeproj>" [--developer-dir "<Xcode.app>"]
```

For Android build plus verification:

```bash
bash "<android-dir>/scripts/native-build.sh" "<project>" "<new-evidence-prefix>" --serial <task-emulator> --browser-preview
```

For an existing APK:

```bash
bash "<android-dir>/scripts/apk-verify.sh" "<apk>" <application-id> "<new-evidence-prefix>" --serial <task-emulator> --browser-preview --preview-owner "<project-root>"
```

A physical Android phone can be verified without browser preview. If no suitable emulator is running, ask the selection helper to reserve an available device for this project:

```bash
bash "<android-dir>/scripts/emulator-ensure.sh" --preview-owner "<project-root>"
# When several unused AVD profiles exist, select the intended one explicitly:
bash "<android-dir>/scripts/emulator-ensure.sh" <available-avd> --preview-owner "<project-root>"
```

The helper checks ownership, avoids unrelated online AVDs, and selects an available port for a new device. If the choices are ambiguous, use its returned selection guidance; do not hand-write a device-allocation loop or launch Android Studio merely to obtain a viewer. Use the project/workspace path consistently as owner, including after MCP launches. Do not reinstall solely to obtain a preview when verification already completed; direct helper usage must retain this run's app/artifact proof.

Follow the [preview pipeline check](../SKILL.md) once. Keep native windows visible only when the selected capture backend depends on them; this does not require foregrounding the iOS Simulator/Device Hub for routine native checks or browser streaming. Reloading the preview reloads its viewer; it does not reboot the simulator. Default startup also does not reboot an unavailable existing iOS session; an explicit recovery request may use Restart simulator.

Android switches to current screenshot mode after four visible seconds without a painted video frame. This also covers static screens and silent capture/decoder stalls; it does not establish an input failure or success. Screenshot resolution can differ from control-video resolution. The viewer updates control dimensions from each H.264 SPS, including rotation, and refuses input while screenshot and control geometry disagree. Screenshot failures retry at 1, 2 and 4 seconds before one native fallback request; a successful frame resumes normal polling. Returning to the page permits a new capture attempt. Reuse the same URL and check one observable pointer response; do not rebuild the App or replay its business acceptance to diagnose a frozen mirror.

## Mirrored UI input

The App's controls are mirrored pixels. Choose targets from a current screenshot. For iOS, if the available browser exposes WebMCP, follow its documented discovery (in Kimi Work, load `kimi-webmcp` only when available), list the current page tools and call `ios_preview_tap` with CSS viewport `x`/`y`. It sends down/up in one invocation through the viewer. `dispatched` confirms only DOM event dispatch; `rejected` includes a stable `reason` and `message` and sends no input. Read that reason instead of treating an expected guard rejection as a transport failure. After page reload or viewer replacement, list again for current document/tool references. If WebMCP is unavailable, use a documented single coordinate-click action when available; otherwise mark automated interaction unverified and use the [iOS native handoff](recovery.md#ios-fallback-handoff). Do not split down/up across model turns or substitute `Input.synthesizeTapGesture` (accepted but ineffective in the tested Beta).

If using `InAppBrowser`, load its available `in-app-browser` instructions as required by that tool. Before the first screenshot-based action, query `window.innerWidth`, `window.innerHeight` and the rendered iframe/canvas rectangle read-only. For a full-viewport screenshot, convert `xCSS = xImage * innerWidth / imageWidth` and `yCSS = yImage * innerHeight / imageHeight`; coordinates already include the iframe offset. Do not assume device-pixel ratio. A cropped screenshot needs its corresponding offset. Refresh geometry after resizing and inspect a current frame after returning from the background. A zero-sized viewport or browser capture failure is not evidence of simulator input failure: inspect the browser panel once, then remeasure; do not start native keyboard diagnostics from that evidence alone.

WebMCP tap verifies the viewer's forwarding and App response, not trusted browser mouse hit-testing. Record which path was tested; do not claim user mouse verification from WebMCP alone. Human mouse operation is unchanged. Do not inject events through evaluate, inspect private viewer state or bypass the browser tool with direct input endpoints.

Use one safe target with observable feedback where available. A dispatch acknowledgment only confirms acceptance at that stage; a visible App response confirms end-to-end coordinate/target routing. An unchanged business result alone does not identify a broken transport: inspect the reported dispatch/geometry/focus evidence and separate an App defect from pipeline failure. For the pipeline check alone, do not try every control or input protocol. Continue only the business flows required by the task, preferably through the visible browser, reusing the pipeline-check actions. Apply the shared recovery rule; for iOS, use the native handoff when the pipeline cannot be qualified while retaining a valid current frame with its input limitation labeled. Other platforms may likewise retain a current visual preview with interaction unverified.

## Browser host focus

Validate input with the actual browser host in front, in the arrangement delivered to the user. For iOS, browser touch and software-key clicks do not require native device-window keyboard focus. Use [touch and software-keyboard recovery](../../ios-app-building/references/keyboard-and-touch-recovery.md) for an observed failure; native input evidence does not certify browser touch.

Do not scan PIDs or activate windows as a routine preview prerequisite. Only for an observed host-activation failure, when the client has no supported activation control, the identity-checked `native_window.py --pid <known-host-PID> --executable "<known-executable>"` is an optional one-shot diagnostic. Do not launch another host or repeat focus attempts.

## Rebuild and ownership

The helper's result is authoritative. Source edits require rebuilding and installing before the stream can display new behavior. iOS can reuse a session for the same owner, build path, bundle ID, device, selected Xcode developer directory, and unchanged/absent downloadable ZIP. Android may replace its same-owner session because the APK snapshot changed; test and deliver the returned URL. Neither matching bundle IDs nor an existing booted device grants ownership of another task's session.

An ownership rejection is not a rendering failure. Choose another suitable device or report the conflict; never omit preview flags as a way to install over the protected session. Avoid duplicate emulators and never stop another task's helper automatically.

Inspect this task's session with the following command; replace `status` with `stop` to explicitly stop it:

```bash
python3 "<preview-dir>/scripts/node_runtime.py" --run "<preview-dir>/scripts/preview.mjs" status --platform <ios-or-android> --device <task-device> --owner "<absolute-project-or-build-path>"
```

Direct `check`/`start` also require the same owner; `start` checks device liveness, not complete app verification. `--artifact` supplies a verified ZIP/APK. Forced replacement is only for explicitly authorized takeover or a confirmed old ownerless session.

Without an APK, Android native fallback only foregrounds an already visible, owned emulator window; it neither restarts a headless device nor claims to verify the current App. Supplying the verified APK retains the bounded restore-and-relaunch path after an owned headless transition.

Android reserves this project’s device independently of the browser session. A new device boot or observed disconnection expires the reservation. To retire your own native session without stopping the device, explicitly release it with `bash "<android-dir>/scripts/emulator-ensure.sh" --release --serial <task-device> --preview-owner "<project-root>"`; stopping a preview alone does not release a running native session.

## Page lifecycle

Closing the browser tab leaves the device and preview service running; inactivity does not expire the preview. WebMCP document/tool references belong to the current page registration, not a timed lease: reloading the page or replacing the viewer requires listing tools again. The browser call timeout limits an in-flight call, not preview lifetime. After backgrounding or computer sleep, inspect a current frame; if it remains frozen, reload the preview and inspect its connection status instead of rebuilding or rebooting by default. Keep delivered previews available until the user requests cleanup or this project's preview is replaced. After service exit or computer restart, revalidate the device/app and start a new preview; the plugin cannot rewrite historical links.

Devices and capture services consume resources even without an open page. Reuse task devices and sessions. Before explicit cleanup, identify the affected task and URL; stopping its service invalidates that link. Shut down the device only when device cleanup is intended, preserving projects and data. Preserve other tasks' sessions and delivered previews outside the cleanup scope.

The iOS page supports app launch, screenshots, hardware controls, and explicit recording to an H.264 `.mov`. A restart reboots the bound device and relaunches its installed app; it does not compile changed code. Switching devices does not migrate the app. Keep the local tokenized server private; do not forward it publicly.
