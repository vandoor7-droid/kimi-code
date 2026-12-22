# Troubleshoot by actual symptom

| Symptom | Check and handle |
|---|---|
| env-check reports Bubblewrap missing, but the task is native | Use env-check.sh native; use device for APK-install-only work — do not install irrelevant tools |
| env-check finds the tools but the build fails | Read the build_log path returned by this run and the project's AGP/Gradle/JDK and compileSdk constraints; finding an SDK directory does not prove the dependencies are complete |
| Gradle has no network / daemon socket permission | Cached dependencies allow --offline; a local sandbox may forbid loopback sockets — run through the host's permitted permission flow; do not bypass permissions or switch to TWA |
| aapt2 cannot find app:* attributes | Check the res-auto namespace, library dependencies, and resource merging; isolate the failing resource if needed |
| No device / unauthorized / offline | Check USB debugging, user authorization, or the AVD; do not switch to another device to force a pass |
| Multiple devices | Specify --serial / AAO_SERIAL; screenshots and UI operations must use the same serial |
| Emulator does not appear / boot times out | Check logs, the system image, and acceleration; waits have an upper bound — never adb wait-for-device forever |
| App fails to launch | Check the APK's real package name and launcher Activity; read am start/logcat. A screenshot file's existence does not mean the app launched |
| Signature conflict | Confirm the old version's signature against the current artifact; protect data first — never uninstall automatically |
| Theme switch has no effect | Check whether configChanges=uiMode is declared without handling onConfigurationChanged; by default leave it to Activity recreation, or handle state/theme fully |
| Dialog disappears after input | The keyboard changed the layout and invalidated cached coordinates; re-fetch the UI tree or use type --focused |
| Chinese input fails | Use the browser’s supported Unicode route when available; native-only required Unicode input may need ADBKeyBoard with IME restoration — see the device guide |
| TWA shows a URL bar | Check the site and the browser's DAL verification on the real screen; `pm get-app-links` verified alone does not prove TWA full-screen |
| TWA temporary domain expired | After deploying on a fixed domain, rebuild the host configuration; an expired-tunnel APK is not a production build |
| Cloud preview 401 | Inspect the service's authentication error and verify the authorized credential and access requirements before retrying |

Historical investigations and screenshots do not prove the current APK/device is verified; record fresh evidence for this run.
