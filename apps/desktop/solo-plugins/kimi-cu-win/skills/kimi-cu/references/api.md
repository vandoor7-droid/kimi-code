# KimiCU JavaScript API

Initialize in the plugin's `js` tool with `var { kimiCU } = await import("@kimi/cu")`.
All methods are asynchronous. Input methods resolve to `undefined`, not a
`clicked`/`success` object or application-state proof;
use `await`, then observe when verification is needed. This reference replaces
the legacy MCP tool descriptions; parameter names and scroll signs differ.

The `js` tool accepts an optional `title`: a short user-facing description
(1–80 characters, not whitespace-only), alongside `code` and `timeout_ms`.
It is for host display only, not JavaScript or proof that an action succeeded;
omitting it does not change execution. Rendering depends on the host.

## Windows and observation

| Method | Arguments / result |
| --- | --- |
| `open_panel()` | No arguments. Returns `{opened: true, runtime_version, administrator_mode_supported}`. `opened` acknowledges the panel request, not a permission change. If support is false, upgrade the runtime before using administrator mode; otherwise the user switches mode and approves UAC manually. |
| `list_apps()` | Returns `Array<{displayName: string, id: string, isRunning: boolean, windows: Window[]}>` for applications with enumerated windows; not an installed-app inventory. |
| `list_available_apps()` | No arguments. Returns `Array<{displayName: string, appId: string}>` from Windows StartApps, including apps without windows. Read-only; does not launch or activate anything. |
| `list_windows()` | Returns windows with `{app, id, title}`. Keep the returned object. |
| `get_window({id, app?})` | Resolve an observed numeric HWND to a window. |
| `launch_app({app})` | Known executable path/resolvable name, exact StartApps display name or returned `appId`. Returns no window; list windows afterward. |
| `activate_window({window})` | Bring an existing window forward; useful for minimized windows. |
| `get_window_state({window, include_screenshot?, include_text?})` | Returns `WindowState` below, without activation. Both flags default to `true` in KimiCU; set them explicitly to avoid unnecessary work. Both `false` is invalid. |

### Optional app discovery

`launch_app` does not require a prior catalog query. If a usable display name,
AppID or executable path/name is known, launch directly. When the identifier is
uncertain or name resolution fails, this optional query can help find it:

<!-- example: discover-app -->
```js
var availableApps = await kimiCU.list_available_apps();
var appMatches = availableApps.filter(a => /酷狗|kugou/i.test(a.displayName + " " + a.appId));
nodeRepl.write(appMatches);
```

Replace the search terms with the requested app. Inspect matches and choose the
intended entry; if several remain plausible, resolve the ambiguity rather than
silently taking the first. Pass that entry's `appId` as `launch_app`'s **`app`**
argument, then list windows and observe the newly available target:

```js
await kimiCU.launch_app({app: selectedApp.appId}); // selectedApp is a returned entry.
nodeRepl.write(await kimiCU.list_windows());
```

`appId` is an opaque Windows launch identifier, not a path or window ID. This
catalog shares the exact StartApps resolver used by `launch_app`; display names
can be duplicated, so prefer the returned ID. The catalog is not a complete
software inventory: portable/unregistered programs may be absent. No matches
does not prove an app is uninstalled; use a known executable path or ask for it.
A bare EXE name only works when directly resolvable (for example on PATH), not
merely because that file exists somewhere on disk. Enumeration errors are
reported as errors, not an empty successful list. Launch dispatch still does
not guarantee that an app is ready or that a window will appear immediately.

### Returned state

These types describe results, not extra APIs to import. A `?` field may be
absent; absence does not prove that the app has no focus/selection/document.

```ts
type Window = {app: string; id: number; title: string};
type AccessibilityState = {
  tree: string;                 // Formatted lines containing original [element_index] labels.
  focused_element?: string;    // Formatted "Focused:" line, not a nested node or an index.
  selected_elements?: string[]; // Formatted selected-element lines, not element objects.
  selected_text?: string;      // Reserved optional field; currently not populated by Windows.
  document_text?: string;      // Document text when the provider exposes it.
};
type Screenshot = {
  id: string; width: number; height: number; zIndex: number;
  url: "[provided as MCP image content]"; // Placeholder, not a path/data URL.
};
type WindowState = {
  window: Window;
  accessibility: AccessibilityState | null;
  screenshots: Screenshot[];   // [] when include_screenshot is false.
  coordinate_space: {
    kind: "screenshot_pixels"; origin: "top_left";
    image_width: number; image_height: number;
    window_rect: {left: number; top: number; right: number; bottom: number;
      width: number; height: number};
    input_revision: number;    // Input tick metadata, not a UIA/screenshot consistency proof.
  };
  accessibility_status?: {status: "timeout"; reason: "uia_provider_timeout";
    timeout_ms: number; retryable: boolean; next_step: string};
  window_candidates?: {
    items: Array<{id: number; app: string; title: string; relation: string}>;
    truncated: boolean;
  };
};
```

There are no `state.windows` or `state.summary` fields in code mode.
Window candidates are also emitted as a separate text hint, even if you filter
the AX text or do not print the returned state. They may be unrelated; select
the intended candidate explicitly with `get_window({id, app})`, then observe it.
No extra window is selected or screenshotted automatically. The hint contains
at most four candidates; use `list_windows()` if none matches or it is truncated.
Older runtimes may omit this optional field.
`accessibility` is `null` when text was not requested or
the UIA observation timed out; a timeout also supplies `accessibility_status`.
On normal success that status is absent, not `{status: "success"}`.

The `tree` is **one string**, not DOM nodes or a `children` hierarchy. Read it
directly, or use `.split("\n")` for filtering. Do not stringify the accessibility
object with `String(...)`: that produces `[object Object]`. `document_text` is
optional document content, not a replacement for the indexed tree.

### Observe and read

After `list_windows()` returned the desired window, keep that actual object as
`observedWindow`. If several candidates match, inspect their titles/IDs to select
the intended one rather than silently taking the first.

<!-- example: observe-window -->
```js
var state = await kimiCU.get_window_state({
  window: observedWindow, include_screenshot: true, include_text: true,
});
nodeRepl.write(state.accessibility?.tree ?? "No UIA text returned.");
nodeRepl.write({
  focused_element: state.accessibility?.focused_element ?? null,
  selected_elements: state.accessibility?.selected_elements ?? [],
  accessibility_status: state.accessibility_status ?? null,
  screenshots: state.screenshots,
}, "observation-context");
```

The screenshot is displayed automatically when the cell completes successfully.
Do not call `emitImage` on its placeholder URL or re-open/print image bytes.
For your own script-generated preview (not a CU screenshot), see `emitImage` in
[repl.md](repl.md). Text is not displayed merely by returning/assigning `state`:
use `nodeRepl.write`. For machine-readable JSON use `JSON.stringify` explicitly.

For only a screenshot, set `include_screenshot: true, include_text: false`.
For only UIA, set `include_screenshot: false, include_text: true`. A UIA timeout
does not invalidate a returned screenshot, but do not use old indexes until a
fresh UIA observation succeeds. If `next_step` mentions legacy `get_app_state`,
the equivalent here is `kimiCU.get_window_state`; do not invent that legacy method.
Screenshot and UIA data are not guaranteed to describe one atomic instant.

### Filter a retained observation

In the same or next cell, filter the stored text without another runtime call.
Replace these example search terms with terms relevant to the task:

<!-- example: filter-accessibility -->
```js
var lines = (state.accessibility?.tree ?? "").split("\n");
var matches = lines.filter(line => /按钮|编辑|画笔|button|edit|brush/i.test(line));
nodeRepl.write(matches.slice(0, 40).join("\n") || "No matching lines in this observation.");
```

Keep original lines and their `[index]` labels: the position in `matches` is
**not** `element_index`. Expand the filter/output when needed; no match does not
prove a control is absent. `focused_element` starts with `Focused:` and has no
actionable index; obtain an index from the tree, or use a grounded screenshot
coordinate. Filtering reuses a snapshot, not live state: refresh after UI changes.

## Targeting

Pass `window` returned by observation. Coordinates are **screenshot pixels**,
origin top-left of that window's screenshot, not desktop or CSS coordinates.
Pass `screenshotId: state.screenshots[0].id` with coordinate input. Preserve the
matching screenshot descriptor when fetching text only. Text-only observations
retain the last image's pixel scale while the window geometry is unchanged;
they return no new screenshot. Refresh after geometry
changes; do not rescale coordinates by guessing a DPI factor.

`click` accepts exactly one target shape:

```js
await kimiCU.click({window: state.window, element_index: observedIndex});
// OR: x/y chosen from the inspected screenshot.
await kimiCU.click({window: state.window,
  screenshotId: state.screenshots[0].id, x: observedX, y: observedY});
```

Optional click arguments: `mouse_button: "left" | "right" | "middle"`,
`click_count: 1 | 2 | 3`, `modifiers`, and `timing` below. Index clicks use real mouse input,
not UIA Invoke. Never mix an index with x/y.

An app's accessibility geometry can lag behind its visible layout. If an index
target conflicts with the screenshot, use a fresh screenshot to choose a
coordinate and verify the result instead of repeating the same index click.

For modified clicks or drags, pass `modifiers: ["Control"]`, `["Shift"]`,
`["Alt"]` or a combination of up to three names; aliases such as `Ctrl` and
`Control_L` are accepted. Keys are held for that action; cleanup is attempted
on success or failure, and cleanup errors are reported. A requested key already held is
rejected. Do not use a separate `press_key` call to hold a modifier across
actions. Older runtimes reject this feature; omit `modifiers` for ordinary input.

## Text and keys

`type_text({window, text})` pastes into **current focus**. It accepts no index,
coordinates, `clear` or `submit`. Click the intended input and confirm focus
when needed; use key presses for selection and submission. For example, once
the intended editable input is verified focused:

```js
await kimiCU.press_key({window: state.window, key: "Control_L+a"});
await kimiCU.type_text({window: state.window, text: "replacement text"});
// Observe the visible result before submitting, if submission is requested.
```

`press_key({window, key})` uses singular **`key`**, not legacy `keys`.
Supported forms include `Enter`, `Escape`, `Tab`, `Backspace`, `Delete`,
`Control_L+a`, `Control_L+v`, `Shift_L+Tab`, `F5`, `PageDown`, `Insert`, and
`Left/Right/Up/Down` (also `ArrowLeft/ArrowRight/ArrowUp/ArrowDown`).
Named punctuation: `equal`, `minus`, `comma`, `period`, `semicolon`, `slash`,
`backslash`, `grave`, `bracketleft`, `bracketright`, `apostrophe`.
These are physical keyboard keys; Shift is not implicit. `Shift_L+equal` is `+`
on a US keyboard; `plus`/`KP_Add` is keypad plus. A literal `+` separates a chord.

Text remains on the clipboard. A resolved paste does not guarantee matching
text, correct focus or successful submission; inspect before retrying.

For a native path control that combines an editor with clickable breadcrumb
segments (for example, File Explorer's address bar), prefer
`perform_secondary_action({window, element_index, action: "focus"})` on the
observed editor for text entry, then `type_text`. Click a breadcrumb segment
to navigate it. If focusing fails, observe again before typing.

## Scroll, drag and native controls

| Method | Arguments |
| --- | --- |
| `scroll` | `{window, screenshotId?, x, y, scrollX, scrollY}` |
| `drag` | `{window, screenshotId?, from_x, from_y, to_x, to_y, timing?, modifiers?}` |
| `drag_path` | `{window, screenshotId?, points: [[x,y], ...], timing?, modifiers?}` |
| `set_value` | `{window, element_index, value}`; `value` is a string. |
| `perform_secondary_action` | `{window, element_index, action}` |

Scroll at the observed x/y location. **`scrollY > 0` goes down, `< 0` goes up;
`scrollX > 0` goes right.** Supply both scroll components (zero for the unused
axis). Values are runtime wheel units, not a promise of exact content pixels.
Do not copy the old MCP `dy` sign, which was the opposite.

`drag` is one straight drag with ten interpolated moves; there is no `steps`
argument in this facade. `drag_path` is one continuous left-button gesture,
not a batch of gestures. It accepts 2–1024 integer point pairs, with at least
two distinct points; a closed path is valid. Each consecutive point is one
move without extra interpolation. Use `click` for a tap; do not encode a tap
as a one-point or identical-point path. A series of strokes is a sequential
loop of awaited calls, not `drag_paths` or an array of gestures.

`set_value` requires a real writable UIA Value/RangeValue control.
`perform_secondary_action` supports `focus` for keyboard focus, and native patterns such as `invoke`, `toggle`,
`expand`, `collapse`, `select`, `scroll_into_view`; it is not a generic fallback
for clicking a web view. For Chromium combo boxes whose option click has no
effect, focus the control, use arrow/Home/End keys and Enter, then verify.

`toggle` requires TogglePattern and checks its before/after checked state. If
the provider acknowledges the action without a confirmed state change, the call
reports an unconfirmed outcome, not proof that nothing happened. Re-observe
before retrying; if unchanged, click the visible checkbox itself. It does not
silently fall back to Invoke or repeat Toggle. Some Qt tree rows expose a Toggle
pattern that selects a row without changing its check mark.

### Optional input timing

These intervals pace input, not operation deadlines or total-call guarantees.
Use defaults until the particular app/workflow justifies a tested override.

| Field (ms) | Click default | Drag/path default | Accepted range |
| --- | ---: | ---: | --- |
| `move_settle_ms` | 40 | 0 | 0–1000 |
| `press_ms` | 25 | 12 | 0–1000 |
| `step_ms` | not accepted | 8 | 0–100 |
| `after_ms` | 60 | 12 | 0–1000 |

Waits occur after moving to the start, after mouse-down, after each following
move, and after mouse-up respectively. `0` skips that wait; it does not promise
zero latency or prove that the application can process the stream. Drag moves
disable Windows mouse-message coalescing, which does not guarantee that every
application renders every point. Verify actual output when tuning timing.


## Permission failures and the panel

Failed window operations may append `permission_context`: runtime version,
CU/target/foreground process integrity, elevation, UIAccess and input desktop.
`query_error` means unknown, not permission denied; a higher target integrity is
supporting evidence, not proof that permissions caused the original failure.
The original operation error remains authoritative. UAC/secure desktop still
requires the user's action even with an administrator Agent.

On older runtimes, window-operation failures without a specific Agent error code
also retain the original error and append the runtime version and upgrade guidance.
This uses the existing cell check, not another RPC or permission query. The hint
explains that the CU runtime may lack the required permissions: call `open_panel()`
to guide the user to upgrade and then enable administrator mode in the updated CU
panel and confirm UAC. Wait for the user to confirm completion before continuing;
do not retry the failed input meanwhile.

If the evidence warrants administrator mode, explain it and call
`await kimiCU.open_panel()` and inspect its result. The plugin uses the connected
Agent's version from the existing cell check, without an extra RPC. Administrator
mode is supported starting with runtime `0.3.10-1` (including stable `0.3.10`).
If `administrator_mode_supported` is false, explain that the panel has opened but
the reported `runtime_version` lacks the switch and needs a runtime upgrade;
ordinary CU operations remain available. Only when true should the user click
the switch and handle UAC manually.
Cancellation leaves the original Agent running. A successful switch restarts
only the CU Agent/panel; finish the cell, wait for the user, then list and observe
windows in a new cell before continuing. Do not automatically replay failed
inputs. Administrator mode lasts for the current Agent process; it is not a
persistent auto-elevation setting.
