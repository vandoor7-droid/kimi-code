# On-demand specialties

A normal build does not load every specialized tool. Instruments, `xctrace`, or other capabilities already connected to the host can be reused directly. The bundled build scripts import the sibling `mobile-app-preview` skill's ownership helper, so deploy these two skills together. To watch and interact with the verified simulator app, follow [mobile-app-preview](../../mobile-app-preview/SKILL.md). [Simulator mirror](simulator-mirror.md) covers preview-only operations; `sim-mirror.sh` is a manual diagnostic tool, not the default viewer.

## Performance and memory

Confirm the symptom, device, build configuration, and reproduction path first. Check for expensive work in body, overly wide observation scope, list identity, and task leaks; keep code guesses separate from trace conclusions. When needed, capture Time Profiler/SwiftUI data with Instruments/`xctrace` and compare before/after on the same scenario. Debug simulator timings are not Release metrics on user devices.

For memory issues, repeat an "enter → exit" flow and compare memgraph/Allocations to confirm the lifecycle of objects that should have been released; distinguish one-time cache growth from a persistent leak, and fix using the reference chain. Traces/memgraphs may contain user data: keep evidence local and never upload it just for troubleshooting. When capture ends, stop only this task's recording session — not other global profilers.

## App Intents / Siri / Shortcuts

Decide which actions and entities the user wants to expose first, model parameters, results, and entity queries, then handle the system surfaces. Preserve permission, login-state, error, and cancellation semantics; actually invoke from Shortcuts or the designated system surface and check results — calling a Swift method directly is not integration verification. Check [App Intents](https://developer.apple.com/documentation/appintents) APIs against the minimum OS version; do not add every surface to an ordinary app by default.

## Liquid Glass and new system appearance

Adopt only when the task requires and the target system supports it; use availability branches to keep behavior on older systems. Follow the material semantics of native controls, verify readability, contrast, and Reduce Transparency/Reduce Motion, and avoid stacking glass effects on every container.

## Browser mirror and hot reload

The mirror must come from an explicitly identified real simulator UDID; a web shell cannot stand in for the native UI. If the host already provides a browser-mirror capability, connect only this task's device, view real frames, and test taps; on stop, clean up only that session. A Swift Package preview host verifies only the selected previews — not the whole app's navigation/permissions/lifecycle. Unverified third-party `latest` mirror scripts are not a delivery precondition.

## Topic references (English)

Read on demand; do not load them all.

**App Intents (`app-intents/`)**

- [first-pass-checklist](app-intents/first-pass-checklist.md) — which actions/entities to expose in a first version, and how to choose a handoff pattern.
- [code-templates](app-intents/code-templates.md) — templates for open-app/inline intents, AppEnum, EntityQuery, parameter dependencies, Widget configuration, and AppShortcutsProvider.
- [example-patterns](app-intents/example-patterns.md) — 8 starter pattern families: open-app, inline, paired variants, enums, entities, parameter dependencies, Widget, and phrase design.
- [system-surfaces](app-intents/system-surfaces.md) — where each system surface (Shortcuts/Siri/Spotlight/Widget) fits.

**Performance and memory (`performance/`)**

- [audit-workflow](performance/audit-workflow.md) — the full loop: code-first review → evidence capture → diagnosis → fix → re-check.
- [code-smells](performance/code-smells.md) — common code smells and fix patterns, including Observation fan-out.
- [profiling-intake](performance/profiling-intake.md) — Instruments evidence checklist and common pitfalls.
- [report-template](performance/report-template.md) — audit report template: findings, metrics tables, next steps.
- [ettrace-capture](performance/ettrace-capture.md) — simulator ETTrace capture, the dSYM symbol gate, and flamegraph analysis.
- [memgraph-leaks](performance/memgraph-leaks.md) — memgraph capture, leak classification, and reference-chain root-cause evidence.
- Capture scripts live in `performance/scripts/`: collect_ios_dsyms.sh, analyze_flamegraph_json.py, capture_sim_memgraph.sh, summarize_memgraph_leaks.py.
- WWDC/Apple summaries: [demystify-swiftui-performance-wwdc23](performance/demystify-swiftui-performance-wwdc23.md), [optimizing-swiftui-performance-instruments](performance/optimizing-swiftui-performance-instruments.md), [understanding-improving-swiftui-performance](performance/understanding-improving-swiftui-performance.md), [understanding-hangs-in-your-app](performance/understanding-hangs-in-your-app.md).

**Modern appearance**

- [liquid-glass](swiftui/liquid-glass.md) — iOS 26+ Liquid Glass implementation, availability fallbacks, and review checklist.
