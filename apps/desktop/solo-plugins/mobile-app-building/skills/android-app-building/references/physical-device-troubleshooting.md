# Physical Android device connection and installation

Read only when a phone is missing, unauthorized, or refuses installation. Check the actual device and OS version before giving brand-specific settings; labels and restrictions change. The user must enable developer options and approve debugging on the phone.

Triage in order: try a data-capable cable and another port; enable developer mode and USB debugging; replug to retrigger the phone's "Allow USB debugging?" prompt; then check whether phone-assistant software is holding ADB. Use `adb kill-server` only as a last resort because it drops other tasks' sessions and emulators.

Common developer-mode paths (give only the matching device's path, and confirm against its current settings):

| Brand | Typical path |
|---|---|
| Huawei/Honor (HarmonyOS) | Settings → About phone → Build number → System & updates → Developer options → USB debugging |
| Xiaomi/Redmi (MIUI/HyperOS) | Settings → My device → All specs & info → OS version → Additional settings → Developer options → USB debugging; some versions also require "Install via USB" |
| OPPO/OnePlus (ColorOS) | Settings → About device → Version info → Build number → Additional settings → Developer options → USB debugging |
| vivo/iQOO (OriginOS) | Settings → System management → About phone → Version info → Software version → System management → Developer options → USB debugging |
| Samsung (One UI) | Settings → About phone → Software information → Build number → Developer options → USB debugging |
| Pixel/stock | Settings → About phone → Build number → System → Developer options → USB debugging |

For an install error, check the actual reason: signature mismatch, version downgrade, OS below `minSdk`, insufficient storage, vendor restrictions, or "install unknown apps" authorization. Never automatically uninstall an old package: doing so may erase user data. Ask the user to handle any phone-side authorization; a connection failure does not invalidate a successful APK build.
