---
name: ios-app-building
description: 开发、修改、构建和验证原生 iOS/iPadOS App（Swift、SwiftUI、Xcode）；用于用户明确选择 iOS 或已有 iOS 工程的任务。
---

# iOS app building

Use this skill when iOS is explicit or established by the project; clarify an ambiguous platform. Preserve the project, targets, signing and user changes. For UI work, load `app-ui-theme`.

`<skill-dir>` is this installed directory. Quote absolute paths; shell state does not persist across calls.

## Build, run, deliver

1. Generate or update the native source. Before attempting a build, use [environment checks](../mobile-app-preview/references/environment-checks.md#check) with `ios --purpose build`. Missing dependencies defer dependent build/preview stages; continue source work. Read [native development](references/native-development.md), [minimal project](references/minimal-xcode-project.md) for a new project, or [toolchain](references/toolchain-setup.md) for a setup error as needed.
2. Before runtime validation, read [preview capability and acceptance](../mobile-app-preview/SKILL.md). Build and run on a task-owned simulator, then open the supported browser preview so the user can watch testing. With a 300-second caller, use the separate [build, launch and preview stages](references/verification.md#bounded-caller-stages); these stages do not require native functional acceptance first. Keep the same verified build and UDID. Do not open or foreground Simulator/Device Hub by default; follow the [native window policy](references/verification.md#native-window-policy).
3. Prefer browser interaction for required App acceptance. First inspect the current App frame and an observable browser click; for text-entry Apps, confirm the full software keyboard appears. Reuse these actions in representative functional tests chosen from requirements and risks, rather than running a second preview/business tour. Use the [on-demand iOS CLI](references/toolchain-setup.md#on-demand-ios-tools)/logs for supporting diagnosis or [fallback](../mobile-app-preview/references/recovery.md#ios-fallback-handoff) when the browser route is unavailable or cannot perform a required check. Bind native CLI to the verified UDID and continue only the remaining checks; distinguish browser and native evidence. Apply [keyboard and touch recovery](references/keyboard-and-touch-recovery.md) only to observed failures. Do not loop through input workarounds or expand acceptance to every added feature.
4. Before delivery, [associate files with the environment report](../mobile-app-preview/references/environment-checks.md#deliver-artifacts). Deliver source and a Markdown link to the `.xcodeproj`/`.xcworkspace`. When preview is available, follow [artifact link formatting](../mobile-app-preview/references/artifact-delivery.md). Report verified capabilities and remaining gaps. Export a simulator ZIP only when requested; it is not an iPhone IPA. Read [delivery](references/delivery-contract.md) for installation details.

Missing simulator runtime does not block a generic simulator build with an installed SDK. Missing Xcode prevents local compilation; explain the limitation without claiming a tested App. Preview failure does not block current source/build delivery.

Read [SwiftUI](references/swiftui-development.md), [distribution](references/distribution.md) or [specialties](references/advanced-workflows.md) only for that task.

For setup or manual-install acknowledgements, follow [configure and resume](../mobile-app-preview/references/environment-checks.md#configure-and-resume).
