# Third-Party Notices

This plugin ships the following bundled components:

## docx 9.7.1

- **Location:** `skills/kimi-word/vendor/docx/` (`index.js`, `package.json`, `LICENSE`)
- **Source:** npm registry package `docx` 9.7.1 (`dist/index.umd.cjs`, a
  self-contained UMD bundle with all dependencies inlined), from the
  upstream project [dolanmiu/docx](https://github.com/dolanmiu/docx).
- **License:** MIT — copyright (c) 2016 Dolan. The full license text is
  bundled at `skills/kimi-word/vendor/docx/LICENSE`.
- **Why vendored:** `scripts/docx.py` materializes this copy into the build
  script's `node_modules` so document creation works offline, without
  reaching for `npm install docx` on the user's machine.

## penpal 7.0.6

- **Location:** `skills/kimi-word/vendor/doc-k-embed/penpal.mjs` (license text in
  `skills/kimi-word/vendor/doc-k-embed/LICENSE`)
- **Source:** npm registry package `penpal` 7.0.6 (`dist/penpal.mjs`), from the
  upstream project [Aaronius/penpal](https://github.com/Aaronius/penpal).
- **License:** MIT — copyright (c) 2016 Aaron Hardy.

## @doc-k/embed-sdk 0.5.0

- **Location:** `skills/kimi-word/vendor/doc-k-embed/embed-sdk.js`
- **Source:** Moonshot AI internal package `@doc-k/embed-sdk` 0.5.0 (`dist/index.js`),
  the host-side SDK of the Kimi Word preview (doc-k); used only by `docx.py render`.
- **License:** proprietary, Moonshot AI (same owner as this plugin).
