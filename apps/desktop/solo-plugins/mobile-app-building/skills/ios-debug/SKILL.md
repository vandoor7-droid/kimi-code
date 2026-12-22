---
name: ios-debug
description: Diagnose iOS memory and performance symptoms with measured evidence. Use for leaks, memory growth, jank, high CPU, slow launch, or out-of-memory crashes; other crashes use ios-app-building.
---

# iOS symptom diagnosis and evidence

Confirm the symptom, device, build configuration, and reproduction path. Separate code hypotheses from measured causes; Debug simulator timings do not establish on-device Release performance. Choose only the evidence and tools needed for this symptom.

## Triage by symptom

| Symptom | Entry point |
|---|---|
| Memory growth / suspected leak / out-of-memory crash | [Memory evidence](../ios-app-building/references/performance/memgraph-leaks.md): distinguish causes and inspect ownership |
| Jank / high CPU / slow launch | [Focused audit](../ios-app-building/references/performance/audit-workflow.md); use its cause catalog as needed |
| Runtime samples needed | [ETTrace capture](../ios-app-building/references/performance/ettrace-capture.md) or [profiling intake](../ios-app-building/references/performance/profiling-intake.md) for Instruments |
| Ambiguous symptoms | Reproduce the affected flow, then choose memory or performance evidence from the measurements |

## Discipline

- Verify fixes with same-path before/after evidence and preserve functionality; a leak fix needs ownership evidence, not just lower counts. Report findings and limits using [report guidance](../ios-app-building/references/performance/report-template.md).
- Use [ios-app-building](../ios-app-building/SKILL.md) for device selection, build/install/launch, and changed-interaction verification. MCP assists UI/debugging only. Existing captures need no simulator.
- Keep traces/memgraphs local because they may contain user data. Respect capture permissions and stop only this task's profiling session.
