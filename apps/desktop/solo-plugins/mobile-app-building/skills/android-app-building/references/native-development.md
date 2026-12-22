# Native projects: read when creating or modifying

First read the project docs, the Gradle wrapper, modules/variants, and the existing UI stack. Kotlin/Java and View/Compose are all fine to keep; do not rewrite an existing project to fit the template. Ordinary XML library attributes use `xmlns:app="http://schemas.android.com/apk/res-auto"` with the corresponding dependency declared.

For a new project, choose the native UI and module structure that fit the request. The Kotlin/Material View single-Activity configuration in [minimal-android-project.md](minimal-android-project.md) is a tested View option when its scope fits, not a default over Compose; its AGP 8.9.1 / Gradle 8.11.1 / Kotlin 2.0.21, compile/targetSdk 34, minSdk 26, and JDK 17 versions are a compatible baseline, not a requirement for every project or a guarantee of meeting store target-API requirements. Check the actual project and release requirements before choosing versions. Configure Compose per its Kotlin/compiler compatibility requirements.

```bash
# Generate source even when the toolchain is missing. Only after the shared
# environment report's required build checks are ready, build the project:
bash "<skill-dir>/scripts/native-build.sh" "<project>"
# --offline works once dependencies are cached. For an approved mirror,
# configure Gradle as described in toolchain-setup.md; there is no --mirror flag.
```

Only `:app:assembleDebug` runs by default, reading that variant's output-metadata.json. Other layouts, e.g. `--task :mobile:assembleDemoDebug --metadata mobile/build/outputs/apk/demo/debug/output-metadata.json`. Multiple split APKs are handled per the project's install/distribution scheme; do not pick one arbitrarily. Custom build systems use their own commands directly.

A build-only request needs no device. For acceptance, pass `--verify` explicitly (serial may be omitted only for one ownership-compatible emulator; a physical phone always needs an explicit serial), or pass a new screenshot prefix with `--serial`. Check the launch Activity, the UI, and the target interactions; record the real results. Do not misreport a build failure because of a device/screenshot failure, nor claim rendering success because the build succeeded.

[Command-line builds](https://developer.android.com/build/building-cmdline), [Android layouts](https://developer.android.com/develop/ui/views/layout/declaring-layout), [AGP compatibility](https://developer.android.com/build/releases/gradle-plugin).

The template's Gradle wrapper JAR matches the official 8.11.1 SHA-256, and the distribution ZIP is verified with distributionSha256Sum; the upstream LICENSE/NOTICE ship with the wrapper. When upgrading, update the JAR, properties, and checksums together — see [Gradle Wrapper](https://docs.gradle.org/current/userguide/gradle_wrapper.html) and the [official checksums](https://gradle.org/release-checksums/).
