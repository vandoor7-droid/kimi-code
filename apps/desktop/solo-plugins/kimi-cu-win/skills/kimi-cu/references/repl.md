# Persistent cells and reusable scripts

Use the plugin's `js` tool with `{code: "...", timeout_ms?: number}`. The default
timeout is 30,000 ms; the current runtime allows at most 600,000 ms. Set a larger
timeout deliberately for a bounded long task; do not use it to hide a stuck app.
The Kimi Code plugin declares a separate 660,000 ms MCP request budget so the
host does not cancel a valid long cell at its default 60 seconds. This does not
change the cell default. Other hosts must configure their own outer MCP budget.

## State and output

- Use `await import("@kimi/cu")`. Top-level static `import` is rejected.
- Top-level bindings, functions and objects persist between cells. Prefer
  `var` for handles/progress you intend to redefine. Keep helpers in the session
  instead of copying or rediscovering the API on every iteration.
- `nodeRepl.write(value, itemId?)` formats a value as text (object inspection,
  not JSON serialization). Successive writes append without a newline; use `\n`
  or `console.log` for lines. The optional second argument is a non-empty string
  identifying an independent text item; writes with the same ID append to that
  item. It is not a second value. For machine-readable JSON, explicitly write
  `JSON.stringify(value)`. Bare expressions and
  `export default` are silent. Screenshot-producing CU calls already emit images
  automatically; do not emit their placeholder screenshot URLs a second time.
- `await nodeRepl.emitImage(image)` displays a script preview without CU RPC.
  Accepts encoded image bytes (Uint8Array/ArrayBuffer/views), `{bytes, mimeType}`,
  a base64 image data URL, or a `file:///D:/.../preview.png` string. Byte/file input
  without explicit MIME must be PNG/JPEG/WebP. Raw filesystem paths and HTTP URLs
  are not supported. Promise inputs are accepted. Images return at cell completion,
  not as live streaming frames; a failed cell discards its output under the existing
  contract. Always await emission and use bounded cells to inspect intermediate work.
- `emitImage` does not save files. A file URL reads an existing image using the
  runtime process's file permissions, independently of module-import roots; it is
  a dedicated read capability, not general `fs`. Use the host's file/shell tools to
  save generated plans/previews. Do not claim an in-memory emitted image was saved.
- `nodeRepl.emitAudio(dataUrl)` is available only if the launcher environment has
  `KIMI_NODE_REPL_ENABLE_AUDIO=1`; otherwise the method is absent in both workers.
  It accepts a base64 audio data URL or a Promise for one. Await it like images.
- `nodeRepl.cwd`, `homeDir`, `tmpDir` and `env` are read-only startup properties,
  not filesystem APIs. `cwd` is the configured task directory (or bundled public
  root when no workspace is set); `tmpDir` is the process's OS temporary directory.
  The model's `env` is a frozen snapshot containing only variable names explicitly
  listed in startup `KIMI_NODE_REPL_UNTRUSTED_ENV_ALLOWLIST` (comma separated),
  empty by default. Do not use this allowlist to expose secrets.
- `nodeRepl.requestMeta` is frozen metadata from the current request, or `null`
  when no execution context exists. Metadata availability alone does not authorize
  output from a finished cell; late effects remain rejected.
- The kernel does not expose Node built-ins, arbitrary filesystem access or
  process execution. Imports are limited to bundled public modules, explicitly
  registered package directories (below), and the task directory configured with
  `KIMI_NODE_REPL_WORKSPACE` before
  starting the host/MCP. Kimi Code does not supply the task directory automatically.
  Without that setting, local task scripts are unavailable unless in a registered
  package directory. Do not copy task files into the installed KimiCU plugin to
  bypass this; use the directory tool for your package or report missing configuration.
  Use the host's file/shell tools to prepare scripts and plans, not a kernel fs import.
- Do not access internal previous-state modules or trusted-service files.
  Use only the documented `kimiCU` methods, not low-level Pipe/RPC internals.

## Additional package directories

Call this plugin's `js_add_node_module_dir` tool with
`{path: "D:\\actual-plugin-directory\\node_modules"}` before importing a helper
package. This is an MCP tool call, not a `nodeRepl` or `kimiCU` JavaScript method.
Use the actual path obtained from the host's files/Skill location, not this example.
The directory must already exist, be absolute and be named `node_modules`.

For example, a plugin can ship `node_modules/@kimi/klecks-replay/package.json`
and its ESM entry. After registering its `node_modules` directory:

```js
var { createReplay } = await import('@kimi/klecks-replay');
```

The tool returns `true` for a new directory and `false` for a duplicate. It does
not clear bindings or package caches, change `nodeRepl.cwd`, install packages or
add trusted services. Registration lasts for this MCP process, including across
`js_reset`; after restarting the MCP, register it again. Calls made during an
active cell are applied after the cell completes, before later queued cells.
Existing configured roots, including bundled `@kimi/cu`, keep search priority;
new roots are appended. Previously loaded packages remain cached until reset.

Use ESM `.js`/`.mjs` helpers that work with the existing kernel capabilities;
this tool does not add CommonJS, Node built-ins or unrestricted file access.
Transitive imports and directory junctions still undergo the real-path root
check. An added directory does not expose its parent or sibling directories.

## Sequential batches

Use normal JavaScript functions/loops with sequential `await`. A reusable
operation may retain an array of grounded actions and a progress cursor:

```js
var progress = {next: 0, attempted: null};
async function runChunk(actions, count) {
  const end = Math.min(actions.length, progress.next + count);
  while (progress.next < end) {
    progress.attempted = progress.next;
    await actions[progress.next]();
    progress.next++;
    progress.attempted = null;
  }
  nodeRepl.write(progress);
}
```

Populate actions only from observed targets or the user's grounded replay plan.
Do not copy these placeholders as screen coordinates. Stop a batch at a change
requiring new observation, such as a tool dialog or layout change. A calibrated
unchanging canvas can support many strokes per cell without per-stroke capture.

Await every input. Unawaited RPC/background work is tracked and can fail the
cell; it is not a way to continue drawing after a tool response. There is no
public shell/file/replay-loader API to invent. With the task directory configured,
import ordinary `.js`/`.mjs` modules written there by the host's file tools:

```js
var { default: plan } = await import('./plan.mjs');
var replay = await import('./replay.mjs');
```

These names are example task files, not files shipped with the plugin. Relative
cell imports resolve from the configured task directory; imports inside a module
resolve from that module. Absolute paths and `file:///` URLs within the allowed
directories also work. Local modules reload on each cell import; retain `replay`
in the session instead of re-importing it each layer if it holds progress. Package
modules remain cached until `js_reset`. `@kimi/cu` resolves from the bundle first.

## Failure and reset

Native runtime installation/startup errors do not remove the JS tools or clear
bindings. Follow the reported error and the `kimi-cu` Skill and documentation to
install or repair the runtime. The first CU call starts an installed Agent;
after installation or repair, call CU again to reconnect. No `js_reset` is
needed. If the Agent exits, a later CU cell can start it again.

A cell can fail after some declarations and input effects already succeeded.
Successful prior state is not automatically rolled back. If `attempted` remains
set, that operation's effect is uncertain: inspect the app before advancing or
retrying. Do not restart the entire script just because the tool returned error.

Execution timeout is different from an ordinary JavaScript/CU error: the current
supervisor destroys both workers on timeout. Bindings and replay progress are
lost, although earlier GUI effects remain. Reinitialize and inspect the app;
do not reference old variables or replay completed layers blindly. A UIA timeout
reported in a successfully returned WindowState is not this whole-cell timeout.

MCP results use `content` for text and media; no `structuredContent` is returned.
Errors that terminate the worker generation include an explicit state-cleared
warning in the text. This also applies to worker crashes, protocol/lifecycle failures,
and an execution interrupted by `js_reset`. Ordinary returned JS/CU errors do
not report state loss. Explicit `js_reset` also reports it. MCP cancellation
notifications suppress the cancelled response. After a running cell is cancelled,
the next `js` returns `previous_execution_cancelled` with text stating that state
was cleared and this call's code was not executed. Reinitialize in the
following call and observe before retrying actions. An explicit `js_reset`
acknowledges this state loss instead, so there is no extra warning afterward.

Use `js_reset({})` only when the runtime requires a reset or you intentionally
want a fresh kernel. It destroys both workers, bindings and imported-module
caches. It does not undo GUI actions. Reinitialize `@kimi/cu`, re-observe the
application, and reconstruct progress from evidence before continuing.

CU input leases and overlays end at the cell boundary, even when the host's
conversation turn continues. Do not call a nonexistent `kimiCU.turn_ended()`
or keep a cell alive solely to retain an overlay.
