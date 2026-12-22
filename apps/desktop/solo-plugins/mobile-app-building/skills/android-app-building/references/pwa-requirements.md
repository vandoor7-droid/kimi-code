# TWA sites and Digital Asset Links

A TWA renders trusted website content in a browser that supports the capability — **it is not an ordinary WebView**. Site deployment, browser support, and the site/app association statement are all required; it does not automatically grant native background, Bluetooth, or other capabilities. [Official docs](https://developer.chrome.com/docs/android/trusted-web-activity)

Bubblewrap reads the manifest of a publicly reachable site with a valid HTTPS certificate. Prepare name/short_name, start_url, theme colors, standalone/fullscreen display configuration, and appropriate PNG icons (usually 192/512). pwa-icons.py only generates demo placeholders and refuses to replace existing icons unless explicitly run with `--force`; preserve existing brand assets. Check that the URL content and resources belong to this run's site, not just for HTTP 200.

Implement the Service Worker with real caching and invalidation strategies per the offline requirements; an empty fetch→cache fallback caches nothing automatically — "SW registered" is not "offline supported".

Digital Asset Links lives at `https://<host>/.well-known/assetlinks.json`, declaring `delegate_permission/common.handle_all_urls` for the android_app package name and the actual app signing certificate's SHA-256. Merge with the site's existing authorization records; do not overwrite other apps. With Google Play App Signing, use the actual distribution certificate, which may differ from the upload certificate.

Confirm the response is parseable JSON with the correct package name and certificate; a login page or tunnel interstitial fails even with HTTP 200. `pm get-app-links` checks Android domain association; TWA full-screen still needs observation on a real browser/device. Never claim that verified necessarily hides the address bar. [Association guide](https://developer.chrome.com/docs/android/trusted-web-activity/quick-start)
