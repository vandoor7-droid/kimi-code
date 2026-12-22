# Experimental browser mirror

Use the browser tool's documented actions. With `InAppBrowser`, load its `in-app-browser` skill before interacting, as the tool description requires. The simulator controls are pixels; use [mirrored UI input](../../mobile-app-preview/references/operations.md#mirrored-ui-input), without guessing pointer actions or inspecting private event routing. Before input, [foreground the browser host](../../mobile-app-preview/references/operations.md#browser-host-focus); an open tab alone does not establish foreground focus.

Read when the opener supplies a ready debugging endpoint or a recheck receipt. This optional mirror shows the actual Developer Tools simulator compositor, including its page and in-simulator host layers. It does not create an H5 replacement. A rejected AppID or a project that never rendered must be diagnosed in the native IDE; mirror failure must not block compilation or source delivery.

The opener provides an IDE debugging endpoint; the mirror launcher below starts the viewer and returns its URL. Use the [shared preview protocol](../../mobile-app-preview/SKILL.md) for capability selection, interaction checks and evidence-based recovery. Endpoint timeouts and the one-use recheck receipt below are script contracts, not a quota shared with unrelated failures. Restarting a shared IDE requires scoped authorization.

## Initial qualification and one recheck

The opener checks frames under one 60-second budget after dependency preparation. Known missing simulator/page states may be retried inside that script; a transient layout obstruction gets at most 3 seconds. Do not add sleep/poll loops, rerun `open-ide`/`cli auto`, or restart the IDE to reset the budget. A first base-library download can exceed the old 15-second check; the longer budget covers that observed case, not every possible download.

| `PREVIEW_ENDPOINT.reason` | Interpretation and action |
| --- | --- |
| `initialization-timeout` | A known missing project/simulator/page state persisted to the deadline. Inspect this exact project's native window or logs once; do not infer a download or login requirement without evidence. |
| `rendering-unverified` | Unknown capture/evaluation failure. Inspect once; it is neither proof of loading nor proof of an AppID problem. |
| `simulator-offscreen`, `simulator-obscured`, `simulator-geometry-unavailable` | Inspect this project's native window; correct a visible layout/obstruction through supported controls if possible. |
| `simulator-runtime-error` | Diagnose the actual runtime error. Waiting or mirror restart is not a code fix. |
| `capture-timeout`, `qualification-timeout` | Capture or the whole frame check timed out. Check native rendering/debugger state once; do not blindly retry. |
| Identity, unsupported profile, or dependency errors | Address the named prerequisite if within scope; otherwise native fallback. A receipt does not override these gates. |

An initial `ready` result proceeds directly to mirror startup and browser acceptance. Only if the endpoint was unavailable and native inspection produces **new evidence** that the exact project now renders (for example the expected page and controls appear after compilation), or a visible obstruction was corrected, use the returned `receipt` once:

```sh
python3 "<skill-dir>/scripts/run.py" recheck-preview --receipt "<PREVIEW_ENDPOINT.receipt>"
```

This command captures for at most 5 seconds, checks the same IDE process/project/endpoint before and after, and consumes the receipt even if capture fails. It never opens a project, runs `cli auto`, or restarts the IDE. Receipts expire after one day. `recheck-already-used`, `endpoint-identity-changed`, or a missing/expired receipt ends this path; do not create a new opening just to obtain another receipt. Without new readiness/correction evidence, skip the recheck and disclose the preview gap. A successful CLI request, SDK connection, or timer alone is not readiness evidence.

Only a `ready` result permits the mirror `start` command below. Open its URL in the user's current Work browser/panel, confirm the current app frame and one safe click with an observable response. The receipt cannot be reused or replaced merely to repeat a failed check. If it fails, finish with native evidence and current source/compile artifacts; omit an unavailable browser link. Native readiness and browser qualification remain separate claims.

## Current gate

Verify native rendering and browser transport separately. `simulator-runtime-error` reports a detected IDE runtime failure; diagnose the actual project logs and effective configuration using [symptom-based troubleshooting](pitfalls-faq.md). Before sharing a preview, confirm visible app content and a relevant interaction.

This adapter is restricted to macOS and Developer Tools Stable **2.02.2608070**, using a verified loopback debugging endpoint. `open-ide.mjs --with-browser-preview` can start that endpoint when the selected IDE is not running. Nightly and other versions are not qualified; do not install Nightly merely to obtain preview. Windows, Skyline, minimized windows, OS dialogs and general project compatibility are not yet qualified. The candidate host DOM path has representative background-window checks; this does not qualify every IDE control or API. Even the supported version is an experimental profile, not a production compatibility promise.

Frame qualification installs the adapter's pinned, script-free npm dependencies on first use; the plugin ZIP does not contain `node_modules`. If that install fails, report `missing-adapter-dependencies` and continue in the native IDE.

Do not change account/trust/security settings or select another user's project. The opener starts a stopped, qualified IDE with a random loopback debugger port, then verifies its listener belongs to that executable. A running IDE without the debugger is left untouched by default; foreground the native IDE unless a restart of that selected IDE was authorized and its open work is safe to close. In that case `open-ide.mjs --with-browser-preview --restart-existing-ide` gracefully restarts the same login profile. Do not guess a port or claim a preview when the opener reports unavailable.

Use the `ideApp` from `environment.js` and the `port` from `PREVIEW_ENDPOINT` after opening the project. The CLI service port and CDP debugging port are different. Do not substitute one for the other. An initial null `configuredDebugPort` is expected when the qualified IDE has not started; the opener's verified result decides whether mirroring is possible.

Use the shared command launcher; it resolves Node and prepares the adapter dependencies on demand. Run:

```sh
python3 "<skill-dir>/scripts/run.py" browser-preview start --experimental \
  --project "<project-dir>" --cdp-port <configured-loopback-port> \
  --ide-app "<actual-installed-Developer-Tools.app>"
```

Start the ready mirror before functional acceptance so the user can watch testing. For later SDK automation, follow the lifecycle rule below. `start` launches a detached local server and returns promptly; the model's command session need not stay open. It never opens a browser automatically: the agent opens the ready entry in front, leaving the native IDE behind it without minimizing it. Preserve the returned `session` receipt (mirror PID, exact project, IDE app and CDP port); never derive ownership from a port alone. Treat `status: ready` and the returned `url` as a candidate entry: open it locally with a JavaScript-capable browser such as InAppBrowser, confirm current frames and a relevant real interaction, then include the working localhost entry in the delivery. Do not use FetchURL or another static HTML reader for this check: the viewer's initial markup contains a disconnected placeholder until its script and stream run. If the current target/frame is unavailable, omit the preview card/link and foreground the same native project; a keyboard or separate business-feature gap keeps a working visual/pointer preview with that limitation; never publish a file:// viewer or an unavailable placeholder. The page visibly labels the experiment and its simulator/phone boundary. Do not reopen a preview the user deliberately closed.

Input stays bound to the exact project, current page instance and displayed geometry. Non-tabBar pages can legitimately share a route URL when `navigateTo` retains earlier pages. A single matching CDP target keeps the pageframe touch channel; when the current project has multiple matching targets, the mirror binds the visible webview's `webContentsId` and uses host mouse/wheel input for that instance instead of guessing from URL or target order. Text uses the same bound webview identity. In-simulator host controls use a shared DOM pointer route to the topmost hit layer. A modal is not automatically an unsupported OS dialog. Do not replace App APIs or remove normal UI to make the mirror pass. Host events are synthetic: controls requiring trusted/native input, host wheel scrolling, editing keys and OS windows may still need native tools. A receipt means dispatch, not a completed action; inspect the resulting app state. Text is routed only to qualified current focus; a host overlay must not send text into a page behind it.

Use the shared preview protocol for required acceptance; do not run a catalogue of UI API tests for every App. Keep a working frame/pointer preview when only a specific action is unavailable. Use the same native project for that action and check the existing URL after the layer closes. Only absent/stale frames, invalid identity or sustained channel failure make the whole preview unavailable. Desktop IDE results do not establish phone keyboard visibility or real account/payment/device support.

The live viewer separates route failures from connection failures:

| Reported state | Next action |
| --- | --- |
| `native-ui-required` | Use an existing native tool for the selected IDE layer, or disclose the interaction gap. Reconnect cannot add that capability. |
| `input-unavailable` | Preserve the current frame if usable; use native tools for input. Reconnecting the same permanently failed backend cannot repair input. |
| `target-changed` | Automatic same-project rebinding could not qualify a replacement window. Inspect the exact native project. Do not keep reconnecting or deliver this unavailable entry. If new evidence resolves the cause, retire only the owned failed mirror and qualify a new entry. |
| `runtime-error` | Inspect this project’s runtime logs; reconnecting does not fix App code or configuration. |
| `transport-disconnected` | Inspect the current endpoint and reconnect when the transport is available; stop repetition without new evidence. |

The same state/action is returned by health and rejected browser input. Clearing an obstructing layer through authorized native interaction can restore the same running URL; this is a changed condition that can be checked on the same URL. A missing/unready page without an identified obstruction remains a readiness failure, not proof that a native dialog is present.

Use the viewer through the available browser tool and verify the app state after input. A transport acknowledgement alone does not prove that the app handled a gesture.

If `environment.js` reports `accountTools: installed-unverified`, the IDE's `wechatide` commands may provide optional account discovery, simulator screenshots, console/network evidence, or page navigation. They have separate login/authorization requirements and do not make a black browser frame into a working interactive preview. Never approve an IDE authorization dialog on the user's behalf or replace the project's identity silently. If these tools cannot connect, continue with the CDP mirror or native Developer Tools; do not loop on authorization.

Only one browser tab controls input at a time. Opening the delivery card in another tab releases any held gesture, transfers control to the new tab, and disconnects the old tab; use Reconnect there only when intentionally taking control back.

## Fallback and lifecycle

Prefer connecting to an existing SDK automation session when that supported capability is needed. `automator.launch()` can replace the project window even without navigation or input. The mirror automatically attempts one rebind per replaced window: it drains old input, verifies the same IDE process and exact project before and after a bounded fresh-frame check, and reconnects input on the same URL. It never replays old gestures. A different IDE process, ambiguous project, changing identity or failed frame check stops recovery. After SDK automation or required project reopening, inspect the existing preview once before delivery; a recovered frame can keep its URL, while persistent `target-changed` follows the table above. A click failure alone does not justify launching the SDK or restarting the IDE.


The adapter remains experimental while production qualification is incomplete; `--experimental` is its execution gate, not a requirement to ask the user again. Without `--experimental`, the launcher returns `status: disabled`, no URL and no side effects. Dependency, version, endpoint, frame or startup failures return `status: unavailable`, no URL, and attempt the existing native IDE open path. If the CLI rejects login/service/trust state, the launcher activates the selected IDE app without claiming the project loaded; handle the real native prompt or open the project manually. The `fallback.status` records whether foreground activation was requested; it does not certify rendering. Missing IDE/account/trust remains a disclosed gap. Preview failure must not stop otherwise valid compilation or source delivery. If the IDE is unexpectedly missing, disclose that finding and offer installation guidance; the normal installed-IDE assumption is not proof of rendering. For a persistent capture/input failure with a connected viewer, the server requests native foreground fallback once; it does not retry indefinitely or react to a briefly resizing frame. If activation is unavailable, foreground the same native project through its supported opener and report the gap. Reconnect currently reconnects transport only; do not claim it restarts the project.

During an IDE reload/page transition, a fresh last frame may remain visible with a transient status while input is paused; normal page creation is not a permanent unsupported state. Stale frames are hidden and unavailable input is disabled. Sustained capture failure still makes the preview unavailable. Ending the process expires its URL; validate the new session before sharing a replacement link.

Report only the project and interactions verified in this run. Simulator mirror results do not establish phone testing or publishing success.
