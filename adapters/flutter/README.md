# DroidBridge debug for Flutter

Debug only Flutter adapter for the DroidBridge debug SDK. Android only.
It sends Dart logs and handled Dart errors into the same event stream
the native SDK already records, so they reach the DroidBridge companion
on the phone and then the desktop and agent tools, next to native
crashes, lifecycle, performance and network records.

Version 0.3.0-alpha.8, matching the debug SDK coordinate of the same
version. This adapter is new and unproven. It has not been built with
the Flutter tool or run on a phone yet, see the status section at the
end.

## How release stays clean

A Flutter plugin is always part of the host app, release builds
included. There is no debug only plugin switch in Flutter. So this
package is built around that fact:

* The plugin Kotlin code holds no reference to any SDK type. It finds
  the SDK entry point by class name at runtime, through reflection,
  and calls it the same way.
* The plugin Gradle file depends on the SDK coordinate with
  `compileOnly` only. That puts the coordinate on the compile
  classpath and packages nothing. It must never become
  `implementation` or `api`, either one would ship the debug SDK in
  every release build of every host app.
* The host app brings the SDK in itself, with `debugImplementation`
  in its own app module. Debug builds then carry the SDK classes, the
  reflection lookup finds them, and calls work. Release builds carry
  no SDK classes, the lookup fails once, and every call is a safe no
  op that answers `false` or an unavailable relay state.
* The small plugin shim itself does ship in release builds. That is
  the honest remainder of the Flutter plugin model. It contains no SDK
  code, records nothing, opens no network connection, and its only
  trace of the SDK is one class name string. The plugin package is
  `com.droidbridge.flutter`, so a release APK scan for SDK classes
  under `com/droidbridge/debug` stays clean.
* On iOS, web, desktop and every other platform the Dart side answers
  `false` or unavailable without touching a channel. The same Dart
  code is safe to call everywhere.

`triggerNativeCrash` follows the same rule. It only fires when the SDK
classes are present, so a release build can never be crashed through
this API.

## Setup

The package is not on pub.dev. Add it from this repository. A path
dependency while working inside the repo:

```yaml
dependencies:
  droidbridge_debug:
    path: ../adapters/flutter
```

Adjust the path to where the repo sits in your project. A git
dependency with a `path` entry works the same way.

Then the Android host app needs two Gradle pieces. First, the JitPack
repository, so the SDK coordinate resolves. In a current Flutter
project that lives in `android/settings.gradle.kts`, inside
`dependencyResolutionManagement`:

```kotlin
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.PREFER_SETTINGS)
    repositories {
        google()
        mavenCentral()
        maven { url = uri("https://jitpack.io") }
    }
}
```

Older projects that declare repositories in `android/build.gradle`
add the same `maven { url "https://jitpack.io" }` line there instead.
The repository line is needed at build time even for release builds,
because the plugin compile classpath resolves the coordinate. Resolving
is not packaging. The artifact only enters the APK through the next
line, and only for debug.

Second, the SDK itself, in `android/app/build.gradle.kts`:

```kotlin
dependencies {
    debugImplementation("com.github.royshubham305.usb-connect:droidbridge-debug:0.3.0-alpha.8")
}
```

Groovy projects use the same line without the parentheses style of
Kotlin, `debugImplementation "com.github.royshubham305.usb-connect:droidbridge-debug:0.3.0-alpha.8"`.

Pin the exact alpha version. Do not use a moving version, and keep the
plugin version and the SDK coordinate version the same.

If the app minifies its debug build, the consumer rules shipped with
the plugin keep the SDK entry point name, so the reflection lookup
still finds it. Normal debug builds do not minify and need nothing.

## Use

```dart
import 'package:droidbridge_debug/droidbridge_debug.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  DroidBridgeDebug.installErrorHandlers();
  await DroidBridgeDebug.setBuildLabel('checkout fix');
  runApp(const MyApp());
}
```

API surface, every call safe on every platform and build type:

* `installErrorHandlers()` hooks `FlutterError.onError` and
  `PlatformDispatcher.onError`, captures each error, and chains to the
  handlers that were there before, so existing reporting keeps
  working. The platform handler returns the previous result, or
  `false` when there was none, which keeps default behaviour. Calling
  it twice does nothing the second time.
* `log(level, tag, message)` records one log line. Levels are
  `DroidBridgeLogLevel.verbose` through `.error`.
* `captureError(error, stackTrace, message:, source:)` records a
  handled Dart error with its stack text. It lands as a handled error
  record, never as a native crash.
* `setBuildLabel(label)` labels events with a name you pick.
* `relayState()` returns availability, the relay state word
  (`companion_missing`, `waiting_for_approval`, `connected`,
  `revoked`, `incompatible`, or `unavailable` when the SDK is absent),
  and delivered and waiting counts.
* `sendNow()` asks the relay to try sending waiting events now.
* `setPerformanceEnabled(enabled)` turns performance samples, the
  freeze watchdog and frame summaries on or off.
* `recordNetwork(method:, url:, statusCode:, durationMs:, ...)`
  records one network call your app made. Only method, host and path
  are kept, with query values stripped by the SDK.
* `isAvailable()` tells whether the SDK is present in this build.
* `triggerNativeCrash()` crashes the app on purpose for testing the
  crash path, debug builds with the SDK only. The crash record is
  relayed on the next launch.

Every method except `installErrorHandlers` returns a future. `true`
means the SDK was present and accepted the call. `false` means no op,
for any reason, wrong platform, release build, missing Gradle line, or
a platform error. Nothing throws.

## Approve the app in the companion

Recording works as soon as the debug build runs. Sending does not.
Events stay on the phone until you open the DroidBridge companion,
find this app in the Debug apps section, and approve it. Until then
`relayState()` reports `waiting_for_approval` and the waiting count
grows. After approval, events copy to the companion over the phone
hotspot path the SDK already uses, and from there to the desktop and
agent tools. Revoking approval in the companion stops sending again.

## Never send secrets

Log messages, error text, build labels and network records are stored
on the phone and copied to the companion after approval. Never pass
passwords, tokens, authorization headers, request or response bodies,
or personal data through this API. `recordNetwork` has no field for
headers or bodies, keep it that way in your own calls too. Query
values in a URL are stripped by the SDK before storage, but a secret
should not be in the call in the first place.

## Check a release build yourself

Build the release APK and scan it for SDK classes. The repo root has
`scripts/check-release-apk.sh` for exactly this, and the minimal
sample shows a Gradle task version of the same check. The markers are
the SDK class path `com/droidbridge/debug` and `DebugInitProvider`.
The plugin shim under `com/droidbridge/flutter` and the class name
string are expected in release and are not SDK code. If the scan finds
an SDK marker, someone changed `debugImplementation` to
`implementation`, or the plugin dependency was raised from
`compileOnly`. Fix that before shipping.

## Example

`example/` holds the Dart side of a small host app with a button for
each API call. It is a skeleton, not a generated project, see
`example/README.md` for the steps to give it Android folders and the
two Gradle lines.

## Status, stated plainly

Unproven. The build machine for this stage had no Flutter or Dart
tool, so `flutter test`, `flutter analyze` and an example build have
not run. Dart unit tests for channel payloads and error handler
chaining live in `test/` and are ready to run. A static check script
in `tool/` verifies the invariants that can be checked without the
Flutter tool, channel name agreement between Dart and Kotlin, method
name agreement, no SDK import in the plugin, and `compileOnly` as the
only SDK dependency scope.

Also unproven: the public JitPack route for the 0.3.0-alpha.8
coordinate, until a clean outside build resolves it after the tag, and
the whole path on a real phone, install the example debug build,
approve it in the companion, and see a Dart log, a handled Dart error
and a test crash reach the desktop. Until those run, treat this
adapter as a candidate, not a proven feature.
