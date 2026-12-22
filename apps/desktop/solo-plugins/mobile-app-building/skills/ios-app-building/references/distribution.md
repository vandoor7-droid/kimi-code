# Signing and distribution

Determine the user's goal and existing authorizations first, and continue whatever implementation/build work is possible. Without an account, do not ask for passwords; with an authorized account, certificates, profiles, and devices in place, on-device/release artifacts can be prepared and verified — the agent is not limited to "only ever giving tutorials". Actual uploads and releases are performed within the task's authorization.

| Artifact | How the user uses it | Boundaries |
|---|---|---|
| Xcode source project | Open the workspace/project and keep developing | Not a verified installable app |
| iOS Simulator .app | simctl install/launch against a specified UDID | Cannot be double-clicked as a Mac app; renaming the suffix does not make it installable on an iPhone |
| Device .app / IPA | Signing/provisioning profile matching the device and distribution method | Verify the exported package's signing and installation on the intended device |
| .xcarchive | Export via Xcode Organizer or xcodebuild -exportArchive | An archive itself is not a phone-installable package |
| PWA | Add to Home Screen from an HTTPS site | Constrained by WebKit/browser capabilities; not a native IPA |

For on-device development, use the user's configured Xcode Team and build/Run on authorized devices; free-account expiry and entitlement limits follow Apple's current rules — no sideloading tool is guaranteed to bypass signing requirements. Never ask the user to paste passwords, private keys, or full provisioning contents into chat.

TestFlight/App Store: check the scheme, Release configuration, Bundle ID, version numbers, capabilities, privacy declarations, and target SDK requirements; produce the distribution package through the Xcode archive/export flow with the current export options. Keep logs and verify signing/artifact metadata — a successful upload is not App Review approval. Account fees, tester quotas, and review times are not fixed promises.

An existing project's entitlements, team, and bundle id are never overwritten for template convenience.

[Apple distribution documentation](https://developer.apple.com/documentation/xcode/distributing-your-app-for-beta-testing-and-releases), [command-line archive/export](https://developer.apple.com/library/archive/technotes/tn2339/_index.html).
