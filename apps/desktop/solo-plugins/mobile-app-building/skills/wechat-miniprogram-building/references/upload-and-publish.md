# Preview, Upload, Review, and Release: read only when the task involves these steps

Account authorization is an execution precondition, not a reason the agent can never operate. When the user has not provided an account, finish source/compile first; do not demand registration just to build UI. Registration, scan-code confirmation, real-name verification, and review require the user/WeChat; operations already covered by existing authorization may proceed.

## Stages and paths

| Stage | Result and requirements |
|---|---|
| IDE local rendering | Local pages can be verified in guest mode where applicable; this is neither a physical phone nor a release |
| WeChat preview | IDE login preview, or CI with a real appid + upload key; authorized WeChat users scan the code to run |
| Upload | IDE/CI upload creates a development version; per the platform flow it can optionally become a trial version with tester permissions configured |
| Submit for review | Check nickname/avatar/intro, service categories and applicable qualifications, privacy interface declarations, ICP filing, etc., then submit the code for review |
| Release | Release after WeChat approves; report released only after a successful result |

Official references: [collaboration and release](https://developers.weixin.qq.com/miniprogram/dev/framework/quickstart/release.html), [CI](https://developers.weixin.qq.com/miniprogram/dev/devtools/ci.html), [submit-audit API](https://developers.weixin.qq.com/doc/oplatform/openApi/miniprogram-management/code-management/api_submitaudit), [ICP filing flow](https://developers.weixin.qq.com/doc/oplatform/Third-party_Platforms/2.0/product/record.html). Account conditions and interfaces may change; defer to the corresponding official pages at operation time. Fixed free quota or review duration is not guaranteed.

## User's own account

GUI (first local run):

1. Download WeChat DevTools (current Stable): https://developers.weixin.qq.com/miniprogram/dev/devtools/download.html . Use an installed IDE compatible with the project. If a documented compatibility issue requires a version change, verify the project with the selected version.
2. Get an AppID for phone preview and publishing: register a mini program at mp.weixin.qq.com → "Development Management → Development Settings → Developer ID"; the AppID starts with wx. A placeholder such as `touristappid` is sufficient for source/compile checks, and [desktop validation](desktop-validation.md) may allow local IDE rendering without a publishable AppID. Do not present that local validation identity as the delivered project's publishing identity or promise a fixed registration duration.
3. IDE → Import Project → select the delivered source directory → fill in the AppID; the account type must be "Mini Program". Choosing a mini-game account makes the IDE change compileType to game and report a missing game.json (recovery steps in pitfalls-faq.md).
4. Verify rendering in the simulator → preview (scan the code on a real phone) → upload; afterwards, in the public platform's version management, choose a trial version or submit for review, and release after approval.

When delivering a source package, write a README.md at the project root covering at least five items: the IDE download URL (current Stable), the import directory level (the layer containing project.config.json), AppID notes (a placeholder supports source/compile; local IDE rendering follows the bounded desktop validation routes; phone preview needs an authorized ID), the account-type reminder (must choose Mini Program, not Mini Game, or game.json errors), and real-phone preview and go-live steps. Distribute it with the zip. The GUI path does not require handing a CI upload key to the agent.

CI: an admin generates a code upload key in the public platform under "Development Management → Development Settings → Mini Program Code Upload" and configures the egress IP allowlist. Keep the private key outside the project, referenced via `--key` or `WX_PRIVATE_KEY`; never write it into chat, source, logs, or archives. The Web sandbox prefers a fixed egress/authorized proxy; never auto-disable the allowlist.

In the Web sandbox the project directory behaves like any ordinary path: guide the user to upload the .key file as an **attachment** (never paste its content into chat); the file lands in the sandbox's session upload directory — which is **outside the project directory**. preview.js's "key must be outside the project" check is evaluated against the real sandbox path, and the key must never be placed inside the project directory. The agent only references the path and never reads the content into context. That key carries code-upload permission: after preview/upload completes, remind the user to reset or revoke it under "Development Management → Development Settings → Mini Program Code Upload Key", and recommend keeping the IP allowlist in daily use (when the sandbox egress IP is not fixed, allow it or route through a fixed proxy).

```bash
python3 "<skill-dir>/scripts/run.py" preview "<project-dir>" --appid <appid> --key "<external-key-path>" --out "<delivery-dir>/preview.jpg"
```

Credential precedence: flag, environment variable, in-project appid. The script no longer reads preview.credentials.json inside the project; existing users should move the private key outside the project and pass the path explicitly. After the QR code is generated you may say "preview code generated"; if the page was not actually run, rendering is still marked unverified.

Upload uses the project's existing CI/IDE tooling or the official `ci.upload` API with the real account, external key, and version number; this skill's compile.js output is for checking only, not a directly releasable package. External writes are limited to the account, version, and operation stage the user authorized; authorizing a preview is not authorizing a release.

## Platform-type third-party authorization (product integration direction)

WeChat Open Platform supports delegated development/review/release after admin authorization: [authorization flow](https://developers.weixin.qq.com/doc/oplatform/Third-party_Platforms/2.0/Before_Develop/Authorization_Process_Technical_Description.html), [commit](https://developers.weixin.qq.com/doc/oplatform/openApi/miniprogram-management/code-management/api_commit), [release](https://developers.weixin.qq.com/doc/oplatform/openApi/miniprogram-management/code-management/api_release).

The regular path: platform obtains authorization and the corresponding permission set → develop template / upload draft → template library → commit → submitAudit → review result → release. Standalone projects may additionally evaluate directCommit per the official third-party development docs; account permissions and the real package-upload flow must be verified — never claim integration based on a mock.

The product needs persistent authorization tokens, a callback service, credential isolation, and review-status management; a single ad-hoc sandbox is none of these. Do not add a default-off, non-working MCP to claim one-click release support when credentials are missing.
