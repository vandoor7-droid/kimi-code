---
name: mobile-app-preview
description: Qualify and deliver mobile browser previews, with shared capability, interaction and recovery rules for iOS, Android and WeChat mirrors.
---

# Mobile preview protocol

Missing prerequisites defer dependent stages; continue source work. Before preview or setup, follow [environment checks](references/environment-checks.md). A ready environment is not a verified preview; build-only and refresh-only requests do not require one.

## Select the available path

Before starting a mirror, inspect the tools available in this session and the platform environment receipt. A browser path needs a supported live-page tool with image inspection; automated clicking additionally needs a documented input action. Read that tool's instructions only if it is available. A static HTML fetch is not a live preview.

For iOS, start the supported browser preview after build/install/launch and before functional acceptance, so the user can watch testing. Prefer browser interaction for required checks; native CLI/logs assist diagnosis or provide fallback when browser testing is unavailable or blocked. Follow the [native window policy](../ios-app-building/references/verification.md#native-window-policy). Other platforms use their platform flow; when browser capability is unavailable, use `--no-browser-preview` on the run/open entry point and the native viewer. Do not install preview dependencies or switch windows just to discover that no browser tool exists. Build-only tasks skip preview entirely. Browser startup may download pinned dependencies; its failure must preserve the native build/result. WeChat additionally requires its [qualified IDE profile](../wechat-miniprogram-building/references/browser-preview.md#current-gate).

## Qualify the preview

1. Bind the verified build, exact task device/project and current session. Inspect a current App frame in the browser; a ready receipt alone is insufficient. Use [operations](references/operations.md) for iOS/Android startup and input, or the WeChat guide for its mirror.
2. Perform a safe click with an observable response in the App. For text-entry iOS/Android Apps, click an existing field and confirm the **full software keyboard** appears; this can satisfy the click check too. A caret or suggestion bar is insufficient. For a hidden keyboard, read the matching [iOS recovery](../ios-app-building/references/keyboard-and-touch-recovery.md) or [Android keyboard guidance](../android-app-building/references/device-setup.md#software-keyboard) only if needed. WeChat's desktop mirror has no phone-keyboard requirement. If no safe target or supported input action exists, mark interaction unverified; for iOS, follow the native handoff below.
3. Report the route actually tested and its observed capabilities. Text entry/readback and saving belong to required App acceptance, not extra preview checks. Host keyboard forwarding is not a routine requirement. For iOS, continue required functional tests through the browser after this initial check, reusing those actions. Do not repeat passed business flows when switching between browser and native tools. Native CLI can inspect the result of a browser click, but cannot substitute for sending that click through the browser.

Use the tool's returned images and script receipts directly; do not copy/stat/reopen an already visible screenshot merely to establish evidence. Refresh targets after navigation, dialogs or geometry changes. Recheck only the affected stage when the build, device or session changes; returning to an unchanged preview needs a current frame, not a new acceptance tour.

Complete delivery once the requested behavior and relevant preview checks pass. Fix observed defects, but defer optional polish and feature expansion instead of starting another build/verification cycle. Report untested features accurately; adding a feature does not itself require a full acceptance tour.

## Diagnose without looping

For the same failure, do not repeat an action without new evidence or a relevant changed condition. Correct an identified cause, then check the affected result. If it persists without a new lead, stop that recovery path, retain working capabilities and report the gap. Script deadlines and one-use receipts remain enforced; switching tools must not bypass them. See [failure recovery](references/recovery.md) for native fallback.

Keep App defects separate from tool failures. Do not rebuild unchanged code, restart devices, invent input bridges or change App behavior to manufacture a preview pass. An acknowledgment is not an App response; an absent response alone does not locate the failure.

## Deliver and preserve

For iOS, require a current, correctly bound App frame before delivering a browser preview. If the preview check or required browser interaction fails without a supported correction, or browser automation is unavailable, use the [native handoff](references/recovery.md#ios-fallback-handoff) for remaining checks without discarding a working preview; label the specific input gap. A `rejected` result includes a reason and sends no input; it is not evidence of an App failure or, by itself, a reason to close the page or stop the mirror. WebMCP being unavailable is not itself a broken viewer: use another documented atomic browser click if available. Respect disabled automation permissions; native tools are not a workaround for a user request to stop all automated control. Both iOS and Android may retain a current visual preview with input limitations labeled; omit an unsafe/wrong-target or unavailable-frame link. Native activation is for an actual fallback or required native control; verify its target before interaction. Do not repeatedly steal focus.

Pair the current URL and artifact using [delivery formatting](references/artifact-delivery.md). Preserve other tasks' devices and previews the user deliberately closed. Keep delivered sessions available until scoped cleanup/replacement; see [lifecycle](references/operations.md#page-lifecycle). Preview failure does not block current source/build delivery.
