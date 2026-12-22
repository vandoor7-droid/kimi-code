<!-- Adapted from openai/plugins build-ios-apps v0.1.2 (MIT), path: skills/swiftui-performance-audit/SKILL.md；本地适配：由 SKILL.md 转为参考文档（去 frontmatter），references/ 链接改为同目录，删除面向原插件维护者的条目，补 ETTrace/memgraph 与 XcodeBuildMCP 取证衔接 -->

# SwiftUI Performance Audit

Diagnose SwiftUI performance issues from code first, then collect profiling evidence when code review alone cannot explain the symptoms.

## Workflow

1. Classify the symptom: slow rendering, janky scrolling, high CPU, memory growth, hangs, or excessive view updates.
2. If code is available, start with a code-first review using `code-smells.md`.
3. If code is not available, ask for the smallest useful slice: target view, data flow, reproduction steps, and deployment target.
4. If code review is inconclusive or runtime evidence is required, collect a profile with `profiling-intake.md`.
5. Summarize likely causes, evidence, remediation, and validation steps using `report-template.md`.

## 1. Intake

Collect:
- Target view or feature code.
- Symptoms and exact reproduction steps.
- Data flow: `@State`, `@Binding`, environment dependencies, and observable models.
- Whether the issue shows up on device or simulator, and whether it was observed in Debug or Release.

Classify the issue if possible:
- CPU spike or battery drain
- Janky scrolling or dropped frames
- High memory or image pressure
- Hangs or unresponsive interactions
- Excessive or unexpectedly broad view updates

For the full profiling intake checklist, read `profiling-intake.md`.

## 2. Code-First Review

Focus on:
- Invalidation storms from broad observation or environment reads.
- Unstable identity in lists and `ForEach`.
- Heavy derived work in `body` or view builders.
- Layout thrash from complex hierarchies, `GeometryReader`, or preference chains.
- Large image decode or resize work on the main thread.
- Animation or transition work applied too broadly.

Use `code-smells.md` for the detailed smell catalog and fix guidance.

Provide:
- Likely root causes with code references.
- Suggested fixes and refactors.
- If needed, a minimal repro or instrumentation suggestion.

## 3. Collect Runtime Evidence

If code review does not explain the issue, collect runtime evidence:
- A trace export or screenshots of the SwiftUI timeline and Time Profiler call tree.
- Device/OS/build configuration.
- The exact interaction being profiled.
- Before/after metrics when comparing a change.

Use `profiling-intake.md` for the exact checklist and collection steps.

Local capture paths in this skill:
- Simulator CPU profiling: `ettrace-capture.md` (ETTrace capture, dSYM gate, flamegraph analysis).
- Memory growth and leaks: `memgraph-leaks.md` (memgraph capture and ownership analysis).

When driving the flow through UI automation, use current tool schemas and fresh UI targets, then confirm the app state changed. See [interaction verification](../verification.md).

## 4. Analyze and Diagnose

- Map the evidence to the most likely category: invalidation, identity churn, layout thrash, main-thread work, image cost, or animation cost.
- Prioritize problems by impact, not by how easy they are to explain.
- Distinguish code-level suspicion from trace-backed evidence.
- Call out when profiling is still insufficient and what additional evidence would reduce uncertainty.

## 5. Remediate

Apply targeted fixes:
- Narrow state scope and reduce broad observation fan-out.
- Stabilize identities for `ForEach` and lists.
- Move heavy work out of `body` into derived state updated from inputs, model-layer precomputation, memoized helpers, or background preprocessing. Use `@State` only for view-owned state, not as an ad hoc cache for arbitrary computation.
- Use `equatable()` only when equality is cheaper than recomputing the subtree and the inputs are truly value-semantic.
- Downsample images before rendering.
- Reduce layout complexity or use fixed sizing where possible.

Use `code-smells.md` for examples, Observation-specific fan-out guidance, and remediation patterns.

## 6. Verify

Re-run the same capture and compare with baseline metrics.
Summarize the delta (CPU, frame drops, memory peak).

## Outputs

Provide:
- A short metrics table (before/after if available).
- Top issues (ordered by impact).
- Proposed fixes with estimated effort.

Use `report-template.md` when formatting the final audit.

## References

- Profiling intake and collection checklist: `profiling-intake.md`
- Common code smells and remediation patterns: `code-smells.md`
- Audit output template: `report-template.md`
- Optimizing SwiftUI performance with Instruments: `optimizing-swiftui-performance-instruments.md`
- Understanding and improving SwiftUI performance: `understanding-improving-swiftui-performance.md`
- Understanding hangs in your app: `understanding-hangs-in-your-app.md`
- Demystify SwiftUI performance (WWDC23): `demystify-swiftui-performance-wwdc23.md`
- In addition to the references above, use web search to consult current Apple Developer documentation when Instruments workflows or SwiftUI performance guidance may have changed.
