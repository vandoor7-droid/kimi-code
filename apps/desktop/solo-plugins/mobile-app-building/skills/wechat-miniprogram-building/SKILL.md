---
name: wechat-miniprogram-building
description: Build, modify, compile and deliver native WeChat Mini Programs when WeChat is explicit or established by the existing project.
---

# WeChat Mini Program development

Use this skill when WeChat is explicit or established by the project; clarify an ambiguous platform. Preserve the framework, AppID and user changes. New native projects use WXML/WXSS/JS unless another framework was requested. For UI work, load `app-ui-theme`.

`<skill-dir>` is this installed directory. Quote paths and use Python 3 (`py -3` on Windows). The launcher prepares compiler dependencies; no global Node installation is required.

## Compile, run, deliver

1. Read [environment checks](../mobile-app-preview/references/environment-checks.md#check) and check `wechat --purpose preview` for the intended project. Missing dependencies defer dependent build/preview stages; continue source work. Read [project structure](references/project-structure.md) and [environment paths](references/environment-paths.md) as needed.
2. Implement the requested behavior. Compile with `python3 "<skill-dir>/scripts/run.py" compile "<project>" "<outside-delivery-dir>/compiled.zip"`; package portable source with `python3 "<skill-dir>/scripts/package-source.py" "<project>" "<outside-delivery-dir>/source.zip"`. Use fresh output paths after edits. See [source delivery](references/source-delivery.md); the compiled ZIP is evidence, not portable source.
3. With a local IDE, read [preview capability and acceptance](../mobile-app-preview/SKILL.md) and [desktop validation](references/desktop-validation.md), then run `python3 "<skill-dir>/scripts/run.py" open-ide "<project>"`. Add `--no-browser-preview` on Windows, for native-only work, or when no supported browser tool is available. Confirm the actual project rendered; CLI success alone is insufficient.
4. On qualified macOS, read [browser preview](references/browser-preview.md), start the ready mirror and prefer browser interaction for required functional acceptance. Cover the request and relevant risks, reusing the shared preview-check actions; a desktop IDE mirror does not require a phone software keyboard. If browser interaction is unavailable or blocked, finish remaining checks in the same native project. Use SDK automation only when needed; its launch may replace the project window, so revalidate any affected mirror afterward. Do not repeat passed flows when switching tools.
5. Before delivery, [associate files with the environment report](../mobile-app-preview/references/environment-checks.md#deliver-artifacts). Deliver current source, compile evidence, verified behavior and gaps. Report any local `VALIDATION_IDENTITY` separately; preserve the delivered AppID. IDE login/setup/preview failure does not block source delivery. Requirements for local rendering come from the installed IDE's actual response, not an assumption that all versions need login.

Read [FAQ](references/pitfalls-faq.md) for observed errors, [release](references/upload-and-publish.md) for phone preview/upload/publishing, and [cloud guidance](references/cloud-and-cloudbase.md) for those features.

For setup or manual-install acknowledgements, follow [configure and resume](../mobile-app-preview/references/environment-checks.md#configure-and-resume).
