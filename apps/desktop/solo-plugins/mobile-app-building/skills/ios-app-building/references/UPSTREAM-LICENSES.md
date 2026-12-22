# Upstream licenses and provenance

This skill redistributes content adapted from third-party open-source projects.
Attribution is also marked in each adapted file's header comment.

## openai/plugins — Build iOS Apps v0.1.2 (MIT)

Upstream: https://github.com/openai/plugins/tree/main/plugins/build-ios-apps
License: MIT (text below). Copyright © OpenAI.

Provenance map (our path ← upstream skill):

- `references/swiftui/` (30 files) ← `skills/swiftui-ui-patterns/references/`
- `references/swiftui/view-refactor.md`, `references/swiftui/mv-patterns.md` ← `skills/swiftui-view-refactor/`
- `references/swiftui/liquid-glass.md` ← `skills/swiftui-liquid-glass/`
- `references/app-intents/` (4 files) ← `skills/ios-app-intents/references/`
- `references/performance/` (methodology docs) ← `skills/swiftui-performance-audit/`, `skills/ios-ettrace-performance/`, `skills/ios-memgraph-leaks/`
- `references/performance/scripts/collect_ios_dsyms.sh`, `analyze_flamegraph_json.py` ← `skills/ios-ettrace-performance/`
- `references/performance/scripts/capture_sim_memgraph.sh`, `summarize_memgraph_leaks.py` ← `skills/ios-memgraph-leaks/`

Local adaptations: tmpdir prefixes renamed, host-specific invocations replaced with
this skill's own tools (sim-mirror.sh / xcode-build.sh / simulator.py), XcodeBuildMCP
2.7.0 current-schema notes (snapshot_ui/elementRef, stale-ref discipline), and the
async-state search example rewritten after an upstream race was found (cancelled
stale response could overwrite newer results; see git history for review evidence).

## serve-sim (Apache-2.0)

Used at runtime by `scripts/sim-mirror.sh` (pinned 0.1.46), not redistributed.
Upstream: https://github.com/EvanBacon/serve-sim

## XcodeBuildMCP (MIT)

Used at runtime via the plugin's MCP declaration (pinned 2.7.0), not redistributed.
Upstream: https://github.com/getsentry/XcodeBuildMCP

---

## MIT License text

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in the
Software without restriction, including without limitation the rights to use,
copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the
Software, and to permit persons to whom the Software is furnished to do so,
subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS
FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER
IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
