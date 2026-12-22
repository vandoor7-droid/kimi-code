# Project and Implementation: read when scaffolding or explaining WeChat differences

First read the existing `project.config.json` for `miniprogramRoot`, `compileType`, `setting`, and `packOptions`. The source root may be `./`, `miniprogram/`, or framework output; never assume a fixed directory. Taro/uni-app projects first generate the WeChat target with their own build command, then pass the project directory containing project.config.json to CI.

For a new native project, generate the minimal structure in an empty directory (app.json/app.js/app.wxss + pages/); set the project name and home page. A page usually consists of same-named JS/JSON/WXML/WXSS files; register new pages in app.json — the first entry is the default home page. Keep the user's own AppID. A placeholder supports source generation and static compile checks; local IDE rendering is conditional on the [desktop validation routes](desktop-validation.md), not on the placeholder alone.

WeChat-specific differences:

- WXML uses mini program components and syntax such as `bindtap` and `wx:for`; rendering data updates through `setData`, and event data is read from the actual event fields.
- Never touch the browser DOM directly in the mini program logic layer; WeChat login, payment, and native components cannot be verified with an H5 mock.
- rpx expresses screen-width proportion (750rpx is the screen width); combine it with px, percentages, and the safe area as the layout requires, and follow the existing design system.
- Local demos may use wx storage; cross-user data needs a real backend and permission design. Timers/subscriptions should be cleaned up with the page lifecycle.
- Authorization conditions differ between user-side network requests and platform APIs; verify domains, permissions, and privacy declarations for the interfaces you use.

This skill's toolchain lives outside the project to avoid modifying the user's package.json or mixing into business dependencies. An existing project's node_modules is usually not upload content; required npm dependencies should produce miniprogram_npm through its build flow — do not delete business build output just to exclude the toolchain.

Source packaging includes by default miniprogramRoot, the optional cloudfunctionRoot, and the project root's project.config.json, package/lock files, README, and tsconfig. Framework projects must explicitly `--include src --include config` etc. for the actual source directories, and review the output manifest; assets of unknown formats are not included automatically — add them explicitly with `--include <specific file path>`; credential and archive filtering still applies. Do not deliver a build directory as the complete framework source.
