# Environment checks

Read the relevant section when checking prerequisites, configuring tools, or delivering mobile artifacts. Only check a platform established by the user or project.

## Check

Use the shared entry point in its own tool call, preserving the complete JSON output:

```sh
python3 "<installed-skills>/mobile-app-preview/scripts/check_environment.py" <platform> --purpose <purpose> --project "<absolute-project>" --json
```

In Kimi Work's Bash tool, `python`/`python3` use Work's managed Python; users need not install system Python. Outside that tool, use the host-provided Python 3 interpreter. In Windows PowerShell, invoke an absolute interpreter path with `& "<python-executable>"`; use `py -3` only if the launcher exists. Do not assume a system `python3` or install Python to clear the checklist. If the host runtime cannot execute the checker, report the execution failure and continue independent source work; do not fabricate dependency results.

Choose an intended absolute project directory before creating a new project. Quote paths on every call; shell state does not persist between calls.

Purposes: Android `build` or `device` (or `twa` for an explicit web wrapper); iOS `build` or `simulator`; WeChat `build` or `preview`. Preserve an explicit iOS `--developer-dir` selection.

A complete report exits 0 even with missing/error checks. Inspect required check states: `missing` defers only dependent stages, `pending` is unverified (including unresolved project versions or plugin runtime preparation), `error` is a diagnostic failure, and `unavailable` means the host cannot provide that capability. None proves a successful build or preview. Keep writing source; proceed to a dependent stage only when its required checks are `ready`. Do not replace the report with legacy text output, a summary, or another host scan. Legacy entry points retain their existing exit behavior.

If the report has `facts.automaticSetup: true`, prepare the plugin’s private Node runtime with `python3 "<installed-skills>/wechat-miniprogram-building/scripts/run.py" environment`, then rerun the shared JSON check. This is internal plugin preparation, not a request to install global Node or change the user’s development tools. The Desktop background checker remains read-only.

Use `--json` before building/previewing, after toolchain requirements change, and around configuration. Do not repeatedly poll unchanged checks; the Desktop handles its own refresh triggers.

Reports include dependency states and structured project version requirements. Work uses these requirements and its local host information to resolve official installation packages, sizes and setup links; the checker does not query download catalogs. Read Gradle wrapper and project configuration without executing Gradle to determine requirements, even when JDK/SDK are missing.

## Configure and resume

Configure only when requested or already authorized. First refresh the same project/platform/purpose and artifact associations. Skip ready items; a probe error does not authorize installation. A manual-install acknowledgement or refresh-only request triggers a read-only check, not installation.

After configuration, emit a fresh report. Resume the original task's unfinished build/preview stages only when the relevant required checks pass. Preserve source, devices and data; do not regenerate a completed project or add preview to build-only work. Runtime/device dependencies must not block independent compilation. Report real installation/build failures with diagnostics instead of calling them missing dependencies.

## Deliver artifacts

If Android project configuration was created or changed after the last check, run the JSON check once against the completed project before registration and delivery. This resolves installation recommendations even when JDK/SDK are missing. Base environment claims on this current report, not template versions or an unchecked registration. When a configuration checklist is provided, summarize missing dependencies and affected stages in the final answer; leave installation versions and download instructions to the card. If the user asks about versions, explain the current report's requirements and recommendation rather than guessing from the template.

After creating the deliverables, register them with the shared entry point using `--register --json --artifact "<absolute-delivered-path>"` in a separate tool call before the final answer. Repeat `--artifact` for multiple files, including source ZIPs outside the project. Registration inspects ZIP project metadata and emits `context.artifactKinds` for verified Android source and WeChat project/compiled archives; ordinary attachments remain file links without a checklist. For WeChat, deliver the importable project source ZIP alongside optional compiled evidence; Work shows one checklist per project per answer, preferring source over compiled archives. This emits an unchecked registration without probing the host. Work checks each project/platform/purpose that has not passed in the conversation. Filenames alone do not establish the project relationship.

Checks are stateless and always inspect the current host. Work owns per-conversation project/platform/purpose readiness and refresh scheduling. Preserve project, purpose, Xcode selection and artifact paths when checking after configuration. Include Markdown file links in the final answer and distinguish source completion, compilation and actual runtime verification. Missing build tools never block source delivery.
