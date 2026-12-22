# iOS touch and software-keyboard recovery

Read only for an unresponsive click, hidden software keyboard, or stale frame observed during the [shared preview check](../../mobile-app-preview/SKILL.md).

- **Click has no effect:** inspect the current frame and [coordinate mapping](../../mobile-app-preview/references/operations.md#mirrored-ui-input). Correct an observed target/geometry mismatch; do not infer transport failure solely from an unchanged business result.
- **Field focused, full keyboard hidden:** finish any visible keyboard onboarding, then inspect the frame. If still hidden, open the [same task's native viewer](simulator-mirror.md). Select/raise the actual running device window for the verified UDID, checking the displayed App; opening Device Hub alone may leave another device selected. Inspect the current Keyboard menu and invoke its enabled **Toggle Software Keyboard** item. A disabled item, a menu for a stopped device, or a successful accessibility call is not a toggle result. Return to the browser and confirm full keys. Do not toggle an already visible keyboard. Keyboard Capture is a different setting; do not assume Cmd+K has the same meaning across viewers.
- **Stale picture:** inspect/reconnect the viewer before reusing coordinates; do not reboot the device to repair a frame stream.

Native window selection is needed for that native menu operation, not browser touch or software-key clicks. Preserve the App, UDID and Xcode; do not alter hardware-keyboard settings or restart guest input services. Follow the shared evidence-based recovery rule and retain working preview capabilities.
