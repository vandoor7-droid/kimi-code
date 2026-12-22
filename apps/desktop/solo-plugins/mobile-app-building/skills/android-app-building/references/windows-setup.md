# Windows Android toolchain

Use [Android Studio's Windows installer](https://developer.android.com/studio/install.html) and its Setup Wizard to install an SDK platform, matching Build Tools, Platform Tools, and the emulator only if a virtual device is needed. For a physical Android phone, Platform Tools and USB debugging suffice for device verification; do not download a system image solely because a phone is connected. Check the project's Gradle/AGP requirements before choosing JDK and SDK versions. The official [SDK tools reference](https://developer.android.com/tools) describes the packages.

In PowerShell, set `JAVA_HOME` and `ANDROID_HOME` only if discovery does not find the installed JDK or SDK. A standard SDK location is `$env:LOCALAPPDATA\Android\Sdk`. Use an available Python 3 interpreter: `py -3` when the Windows launcher exists, or the bundled Kimi Code Python executable if it does not. Resolve the installed skill directory and invoke scripts with quoted absolute paths. For an interpreter executable path, PowerShell uses the call operator:

```powershell
& "<python-executable>" "<skill-dir>\..\mobile-app-preview\scripts\check_environment.py" android --purpose build --project "<project-root>"
# Only before installation/preview, in a separate tool call:
& "<python-executable>" "<skill-dir>\..\mobile-app-preview\scripts\check_environment.py" android --purpose device --project "<project-root>"
```

These checks start no emulator. Keep each JSON report in its own tool result for the Work checklist. Missing build tools do not block generating source; defer compilation/preview until configuration and a fresh report confirm the relevant prerequisites. Missing device tools do not block compilation. A project must include its own `gradlew.bat`. If an emulator is desired and its prerequisites are ready, create an AVD in Android Studio's Device Manager, select it using the same project owner in every subsequent command:

```powershell
& "<python-executable>" "<skill-dir>\scripts\emulator-ensure.py" --inventory --preview-owner "<project-root>"
& "<python-executable>" "<skill-dir>\scripts\emulator-ensure.py" <available-avd-name> --preview-owner "<project-root>"
# For an already attached device, replace the AVD name with --serial <task-serial>.
```

Browser validation does not need `--window`; add it for native-only emulator selection, not a physical phone. Check [Windows emulator acceleration](https://developer.android.com/studio/run/emulator-acceleration) if boot fails.

Native Windows code path is testable but is not proof of a specific host's installed tools, virtualization support, IDE trust prompts, or rendered UI. Record the actual version, build log, APK hash, selected device serial, screenshot, and interactions for this task.

For a 300-second execution limit, keep emulator selection, compilation and installation/verification in separate tool calls. A completed build must not be repeated because a later stage timed out. After selecting the owned device:

```powershell
& "<python-executable>" "<skill-dir>\scripts\native-build.py" "<project-root>"
# Use the actual apk and package from BUILD_OK, with a fresh evidence prefix:
& "<python-executable>" "<skill-dir>\scripts\apk-verify.py" "<built-APK>" <package> "<new-evidence-prefix>" --serial <task-serial> --preview-owner "<project-root>"
```

`apk-verify.py` shares a 240-second budget across preparation, install, capture and preview; `--timeout` overrides it only when the caller allows more time. A slow optional UI-tree capture is marked unavailable. `VERIFY_STAGE` identifies completed stages. After a timeout, inspect the last completed stage and current device state; continue only from new evidence under the shared recovery rule. Do not repeat compilation or infer a browser failure before preview-start. A deferred native fallback is a separate device-window call, not permission to restart verification from scratch.
