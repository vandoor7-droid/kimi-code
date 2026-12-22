# Environment, account, and preview paths

Read when setting up compile tools, choosing rendering evidence, or offering an H5 approximation.

For local tasks, assume the user normally has Developer Tools installed and discover its actual path; do not require an installation tutorial unless discovery shows it is missing. Run `python3 "<skill-dir>/scripts/run.py" environment --host auto` first. Compilation prepares its pinned dependencies automatically. Use `python3 "<skill-dir>/scripts/run.py" setup "<project>" --host auto` only to prepare those dependencies separately. Setup installs pinned dependencies into a separate cache outside the project on macOS or Windows. Use `--host web` only in a real cloud sandbox; forcing it on a local host hides its IDE.

| Available capability | Work and evidence |
|---|---|
| Compile tools only | Deliver native source and compile evidence; disclose missing rendering/interaction validation |
| Installed local IDE, even if closed | Open/foreground the actual project and follow [desktop validation](desktop-validation.md) |
| Qualified browser mirror | Follow [browser preview](browser-preview.md) only when the full simulator frame and relevant interactions work; otherwise omit the entry and keep the native IDE/source path |
| No authorized AppID/account | Source/compile remain possible; try the exact project's bounded [desktop validation routes](desktop-validation.md). Local automation rendering may work without a publishable AppID; phone preview still requires an authorized account |
| Authorized phone preview | Follow [release flow](upload-and-publish.md); a QR code is an access entry, not executed interaction proof |
| Cloud services/testing | Read [cloud validation](cloud-and-cloudbase.md) only when configured or requested |

## Temporary H5 approximation

This bundle has no faithful native-WXML browser runtime or configured cloud real-device adapter. Preserve native WXML/WXSS/JS for new projects; do not add Taro or create a separate webpage merely for preview.

When a user wants browser reference, offer a temporary rendering **derived from the current WXML/WXSS** only if an available renderer supports the actual syntax/components. Keep output outside the source project and never maintain a parallel app. If no suitable renderer exists, report the gap and use the IDE/authorized phone.

Label the view visibly and in delivery: “H5 仅供界面参考，不代表真实微信小程序状态；微信 API、登录、支付和原生组件未验证。” Do not report mocked browser interactions as real WeChat behavior. H5 is not a release artifact.

For an explicitly requested dual-target project, preserve the chosen framework, update shared source, rebuild both outputs, and verify each available runtime. Never patch generated output or treat passing H5 checks as WeChat proof.

`browserPreview` reports the mirror-qualified candidate independently of the selected native IDE. Inspect its reason before attributing missing preview to an unsupported installation; see [IDE selection](desktop-validation.md#ide-selection-and-mirror-recovery). Windows uses native IDE validation.
