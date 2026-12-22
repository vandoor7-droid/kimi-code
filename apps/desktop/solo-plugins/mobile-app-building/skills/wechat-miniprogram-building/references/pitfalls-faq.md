# Symptom-Based Troubleshooting

| Symptom | Check and handling |
|---|---|
| Project missing app.json | Read miniprogramRoot; framework projects build the WeChat target first — do not create a fake miniprogram/ to bypass the error |
| Compile tool missing / version mismatch | Run `python3 "<skill-dir>/scripts/run.py" setup "<project-dir>"`; miniprogram-ci is pinned to 2.1.31, the cache can be set via MINIPROGRAM_CI_HOME and must be outside the project |
| IDE says the project's AppID does not exist | Use the bounded identity routes in [desktop validation](desktop-validation.md): uniquely identified account test AppID in local private config, then task-scoped `cli auto --trust-project`. If neither opens the exact project, stop and report native rendering unverified. Never silently change `project.config.json` or borrow another project's AppID. |
| Compile process times out | Inspect the current process output and compile result separately. Preserve completed evidence, stop only the task-owned process if needed, and report incomplete work. Check operation status before retrying an upload. |
| preview lacks account/key | Source development and local compile can still continue; when preview is needed, add credentials per the release flow |
| invalid ip / -10008 | Check the CI network egress and the allowlist; prefer a fixed egress or proxy; never auto-disable the allowlist |
| 41001 / auth failure | Verify the account, key ownership, and permissions; one error code alone does not prove a key mismatch |
| game.json / 800059 | Check that the project compileType and account type match the intended mini program or mini game. Preserve the existing AppID and inspect the actual configuration; source ZIPs preserve it. After an authorized project-type correction, reopen only that project if the IDE retains stale state. |
| IDE page is blank or incomplete | Inspect the exact project's simulator, logic-layer logs, and effective configuration. Distinguish app errors from IDE/runtime failures and mirror failures; choose recovery from the observed error and supported tool controls. Recompile when needed and verify rendering plus a relevant interaction. |
| SDK or IDE dependency error | Read the actual error, selected tool versions, and project configuration, including local overrides. Use official dependency management for the affected component and revalidate the project after repair. Change one relevant condition at a time when diagnosing the cause. |
| Project trust or session prompt blocks validation | Follow the installed IDE's supported flow for the observed prompt. If user action is required, report it and continue source/compile delivery with the runtime gap stated. |
| Screenshot target is missing or ambiguous | Confirm the effective project name, matching window, and screen access permissions. Use project-scoped capture or identify the correct target with available screenshot tools. |
| Compile succeeded but the UI has problems | Compiling is not runtime validation; check state and interactions in a real IDE/device |

Historical screenshots or one-off runs do not prove the current project is verified; record fresh evidence for this run.
