# TWA: read when a website wrapper is explicitly required

The bundled Bubblewrap/expect shell workflow and temporary SSH tunnel helper support macOS/Linux only. On Windows, use native Android development by default. If TWA is explicitly requested, explain that this bundled workflow is unsupported; do not install its dependencies or run its scripts. The TWA environment report returns `unavailable` without probing dependencies. Do not run `tunnel.py` on Windows or install Unix locking shims to bypass its platform check.

A TWA displays a website in a supporting browser and depends on the site staying available; a missing native toolchain is not a reason to switch to TWA (TWA also needs a JDK/SDK). First confirm the wrapping scope the user asked for, the site's HTTPS, and domain control; check the [site requirements](pwa-requirements.md).

```bash
python3 "<skill-dir>/../mobile-app-preview/scripts/check_environment.py" android --purpose twa --project "<twa-dir>"
# KEYSTORE_PASS is provided from the current session's secure environment; it must be
# set explicitly, be at least 6 characters, and contain no newlines.
bash "<skill-dir>/scripts/twa-init.sh" <https-manifest-url> "<empty-twa-dir>"
bash "<skill-dir>/scripts/make-assetlinks.sh" "<twa-dir>" "<site-source-dir-you-are-authorized-to-modify>"
bash "<skill-dir>/scripts/twa-build.sh" "<twa-dir>"
```

init generates a signing key following the project's signingKey configuration; while the key stays in the project, **do not publish the whole TWA project directory or deliver it as a source zip**. Production releases use a user-controlled signing strategy — see [Signing and delivery](release.md). assetlinks merges with the site's existing records; afterwards the JSON still has to go live through the site's real deployment process — writing a local file is not deployment.

The scripts drive Bubblewrap through expect; a timeout or child-process failure aborts and keeps the diagnostics. Logs are redacted but should still be handled as private project information. A successful build must produce this run's signed APK/AAB. The APK is for installation, the AAB for the store; an AAB cannot be transferred to a phone and tapped to install.

Verify: `apk-verify.sh <signed.apk> <packageId> <new-screenshot-prefix> --serial <serial>`, then check the real pages and interactions. Inspect the public JSON and the browser's actual TWA behavior; do not substitute `pm get-app-links` output for full-screen verification.

## Temporary showcasing of a local site

Only open a tunnel when the task authorizes exposing site content to the public internet. Serve only the specified site directory; never use a TWA project containing a keystore or the workspace root as the HTTP root.

```bash
python3 -m http.server 8791 --bind 127.0.0.1 --directory <site-dir>
# in another process:
bash "<skill-dir>/scripts/tunnel-start.sh" 8791
# use the printed HTTPS URL; verify the response really belongs to the current site
bash "<skill-dir>/scripts/tunnel-stop.sh" 8791
```

State lives at `${XDG_STATE_HOME:-$HOME/.local/state}/android-app-building/tunnels/<port>.json`; never source the state file. Free tunnels are temporary services; once the domain changes, the host and association must be updated/rebuilt through Bubblewrap's supported flows — do not delete the existing keystore to start over. Production delivery depends on stable HTTPS hosting; no fixed tunnel lifetime is promised. If an anti-abuse page appears, confirm the destination site first; an interstitial page is not the finished result.

## Optional cloud preview

With an authorized Appetize account/token and a task that requires upload, use `bash "<skill-dir>/scripts/appetize-upload.sh" "<apk>" [note]`. Runs default to authenticated users only (authenticated); set `APPETIZE_RUN_PERMISSION=public` only when public sharing is explicitly wanted. Provide the token via APPETIZE_API_TOKEN or a private config file reference — never write it into the project or the chat. A successful upload still requires real run acceptance; a returned link is not verified interaction.
