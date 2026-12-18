# DroidBridge minimal sample

The smallest outside app that uses the debug SDK the way a real
developer would. One repository line in settings.gradle.kts, one
dependency line in app/build.gradle.kts, debug builds only.

## Build it

From the repo root, first publish the SDK to your local Maven repo:

```bash
cd android-companion
./gradlew :debug:publishToMavenLocal
```

The sample wrapper jar is not in git. Copy `android-companion/gradle/wrapper/gradle-wrapper.jar` to `examples/minimal-app/gradle/wrapper/` first, or use a system Gradle of the same version. Then build this sample. It resolves the exact published coordinate
from the local Maven repo, so the one line route is tested without
waiting on JitPack:

```bash
cd examples/minimal-app
./gradlew :app:assembleDebug :app:assembleRelease
./gradlew :app:verifyReleaseHasNoDebugSdk
```

The debug APK contains the SDK and its start provider. The release
APK contains neither, and the verify task fails the build if that
ever changes.

## Use it on a phone

Install the debug APK, open it once, then approve Minimal sample in
the DroidBridge companion Debug apps section. Tap Trigger crash,
reopen the app, and the crash reaches the companion, the desktop
Debug page and MCP, same as Test Lab.

## Public coordinate

After the alpha tag exists on GitHub, JitPack builds the same
coordinate from the tag and outside apps resolve it from
https://jitpack.io with no local publish step. Until a clean outside
build has resolved it that way, treat the public route as unproven
and use the release AAR asset or the local publish route above.
