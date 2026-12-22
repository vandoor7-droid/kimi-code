# Mobile artifact delivery

Read when writing the final iOS/Android handoff. Report the current source location, compiled artifact, tested behavior, and remaining gaps. Use package/version/signature evidence from the actual build, reusing current build/verifier receipts when they contain it; measure only missing information needed for this delivery. Do not guess values or substitute old evidence.

## File cards

For source-only delivery without an APK, link the completed project/source archive instead. After packaging, run `check_environment.py <platform> --purpose <same-purpose> --project "<source-project>" --register --artifact "<delivered-file>"` in a separate tool call. The report's `context.artifacts` explicitly binds the delivered file to its project even when it is a sibling ZIP. Repeat `--artifact` for multiple files and retain the artifact paths in subsequent setup/recheck calls. Registration does not probe the host; Work owns platform readiness and schedules checks. Do not fabricate an APK or infer association from archive names. Work permits a checklist on `.xcodeproj`, APK, or verified Android/WeChat project ZIPs only; other attachments keep ordinary file cards. In one answer, each project has one checklist entry (APK preferred over Android source; WeChat source preferred over compiled ZIP).

Always include a Markdown file link to the absolute `.xcodeproj`/`.xcworkspace` path for iOS or APK path for Android. Give the iOS project root too: Xcode metadata needs sibling source/assets and is not a self-contained source download. A simulator `.app`/ZIP cannot be installed on an iPhone. A debug APK is a test installable, not store publication.
For Android after device verification, use the verifier receipt's `apk` path for both the file card and preview; it is the APK that was installed, and its filename comes from the build output.

Follow the shared SKILL delivery gate: iOS needs a current, correctly bound frame. If browser interaction is unverified, report that limitation and use native handoff for remaining checks instead of automatically discarding a working preview. Both iOS and Android may retain a current visual preview with input limitations labeled. Untested business features must be disclosed separately. The optional Kimi Work artifact integration binds an explicit artifact path plus URL to that file's Preview action. Pair an iOS preview with the `.xcodeproj` or `.xcworkspace` source project, never with the simulator `.app` build directory. Pair an Android preview with the delivered APK. Put an inline-code absolute artifact path immediately before the named Markdown localhost link, with no intervening text, parentheses, or other path. Use ordinary Markdown, not a code fence:

Source project: `/absolute/path/MyApp.xcodeproj`
[Preview MyApp on iOS](http://127.0.0.1:PORT/p/SESSION_TOKEN/)

Also include a Markdown file link to that same artifact path in the delivery-file section. Replace both placeholders with the real path and URL returned by the helper. Do not create a separate file link or card for a simulator `.app` directory: if useful, report its path as plain text. Saying the preview is open in the side panel does not create the file card's button. Without the integration, the named localhost link still provides plugin-only access.

If current frames/target are unavailable or unsafe, deliver the file link without a preview URL and state why. For either platform, if frames work but an input route is unverified or unsupported, retain the link and label that limitation; do not call it fully interactive. Do not fabricate an entry or promise a historical card updates when a session URL changes. On a rebuild, pair the current artifact with the latest verified helper URL in the new answer; never rewrite historical answers.

## Installation and evidence

Distinguish compilation, installation/launch, rendered screen, actual interactions, and physical-device testing. They prove different things. A source-only handoff must disclose the unavailable build tool and user-accepted verification gap.

Screenshots captured for visual or interaction checks are internal evidence. Do not attach or link them in the user-facing delivery unless the user requests screenshots or a specific image is itself a requested deliverable. Summarize the verified behavior and remaining gaps in words instead.

Give opening/install instructions relevant to the user's device. Do not uninstall an existing package on a signature conflict without considering its data. Export a simulator ZIP only if requested; portable source delivery must include the project root's required files.
