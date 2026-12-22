<!-- Adapted from openai/plugins build-ios-apps v0.1.2 (MIT), path: skills/ios-memgraph-leaks/SKILL.md. -->

# iOS Memgraph Leaks (Simulator)

Prove iOS leaks from a live simulator process or an existing `.memgraph`. Build, install, and launch through the ownership-aware platform scripts in [native development](../native-development.md) and [verification](../verification.md). The [on-demand iOS CLI](../toolchain-setup.md#on-demand-ios-tools) may assist UI interaction and debugging; they do not replace device lifecycle scripts.

## Classify memory growth

Persistent growth may come from leaks, reclaimable caches, or long-lived accumulation. Compare repeated runs of the same flow and inspect the intended lifetime and ownership of retained objects. When cache behavior is relevant, a drop after a simulated memory warning supports that hypothesis; no drop does not establish a leak. Jetsam or out-of-memory evidence routes here, but memory usage alone does not identify its cause.

An existing memgraph can be analyzed without a simulator. For new captures, select this task's device through the platform workflow and respect profiling permissions. Keep evidence local and stop only this task's capture session.

## Core Workflow

1. Build, launch, and drive the exact flow that should release objects.
2. Capture a memgraph from the running simulator process with `scripts/capture_sim_memgraph.sh`.
3. Summarize leaks with `scripts/summarize_memgraph_leaks.py`.
4. For each app-owned leaked type, inspect ownership with `leaks --traceTree=<address> <file.memgraph>` and grouped leak evidence.
5. Make the smallest root-cause patch, then recapture the same flow on the same simulator when possible.
6. Report proof: before/after leak counts, disappeared root types, remaining leaks, memgraph paths, and test/build results.

Do not claim a leak fix from a smaller memgraph alone. A credible fix explains the ownership path that kept the object alive and shows that the same path or type disappears after the patch.

When driving the flow through UI automation, use current tool schemas and fresh UI targets, then confirm the app state changed. See [interaction verification](../verification.md).

Resolve `<skill-dir>` from the installed iOS skill location in each call; capture and summary paths refer to the same recorded run.

## Capture

Prefer capturing from the simulator already used for the reproduction. Resolve the simulator UDID and app bundle identifier, then capture the running app:

```bash
SCRIPTS="<skill-dir>/references/performance/scripts"
SIM="<simulator-udid>"
BUNDLE_ID="<app.bundle.identifier>"
MEMGRAPH_DIR="$(mktemp -d "${TMPDIR:-/tmp}/ios-app-building-memgraph.XXXXXX")"

bash "$SCRIPTS/capture_sim_memgraph.sh" \
  --udid "$SIM" \
  --bundle-id "$BUNDLE_ID" \
  --out-dir "$MEMGRAPH_DIR"
```

Do not derive the script path from the target app repo's `pwd`; installed skills usually live outside the app being debugged. Store captures in a run-specific temp or user-chosen folder, not under the skill directory.

If the process cannot be found, confirm the bundle identifier and use `xcrun simctl spawn "$SIM" launchctl list` to inspect running labels.

## Summarize

Summarize an existing memgraph:

```bash
SCRIPTS="<skill-dir>/references/performance/scripts"
python3 "$SCRIPTS/summarize_memgraph_leaks.py" \
  "<absolute-memgraph-path>" \
  --trace-limit 5 \
  --out "<absolute-summary-path>"
```

Use `--trace-limit` sparingly. Trace trees are useful root-cause evidence, but large memgraphs can produce noisy output. If a trace tree says `Found 0 roots referencing`, treat it as an unreachable/self-retained leak candidate and use the summary's grouped leak tree or `leaks --groupByType <file.memgraph>` to identify the retained fields and payload chain.

## Root Cause Rules

- Identify the first app-owned leaked type in the leak output or trace.
- Determine the intended lifetime: process, session, account, view, request, or task.
- Treat lazy or deferred allocation as a scope reduction, not a leak fix, unless the original eager allocation itself violated the intended lifetime.
- Prove retain-cycle claims with either a `traceTree` ownership path or an isolated reproduction.
- For unreachable/self-cycle leaks, `traceTree` may have no root path; use `leaks --groupByType` plus source verification to find the self-retaining edge.
- Do not claim success just because total leak count went down; prove the specific type or path disappeared.
- Separate real root-cause branches from candidate/noise branches.
- Prefer deleting the retaining edge over adding broad cleanup code.

## Report

A useful leak report includes:

- the exact flow and simulator/app build
- the memgraph and summary paths
- app-owned leaked types and counts
- at least one ownership path, or grouped leak tree evidence when the object is unreachable from roots
- the smallest proposed or applied retaining-edge fix
- before/after evidence when a fix was made

If the memgraph shows only framework/runtime noise, say that and recommend the next narrower capture rather than inventing an app leak.

Memgraphs can contain user data; keep capture evidence local and do not upload it while debugging.
