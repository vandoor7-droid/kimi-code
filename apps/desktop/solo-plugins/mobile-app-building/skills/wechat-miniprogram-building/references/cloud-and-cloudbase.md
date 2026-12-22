# Web Sandbox and Cloud Validation: read when Web rendering or cloud services are needed

Web tasks use only the cloud sandbox. Set `MINIPROGRAM_HOST=web`, or pass `--host web` to environment detection/setup; never look for an IDE on the user's machine. Without a rendering service you can still develop source and run compile checks, but report explicitly that "no WeChat rendering validation was performed". The current bundle's environment output is `cloudRenderer:not-configured`; there is no connected cloud real-device adapter.

## Three capabilities that must not be conflated

| Capability | Where it runs | What it proves |
|---|---|---|
| miniprogram-ci compile/preview | Builds in the sandbox and calls WeChat; the QR code opens on the user's phone | Compile passed / entry generated; does not prove rendering passes |
| Optional H5 view | Sandbox browser | A supported renderer may approximate native WXML/WXSS visually; an explicitly chosen cross-platform project may build H5 from shared source. Neither proves WeChat APIs, native components, or runtime behavior |
| MiniTest cloud testing | WeChat/Tencent cloud real devices; the sandbox only orchestrates over HTTPS | Real WeChat tests executed against a specified version |

Native WXML/WXSS and a `miniprogram-ci` compile result do not automatically become an H5 site. Do not migrate frameworks or clone the UI into a separate webpage just to show a preview. The official [miniprogram-simulate](https://github.com/wechat-miniprogram/miniprogram-simulate) is a component testing tool, not a full WeChat runtime; its built-in components lack their real behavior and WeChat APIs require mocks. A temporary H5 view is optional only when an available renderer supports the project's actual syntax and components; generate it outside the source tree from the current WXML/WXSS, label it as a visual approximation, and do not claim untested interactions. If such a renderer is unavailable, report that gap and use the IDE or authorized phone instead.

## Browser view (not WeChat validation)

Default new projects to native WXML. Do not add Taro or another framework for browser preview alone. If the user explicitly asks for one source to support both WeChat and H5, choose a compatible framework after discussing its dependency and runtime differences; build both targets, keep output directories separate, and verify H5 interactions in a browser. Inspect the project's build scripts rather than assuming command names. If the project remains native WXML, use the IDE/authorized phone for actual rendering. Offer a temporary H5 visual approximation only when a renderer supports the page, warn that it does not represent actual mini-program state, and never report browser rendering as WeChat rendering.

For later edits, update shared UI and business logic once and rebuild both outputs. Platform-specific files or `TARO_ENV` branches should be small adapters with a consistent interface, not diverging copies of a screen; [Taro documents these mechanisms](https://docs.taro.zone/docs/envs). Do not patch generated output directories. Check the changed flow in H5 and, when available, in the WeChat IDE or on a phone. A passing H5 check does not establish that the WeChat build behaves the same way; identify any unavailable runtime verification in the handoff.

Do not silently stub WeChat login, payment, storage, or native components as if they were equivalent. Inspect a screenshot and test the demonstrated interactions. The desktop IDE or an authorized phone preview remains the path to WeChat rendering evidence; see [release flow](upload-and-publish.md) for preview codes.

## Requirements for real cloud testing

Official references: [MiniTest introduction](https://developers.weixin.qq.com/miniprogram/dev/devtools/minitest/), [HTTPS API](https://developers.weixin.qq.com/miniprogram/dev/devtools/minitest/api_exe.html), [preview version testing](https://developers.weixin.qq.com/miniprogram/dev/devtools/minitest/preview_test.html).

Requires real project permission, a MiniTest token and group_en_id, and the WeChat version under test. When CI generates an in-development preview version, pick robot 1–10 and have cloud testing select the same account/version. Record the source revision, appid, robot, and test task ID; do not preview-overwrite the version again before the test for the same appid/robot finishes. After polling completes, review the report/screenshots/assertion results — a successfully submitted task is not a successful test.

This is an external real-device service, not a WeChat renderer inside a single sandbox. Initialization/queueing usually does not fit an instant canvas after every code change; actual latency and quota should be measured after connecting an account. If the product strictly allows in-sandbox execution only and requires real WeChat rendering, the current capability gap cannot be solved by preview.js.

## Backend and release

CloudBase provides backend capabilities such as data/functions/storage; it does not replace a UI renderer. When the user genuinely needs a cloud backend, use the existing authorized tooling and verify the envId's relationship to the project account; do not auto-install the whole CloudBase skills/MCP suite for an ordinary page change. WeChat preview, upload, and formal release are handled separately per upload-and-publish.md.
