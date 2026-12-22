---
name: kimi-cu
description: Operate real Windows desktop apps through KimiCU JavaScript cells. Use for observing windows and screenshots, clicking, typing, scrolling, or dragging in desktop GUIs.
---

# KimiCU for Windows — code mode

Use this plugin's **`js`** MCP tool to run JavaScript against `@kimi/cu`.
Use `js_reset` to reset state, and `js_add_node_module_dir` to register additional
package directories (see `references/repl.md`). This is not the legacy 13-tool MCP interface:
do not call `get_app_state`, use `snapshot_id` arguments, or invent a `sky` object.
The host may prefix tool names; select `js` belonging to this KimiCU plugin.

## Start here

Before the first operation, read [references/api.md](references/api.md) completely.
It is the callable API contract, including return types, target selection, screenshot output,
focus-only typing and scroll direction. Read [references/repl.md](references/repl.md)
when writing loops/reusable scripts or recovering from a failed cell.
Paths are relative to this Skill file; read them with the host's file-reading tool.

Call `js` with this code to initialize and discover windows:

```js
var { kimiCU } = await import("@kimi/cu");
nodeRepl.write(await kimiCU.list_windows());
```

`kimiCU` persists across cells. After `js_reset`, run the initialization again.
The launcher configures the package search path, trusted service and native Pipe.
Do not search developer directories, install an npm package, configure a Pipe,
or start another MCP to make the import work. A startup/import failure is an
incomplete or incompatible package, not a reason to switch input backends.

## Observe and act

Launch directly when a usable display name, AppID or executable path/name is
already known; no discovery call is required. `list_available_apps()` is optional
when the identifier is uncertain or name resolution fails. Filter its returned
`{displayName, appId}` entries in JS and use the selected ID; see `references/api.md`.
`list_apps()` only lists apps with windows, not all registered launch targets.

1. Select one returned window; observe it with `get_window_state`. Screenshots
   are emitted as tool images automatically. Accessibility is an object (or
   `null`); its `.tree` is formatted text, not an array or nested node tree.
   Use the read/filter examples in `references/api.md` to print relevant text;
   keep the full result in JavaScript for subsequent filtering.
2. Ground targets in that observation: a fresh `element_index`, or screenshot
   pixels with its `screenshotId`. UIA bounds can be wrong or missing in web and
   custom controls; use the actual screenshot when the two disagree. Entries
   marked `offscreen=true` remain readable for observation but cannot be clicked
   by index; expand or scroll them into view and observe the window again.
   Index clicks are also rejected when visibility cannot be confirmed; observe
   the window again before clicking by index.
3. Use sequential `await` for related inputs on a stable target. Do not use
   `Promise.all` for mouse/keyboard operations. Do not re-observe mechanically
   after every primitive; observe at meaningful state changes or uncertainty.
4. Navigation, dialogs, moving/resizing windows, refreshed lists and scrolling
   invalidate assumptions about old targets. Re-observe before choosing new
   targets. A window-candidate hint is independent of printed AX text. Select a
   matching candidate with `get_window({id, app})` and observe it; use
   `list_windows()` when the hint is absent or insufficient. The old handle does
   not automatically follow a dialog.
5. An input call returning successfully means **dispatch**, not that the app
   accepted the action. Verify important results. If an input errors, inspect
   before retrying: it may already have happened.

`type_text` does not focus, clear or submit. Establish the intended focus first;
when focus is uncertain, observe it before typing. Keep the distinction between
changing focus and typing into an already verified focus. Text overwrites the
system clipboard and remains there.

## Long and repeatable tasks

Keep reusable logic and progress in the persistent JavaScript session. Once a
layout is calibrated, execute a bounded sequential batch, then report compact
progress. A fixed drawing/replay does not need another API lookup or screenshot
between every stroke. Inspect after changing tools, dialogs, layout or when the
result is uncertain. Choose batch size to fit the cell timeout; unawaited work
does not continue reliably after the cell ends. Do not treat every cell as a
fresh setup or silently replay a partially completed batch.

## Recovery and boundaries

- If a window-operation error says the old runtime lacks permission diagnostics
  and administrator mode, explain that the CU runtime may lack the required
  permissions. Call `open_panel()` and guide the user to upgrade and then enable
  administrator mode in the updated CU panel and confirm UAC. Wait for the user
  to confirm completion before continuing; do not retry the failed input meanwhile.

- On a failure with `permission_context`, compare actual process permissions;
  missing information or a zero Win32 error code does not prove a permission
  block. When elevation is warranted, explain the evidence and use
  `open_panel()` and inspect `administrator_mode_supported`. When false, explain
  that the reported `runtime_version` needs a runtime upgrade for administrator
  mode; do not ask the user to find a switch that is absent. Ordinary CU remains
  usable. When true, let the user manually switch mode and approve UAC. Do not
  operate the switch or UAC yourself. After restart, use a new cell to observe
  again; never replay the failed operation automatically.

- Desktop/taskbar shells (`Progman`, `WorkerW`, `Shell_TrayWnd`, and
  `Shell_SecondaryTrayWnd` owned by Explorer) are excluded from discovery and
  cannot be observed or operated through direct handles. Use a regular app
  window; ordinary File Explorer windows remain supported.
- Do not send input to protected terminal windows (Command Prompt, PowerShell,
  Windows Terminal or OpenCode), or use Windows/Meta/Super/Command key chords.
  The runtime rejects these inputs; do not retry them through another target.
- The desktop must be unlocked and interactive. On a locked/secure desktop or
  disconnected remote session, ask the user to unlock/reconnect; do not retry
  input in a loop or attempt to unlock it yourself.
- `computer_use_busy` means another session owns real input. Stop issuing input
  and use the returned owner/requester PIDs and snapshotted process names (when
  available; they may be null if the client PID cannot be determined) plus
  `recovery_hint`: check the other process's active CU task, or let an active
  cell in the same process finish. Read-only observation may still work. Busy
  is not a permission issue; do not call `open_panel()` or enable administrator
  mode for busy alone. Do not bypass the lease, kill another session, or keep
  replaying input when busy persists.
- For an obscured target, inspect the reported blocking window. Move/close it
  only within the user's authorization, then re-observe and retry.
- For a minimized target, `activate_window({window})`, then observe once more.
  Ordinary input activates its target automatically; repeated activation can
  disturb focus/popups. Observation alone does not activate a window.
- The runtime handles input/overlay cleanup at each cell boundary. There is no
  public `turn_ended` method in this facade. Physical Escape can interrupt input.
- Do not import Node built-ins or use shell/OS automation to bypass KimiCU.
  Do not infer authorization for sending, deleting or other external actions
  from permission to inspect a window.
