---
name: ios-app-intents
description: Add App Intents / Shortcuts, Siri, Spotlight, widgets, and Control Center action integrations to an iOS app. Not for general feature development, builds, or ordinary crash diagnosis (use ios-app-building); memory and performance symptoms use ios-debug.
---

# App Intents and system surface integration

Start from actions, not screens: choose the high-value actions the user needs first, design a narrow entity surface, then decide between completing in place vs opening the app, and finish with discoverability. Source compiling is not proof that Shortcuts/Siri integration works.

## Read by task

| Task | Entry point |
|---|---|
| Design and decisions | [first-pass-checklist.md](../ios-app-building/references/app-intents/first-pass-checklist.md): action selection, narrow AppEntity/AppEntityQuery surface, openAppWhenRun trade-offs |
| Code templates | [code-templates.md](../ios-app-building/references/app-intents/code-templates.md): AppIntent / AppEntity / AppShortcutsProvider skeletons |
| Example patterns | [example-patterns.md](../ios-app-building/references/app-intents/example-patterns.md): complete-in-place vs open-app dual variants |
| System surface selection | [system-surfaces.md](../ios-app-building/references/app-intents/system-surfaces.md): what to expose on Shortcuts/Siri/Spotlight/widgets/Control Center |

## Discipline

- Verify in two layers: build passes (provable with xcodebuild) + the App routes to the expected place when the intent fires (requires simulator/device verification; never claim integration from compilation alone).
- System APIs change across releases; check availability against the current deployment target and provide fallbacks for older systems; never use unconfirmed new APIs blindly.
- After integrating, verify with ios-app-building's build-install-launch-screenshot rules on the simulator; clearly label Shortcuts-triggered paths that were not automated.
