# Use only when web delivery is explicitly accepted

A PWA is a hosted website; a WKWebView wrapper and a native app are different products. "Wrapping a web page" still requires an explicit goal — never silently turn a request for an IPA into a Home Screen bookmark.

`bash "<skill-dir>/scripts/new-pwa.sh" "<empty-directory>" "<display-name>" '#3F6AF5'` generates the page/manifest/service worker and placeholder icons, with subpath hosting support. After implementing real functionality, verify networking, caching, updates, and interactions over local HTTP in a browser; three HTTP 200s do not prove iPhone install/offline behavior.

Only when the task authorizes hosting, deploy to the user-specified HTTPS site, then verify "Add to Home Screen" in the target device's browser per its own flow. External assets, APIs, login, and dynamic data need their own offline strategy. Do not claim that every browser/OS version supports the same entry points or hardware capabilities.
