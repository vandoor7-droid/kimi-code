# Signing, delivery, and release

Development verification needs no store account. Debug APKs are signed automatically with the development key and can be test-installed; never call one a production store build. An APK installs directly; an AAB needs the store or bundletool to generate device APKs.

Production releases keep the existing applicationId, versionCode, and signing strategy; do not change an existing app's signature, and do not ship production versions with shared test passwords or temporary keys. Keep signing keys, passwords, and store account credentials outside the project or in an existing secure credential facility — never in build.gradle, logs, source zips, or chat. When delivering source to the user, check for keystores, local.properties, caches, and credentials; do not recursively package the whole working directory.

When production signing is needed, use the user's own keystore/alias with the current Gradle signingConfig, injecting passwords through the environment or an existing secret store. Run apksigner verify against the final APK; use the corresponding signing/verification tools for an AAB. Key backup and Play App Signing's app signing key / upload key management are different things — do not loosely claim that losing any key means updates are impossible forever.

Google Play release additionally requires a developer account, the current target API/policy, listing materials, and review; perform upload/submission as the task authorizes and report the actual result. References: [App signing](https://developer.android.com/studio/publish/app-signing), [command-line builds](https://developer.android.com/build/building-cmdline), [target API requirements](https://support.google.com/googleplay/android-developer/answer/11926878). Do not treat the template's targetSdk as the current release threshold.

Cloud previews like Appetize mean uploading the APK to a third-party service; use them only when the task includes this step and authorized credentials exist. The current script supports APPETIZE_API_TOKEN; no fixed free quota or anonymous upload is promised. A successful external upload still does not mean the app's interactions were tested.
