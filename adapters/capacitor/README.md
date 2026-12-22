# DroidBridge Capacitor adapter

Version 0.3.0-alpha.8. Stage 12 of the DroidBridge debug engine.

This package lets a Capacitor app send logs, JavaScript errors, relay
state and network records into the same debug loop as a native Kotlin
app. Events land in the DroidBridge debug SDK inside your debug build,
then move to the companion app on the phone once you approve your app
there, then to the desktop Debug page and MCP over the phone hotspot.

Release builds carry no SDK code. The Android plugin in this package
stays in the app, but it reaches the SDK by reflection and quietly
does nothing when the SDK is absent. On web every call falls back to
the console or a quiet no operation.

## Setup

Install the package in your Capacitor app. Until the package is
published to npm, install it from a local path or a packed tarball of
this folder.

```bash
npm install @droidbridge/capacitor
npx cap sync android
```

`cap sync` finds the Android plugin through the `capacitor` field in
package.json and registers it for you. No manual registration call is
needed in a standard Capacitor app. If your host app registers plugins
by hand instead, register the class
`com.droidbridge.capacitor.DroidBridgePlugin`. Its plugin name is
`DroidBridge`, which is the name the JavaScript side looks up.

Then add the debug SDK to your Android app. This is the one line that
matters, and it must stay on `debugImplementation`. In
`android/app/build.gradle`:

```groovy
dependencies {
    debugImplementation 'com.github.royshubham305.usb-connect:droidbridge-debug:0.3.0-alpha.8'
}
```

Gradle also needs the JitPack repository to resolve that coordinate.
Add it in the repositories block your project already uses for the app
module, usually the root `android/build.gradle` allprojects block:

```groovy
maven { url 'https://jitpack.io' }
```

The adapter plugin itself declares both Capacitor Android and the SDK
as `compileOnly`, so it links against neither at runtime and pulls no
SDK code into your release build. Your debug line above is the only
route by which SDK classes enter any build, and Gradle keeps them in
debug variants only.

The adapter needs API 26 or higher, matching the SDK floor.

## Use

```ts
import { DroidBridge } from '@droidbridge/capacitor';

DroidBridge.installErrorHandlers();
DroidBridge.setBuildLabel('checkout flow test');
DroidBridge.log('INFO', 'App', 'App started');

try {
  await checkout();
} catch (error) {
  await DroidBridge.captureError(error, { source: 'checkout' });
}

const state = await DroidBridge.relayState();
await DroidBridge.sendNow();
await DroidBridge.setPerformanceEnabled(false);
await DroidBridge.recordNetwork({
  method: 'GET',
  url: 'https://example.com/health',
  statusCode: 200,
  durationMs: 42,
});
```

What each call does:

* `log(message)`, `log(level, tag, message)` or `log(options)` sends
  one LOG event. Levels are VERBOSE, DEBUG, INFO, WARN and ERROR.
* `captureError(error, options)` turns an Error, a string or any
  thrown value into a message plus stack payload and sends it.
  `captureMessage(options)` sends a payload you built yourself.
* `installErrorHandlers()` listens for window `error` and
  `unhandledrejection` events and captures each one. Installing twice
  on the same window does nothing the second time. It returns a
  function that removes the listeners.
* `setBuildLabel(label)` names the build in every event that follows.
* `relayState()` returns the SDK relay state word plus delivered and
  waiting counts. `available` is false on web and in release builds.
* `sendNow()` asks the SDK relay to try sending waiting events now.
* `setPerformanceEnabled(enabled)` turns SDK performance samples, the
  freeze watchdog and frame summaries on or off.
* `recordNetwork(options)` records one call your app made. The SDK
  keeps only method, host and path and strips query values. Never
  pass headers, bodies or tokens, they have no field to land in.
* `triggerNativeCrash(message)` is debug only. It throws an uncaught
  native exception so crash capture can be proven end to end. It
  rejects on web and in release builds. Never ship a button that
  calls it to real users.

Every call except `triggerNativeCrash` is safe in any build. In a
release Android build the plugin is present but the SDK is absent, so
calls resolve quietly and `relayState()` reports `available: false`.

JavaScript errors use the SDK
`captureMessage(message, stackTrace, source)` entry point by
reflection and arrive as handled error events in alpha 8 debug builds.
With an older SDK that lacks that method, the adapter falls back to an
ERROR log carrying the message, source and stack text.

Native crashes, lifecycle, performance, freeze and frame events come
from the SDK itself once it is in the debug build. The adapter adds
the JavaScript side on top and does not reimplement any of that.

## Release check

Before shipping, prove the SDK stayed out of the release APK. Build
the release variant, then run the repo check from the usb-connect
root:

```bash
scripts/check-release-apk.sh path/to/app-release.apk
```

It searches the dex entries for SDK class markers in slash form,
`com/droidbridge/debug` and `DebugInitProvider`, and fails if either
is present. The adapter plugin class
`com/droidbridge/capacitor/DroidBridgePlugin` is expected in release
and is not a failure. One string to not confuse with a leak: the
plugin holds the dotted name `com.droidbridge.debug.DroidBridge` as a
reflection lookup string. That is a name, not SDK code. The slash
form class marker is the check that counts, and it must be absent.

If the check fails, the SDK line was added with `implementation`
instead of `debugImplementation`. Fix the line and rebuild.

## Example

The `example` folder holds a plain web page that calls every method.
Copy it into the web source of a Capacitor app that has this package
installed. See `example/README.md`.

## Tests and build

```bash
npm test
```

The tests run on plain `node:test` and cover the web fallback plus
the log and error payload rules. They need no Capacitor install
because the payload logic lives in `src/web.ts` with no Capacitor
import.

TypeScript sources live in `src`. The shipped JavaScript in `dist` is
hand maintained to mirror them because this repo has no local
TypeScript compiler yet. Where TypeScript is installed,
`npm run build` compiles `src` into `dist` and the hand maintained
copies should be dropped.

## What is not proven yet

This adapter has not run inside a real Capacitor app on a phone. The
Kotlin plugin has not been compiled against Capacitor Android in this
repo, `cap sync` registration has not been exercised, the JitPack
coordinate for alpha 8 has not been resolved by a clean outside
build, and no event has travelled from a Capacitor app through the
companion to the desktop. The web tests prove payload logic only.
Treat the whole native path as unproven until a debug build on a
phone shows a log, a JavaScript error and a test crash in the
companion with the app approved there, and the release check above
passes on the matching release APK.
