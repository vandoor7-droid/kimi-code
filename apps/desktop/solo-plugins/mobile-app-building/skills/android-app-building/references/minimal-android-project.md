# Minimal Android project

A new single-Activity Kotlin/View project can use the baseline below. This is one option, not the default UI stack: preserve existing projects and choose View or Compose for the brief. Compose projects need their own compatible compiler plugin and dependencies.

```text
settings.gradle.kts             (pluginManagement + dependencyResolutionManagement repos google()/mavenCentral(); rootProject.name; include ':app')
build.gradle.kts                (root: plugins { alias(libs.plugins.android.application) apply false; alias(libs.plugins.kotlin.android) apply false }; baseline uses Gradle 8.11.1 / JDK 17)
gradle/libs.versions.toml        (shared plugin and SDK versions; see below)
gradle.properties               (org.gradle.jvmargs, android.useAndroidX=true, kotlin.code.style=official)
app/build.gradle.kts            (plugin aliases below; compileSdk from the catalog; defaultConfig { applicationId "<real.package>" minSdk 26 targetSdk 34/35 }; Java/Kotlin targets both 17; viewBinding optional; dependencies chosen for the actual UI)
app/src/main/AndroidManifest.xml (single LAUNCHER activity, android:theme="@style/Theme.<AppName>")
app/src/main/java/<pkg>/MainActivity.kt
app/src/main/res/layout/activity_main.xml
app/src/main/res/values/{strings.xml,themes.xml,colors.xml}
```

For new projects, keep AGP, Kotlin and SDK versions in the standard `gradle/libs.versions.toml` and reference them from the build scripts. Choose versions for the actual project and release requirements; these values illustrate this baseline. Preserve an existing project's layout instead of migrating it just for the checker.

```toml
[versions]
agp = "8.9.1"
kotlin = "2.0.21"
compileSdk = "34"

[plugins]
android-application = { id = "com.android.application", version.ref = "agp" }
kotlin-android = { id = "org.jetbrains.kotlin.android", version.ref = "kotlin" }
```

In `app/build.gradle.kts`:

```kotlin
plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
}
android {
    compileSdk = libs.versions.compileSdk.get().toInt()
}
```

The checker reads literal versions, this standard catalog, and unambiguous top-level integer constants used once in the same file. Dynamic calculations, custom catalog wiring and conflicting values remain unverified; do not replace them with guessed installation versions. On standalone Python older than 3.11 without `tomli`, full catalog aliases remain unverified; Work's managed Python supplies the standard TOML reader, so users need not install a parser.

For this Kotlin 2.0.21 baseline, align the Java and Kotlin bytecode targets; JDK 17 running Gradle alone does not set both. For any other toolchain, check the project's Gradle/AGP/Kotlin/JDK compatibility and choose matching targets instead of copying these values. Preserve existing project settings; for a new project whose installed tools cannot run the chosen stack, select a compatible stack or install the required tools alongside the existing ones, without replacing global tools or hiding an incompatible build runtime by changing only `jvmTarget`.

```kotlin
android {
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}
```

## Rules

- **applicationId must be the task's real package name** — a template/placeholder id left in build.gradle or the manifest is a delivery bug.
- **Theme consistency**: use system colors or an explicit palette that fits the brief. Check controls and system bars together in the rendered app; do not impose a custom palette just to remove defaults.
- **Gradle wrapper**: preserve an existing project's wrapper. For a new project using this baseline, copy the complete `<skill-dir>/assets/gradle-wrapper/` tree into the project, retaining `gradlew`, `gradlew.bat` and the nested `gradle/wrapper/` directory (JAR, properties, LICENSE and NOTICE). The JAR is binary; it is at `assets/gradle-wrapper/gradle/wrapper/gradle-wrapper.jar`, not directly under `assets/gradle-wrapper/`. On macOS/Linux, `cp -R "<skill-dir>/assets/gradle-wrapper/." "<new-project>/"` preserves the layout without JDK/SDK; on Windows use a recursive directory copy with the same layout. For another Gradle version, generate its matching wrapper only when a compatible JDK is available. Prefer `--offline` builds when dependencies are already cached.
- XML library attributes require the `app` namespace and the corresponding dependency. Diagnose the actual aapt2 error rather than removing valid attributes.
- For a mutable list in a View project, `ListAdapter` with `DiffUtil` handles update notifications when given a new list. It does **not** prevent recycled-control listener bugs: with either adapter, detach a toggle's old listener before programmatically rebinding its state, then attach the callback for the current item. A manual `RecyclerView.Adapter` must also notify inserts/removals/changes; changing only an empty-state view does not refresh list items. Compose lists instead use state-driven recomposition; do not add RecyclerView just because it appears in this reference.
- strings.xml escaping (aapt rules, verified by compile+link round-trip): wrap values containing quotes/apostrophes in outer double quotes, escape as `\'` and `\"`, escape `&` as `&amp;` — e.g. Alice\'s & "Notes" becomes `<string name="app_name">"Alice\'s &amp; \"Notes\""</string>`; resolution happens at compile time, no literal backslash on device.

## Sanity check after generating

Generate the source without waiting for JDK/SDK setup. Run the shared JSON environment check from the skill before compilation; execute the command below only when all required build checks are ready. Otherwise deliver source with compilation/preview pending environment configuration, then resume from that project after setup and a successful recheck.

```bash
bash "<skill-dir>/scripts/native-build.sh" "<project>"   # debug APK
```

If repeated generation attempts fail to build, say so plainly in the delivery note rather than silently switching stacks.

[Java and Kotlin targets](https://developer.android.com/build/jdks), [Compose compiler setup](https://developer.android.com/develop/ui/compose/setup-compose-dependencies-and-compiler), [ListAdapter](https://developer.android.com/reference/kotlin/androidx/recyclerview/widget/ListAdapter).
