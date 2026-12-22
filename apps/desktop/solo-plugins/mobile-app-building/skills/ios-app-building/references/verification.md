# Running and evidence

Use the platform scripts to inspect available runtimes and select this task's device; confirm its UDID before running. Reusing an existing device is fine when it belongs to this task, but never automatically occupy the only/first Booted device. Device allocation, boot, install, and launch remain with the ownership-aware platform workflow; do not replace them with raw lifecycle commands.

Start the supported browser preview after build/install/launch, before functional acceptance. Prefer testing through the visible browser; native CLI/logs support diagnosis and remaining checks when browser tools are unavailable or inadequate. Use the separate stages below for bounded tool calls. The combined `xcode-build.sh --run --udid <task-UDID> --boot` also starts browser preview by default; use `--no-browser-preview` only for native fallback or requested native-only work, since it requests a native window rather than headless mode. Browser limits do not block artifact delivery.

```bash
python3 "<skill-dir>/scripts/simulator.py" --app "<this-build.app>" --udid <UDID>
# plan does not install or boot; --boot is allowed only for an explicitly selected shut-down device
python3 "<skill-dir>/scripts/simulator.py" --app "<this-build.app>" --udid <UDID> --boot --run --screenshot "<new-path.png>"
```

The script checks plist and Mach-O platforms, requires an explicit device, sets timeouts for commands, and stops on boot/install/launch failure. Launch uses terminate-running-process so a pre-install stale process never keeps running; after install it compares the container executable's SHA-256. A JSON file next to the screenshot records the artifact, UDID, commands, and unverified items; paths never overwrite old evidence. Do not judge a black screen by PNG size — look at the content yourself.

Native CLI supplements browser-visible testing with inspection/debugging and provides fallback interaction. It is not a prerequisite acceptance pass before preview startup. Use the [on-demand iOS CLI](toolchain-setup.md#on-demand-ios-tools) with the actual project/workspace and task UDID. Take a fresh `snapshot-ui`, identify the intended control, and use its returned `elementRef` with the current tool schema; refresh targets after layout changes. Without a touch tool, use the project's UI tests; a screenshot or source review is not a passed tap.

For required business text input, tap the intended field first. A `type_text` target or `replaceExisting` argument does not establish that focus moved or existing text was replaced: verify the resulting value in the intended field. For inaccurate entry, inspect the target, focus, selection and current input method before choosing a supported correction; do not repeat typing into an uncertain target. Read [native Unicode input](native-unicode-input.md) only when required characters exceed the available input tool's capability. The preview pipeline check does not require an exact-text fixture.

Reuse the tool's current UI snapshot and target references while valid. Refresh when missing, stale, or insufficient. Batch stable consecutive actions; observe after navigation, keyboard/dialog/layout changes and at the outcome. Stop a batch on failure. This does not require a separate screenshot before and after every keystroke or tool call.

Actually view the image before judging layout or visible text. Use `ui-automation screenshot --return-format path`; open the returned image path with an available image-reading tool. CLI text or a returned path is not visual evidence. Save extra evidence only when required for delivery or a specific regression. An accessibility label can exist while its visible text is hidden. If image inspection is unavailable, disclose the visual verification gap.

Keep verification scope proportionate to the change: choose relevant checks from navigation, input persistence, permissions or cancellation; this is not a checklist to exhaust for every App. Reuse successful build/install receipts and functional checks; do not repeat native and browser business flows. Evidence distinguishes build, install, launch, visual, interaction, and physical-device results — never merge them into a single "level". Simulator hardware behavior/performance does not extrapolate to physical devices.

Shut down or delete only devices this task created and finished using. Never erase the user's simulators, reset all runtimes, use unscoped pkill, or permanently modify xcode-select for troubleshooting.

When an expected response is absent, inspect the current target and relevant logs, following the shared preview recovery rule. When a tool cannot deliver required input, disclose that verification gap.

For failed accessibility or text input, use [native interaction recovery](toolchain-setup.md#native-interaction-recovery); do not treat a healthy screenshot or dispatch acknowledgment as proof of working input.

## Native window policy

Run the simulator and native CLI checks without opening or foregrounding Simulator/Device Hub by default. This does not hide or close windows the user already opened. A native input error alone does not authorize changing window focus; inspect the tool result and current target first.

Open/select the same task's native window only for browser fallback (unavailable browser capability or failed preview qualification), an explicit user request, or a confirmed hidden software keyboard requiring its native menu. For the temporary keyboard repair, return to the browser afterward and verify the full keyboard there. Native CLI touch/snapshots and browser touch do not routinely require native window focus.

Use `preview-running.py --app "<this-build.app>" --udid <UDID> --native` for these cases; confirm the actual visible device before interacting. Opening the App on the simulated phone is different from foregrounding the macOS viewer.

## Bounded caller stages

When the execution tool caps a call at 300 seconds, keep compile, native boot/install/capture and optional browser startup in separate calls. First-boot data migration belongs to the native runtime, not browser diagnosis. Reuse a compatible device already assigned to this project for iterations; do not create another device merely because its first boot was slow.

1. Build with `xcode-build.sh "<project>"`, retaining the exact `BUILD_OK` app path.
2. Verify that app with `simulator.py --app "<built.app>" --udid <task-UDID> --boot --run --screenshot "<existing-evidence-directory>/new-screen.png" --preview-owner "<project>"`. This stage does not prepare a browser or open its native viewer. Its receipt proves installation/launch, not App functionality.
3. After launch and browser capability discovery, run `preview-running.py --app "<built.app>" --udid <task-UDID> --browser --preview-owner "<project>" --timeout 60`; add `--export-dir "<project>/artifacts"` only when exporting the requested ZIP. Startup is bounded to 60 seconds, and a setup failure requests the same native viewer. A setup-busy condition does not authorize parallel npm installers. Without a supported browser interaction path, use the [native handoff](../../mobile-app-preview/references/recovery.md#ios-fallback-handoff).
4. Inspect the current browser frame, verify an observable browser click and full software keyboard for text-entry Apps, then continue required functional tests through that browser. Reuse actions and passed evidence. If browser testing is blocked without a supported correction, bind native CLI to the same UDID and complete only remaining checks through the native fallback. Fix actual App defects and repeat affected tests after rebuilding; a tool failure alone is not an App defect.

Read the actual stage log on failure. Do not rebuild the same app or reclassify a cold native boot as a broken browser. Use a fresh screenshot/receipt path for a supported native retry.
