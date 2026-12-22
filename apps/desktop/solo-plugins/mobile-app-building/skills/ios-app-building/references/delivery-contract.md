# Delivery contract

Cover the following as the task requires; fill values from this run's evidence, and write "unknown" when unknown.

```text
Artifact type: iOS Simulator / iOS device (on-device .app/IPA) / macOS / source only
Product version: CFBundleShortVersionString (also report the CFBundleVersion build number; internal iteration names like V8 noted separately)
Bundle ID: (as measured by inspect_app.py — never guessed)
File location: absolute path in a stable directory
How to open: the command or user action actually tested (for a simulator .app, give install/launch for the matching UDID; for a device build, give sideloading/signing steps)
Verification: build / install & launch / visual review / key interactions / physical device — give evidence per item or "not verified + reason"; they do not substitute for each other
Still unfinished: gaps directly relevant to the user's goal
```

## Honest layering of key-interaction verification

- **A screenshot file's existence, PNG size, or a launch PID proves nothing about the page or action** — confirm visually with the host's available image tools.
- Without a touch-injection tool, distinguish three kinds of verification honestly: forced posture (launch-argument/deep-link driven), exercised logic path (the same insert/delete code path as the button ran in the real process), and real gestures (if not done, write plainly "the gesture itself was not automated; bindings confirmed by code review").
- Simulator results do not extrapolate to device performance; a simulator .app is not device delivery.

## Artifact and log discipline

- Locate artifact paths with `TARGET_BUILD_DIR / FULL_PRODUCT_NAME` from `xcodebuild -showBuildSettings -json`, and measure the Bundle ID with `inspect_app.py` — never guess app/directory names.
- Keep complete stdout/stderr and exit codes for build diagnostics (`tee` into build.log); summaries point at the error location — do not filter down to just the last lines.
- A simulator .app can neither be double-clicked nor installed directly on an iPhone; never rename/zip a simulator directory to impersonate an IPA. A device .app/IPA's plist does not prove provisioning/certificate/target-device match — check the actual signature and install result.
- When testing ends, clean up only this task's processes and devices; keep the user's session while they are still trying things out.

Optional cloud preview: `bash "<skill-dir>/scripts/appetize-upload.sh" "<simulator-zip-path>" [note]` (the ZIP root contains the simulator `.app`). Upload when the task requires it and an authorized token exists; the default is authenticated — set APPETIZE_RUN_PERMISSION=public only for an explicitly public share. A returned upload link does not mean the cloud run passed.
