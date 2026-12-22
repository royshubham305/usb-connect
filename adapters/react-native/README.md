# DroidBridge for React Native

Stage 11 adapter, version `0.3.0-alpha.8`. Android only.

This package lets a React Native app send logs, JS errors, network
records and relay state to the DroidBridge debug SDK running inside
the same app, so they reach the companion, the desktop Debug page
and MCP like any other SDK event. No cable, no ADB, no cloud.

How the safety works: the adapter native module ships in every
build, but it never links the SDK. It looks the SDK up by class
name at runtime, by reflection. The host app adds the SDK with
`debugImplementation` only, so a release build contains this small
adapter and no SDK code at all, and every call becomes a quiet
no-op. The same no-op behaviour covers iOS, web and tests, where
the native module is missing entirely. No adapter call ever throws
into your app code.

## Setup

The package is not on npm yet. Install it from this repo folder or
a packed tarball:

```bash
npm install /path/to/usb-connect/adapters/react-native
# or, from your app folder, a relative path works too
npm install ../usb-connect/adapters/react-native
```

Add the JitPack repository in `android/settings.gradle` (or
`settings.gradle.kts`), inside `dependencyResolutionManagement`:

```groovy
repositories {
    google()
    mavenCentral()
    maven { url "https://jitpack.io" }
}
```

Add the SDK to `android/app/build.gradle`, debug builds only. Pin
the exact alpha version, never a plus range:

```groovy
dependencies {
    debugImplementation "com.github.royshubham305.usb-connect:droidbridge-debug:0.3.0-alpha.8"
}
```

That one line is the whole SDK setup. The SDK starts by itself in
debug builds, crash and performance capture included. The adapter
Android library declares the same coordinate as `compileOnly`, so
it must resolve at compile time, which is why the JitPack
repository line is needed even though release builds package no
SDK code.

Rebuild the Android app so autolinking registers the module:

```bash
npx react-native run-android
```

Then approve your app once in the DroidBridge companion, in its
Debug apps section. Events relay after approval. A crash is
delivered on the next app launch, because the dying process cannot
send it.

### If autolinking does not pick it up

Autolinking is the normal route and `react-native.config.js` in
this package declares the Android source folder and package class.
If your host app registers packages by hand, or autolinking is
turned off, register it yourself:

1. In `android/settings.gradle` add:

   ```groovy
   include ':droidbridge-react-native'
   project(':droidbridge-react-native').projectDir =
       new File(rootProject.projectDir, '../node_modules/droidbridge-react-native/android')
   ```

2. In `android/app/build.gradle` add:

   ```groovy
   dependencies {
       implementation project(':droidbridge-react-native')
   }
   ```

3. In `MainApplication` add the package to the package list:

   ```kotlin
   import com.droidbridge.reactnative.DroidBridgePackage
   // inside the packages list
   add(DroidBridgePackage())
   ```

   The exact list shape depends on your React Native version,
   `PackageList(this).packages` with an added entry is the common
   form. Do not register it twice: if autolinking already added
   it, a second registration can fail at startup.

## Use

```ts
import {
  captureError,
  installErrorHandler,
  log,
  recordNetwork,
  relayState,
  sendNow,
  setBuildLabel,
  setPerformanceEnabled,
  triggerNativeCrash,
} from "droidbridge-react-native";

// Once, as early as the app allows. Chains to the previous
// ErrorUtils handler, so the red box and default fatal handling
// still run after capture.
installErrorHandler();
setBuildLabel("test build 42");

log("INFO", "Home", "Home screen shown");

try {
  await checkout();
} catch (error) {
  captureError(error);
}

recordNetwork({
  method: "GET",
  url: "https://api.example.com/items?page=2",
  statusCode: 200,
  durationMs: 140,
});

const state = await relayState();
// state.state is one of companion_missing, waiting_for_approval,
// connected, revoked, incompatible, or unavailable when the SDK
// is not in the build at all.

sendNow();
setPerformanceEnabled(false);

// Debug builds only, no-op in release. Throws a real native
// exception so the SDK crash handler records it.
triggerNativeCrash();
```

A full screen exercising every call is in `example/App.tsx`.

## API

| Call | What it does |
| --- | --- |
| `isAvailable()` | True when the Android native module is registered |
| `isSdkPresent()` | True when the native module reports the debug SDK is in the build |
| `log(level, tag, message)` | Record a log event. Level is VERBOSE, DEBUG, INFO, WARN or ERROR, anything else becomes INFO |
| `captureError(error, message?)` | Record a handled JS error with its stack trace |
| `installErrorHandler(options?)` | Capture uncaught JS errors through ErrorUtils, then chain to the previous handler. Returns an uninstall function. Installing twice does not wrap twice |
| `setBuildLabel(label)` | Label stored with events, shown as the build id |
| `relayState()` | Promise of `{ state, deliveredCount, waitingCount, available }`. Never rejects |
| `sendNow()` | Ask the relay to try sending waiting events now |
| `setPerformanceEnabled(enabled)` | Turn perf samples, freeze watchdog and frame summaries on or off |
| `recordNetwork(record)` | Record one network call the app made. Only method, host and path are kept, query values stripped |
| `triggerNativeCrash(message?)` | Debug only native crash for testing the pipeline. No-op without the SDK |

Network records never carry headers, bodies, cookies or tokens.
There is no field for them. The same goes for logs: the SDK
records what your code logs, so never log secrets.

## Check your release build

Release builds must not include the SDK. The adapter stays, by
design, and does nothing. Prove the SDK stayed out before
shipping, with the script from this repo:

```bash
scripts/check-release-apk.sh path/to/app-release.apk
```

It fails if SDK classes are inside the APK, which happens when the
SDK was added with `implementation` instead of
`debugImplementation`. The adapter itself passes this check: it
holds only the dotted SDK class name as a string for reflection,
never the class.

You can also confirm from inside the app: in a release build
`isSdkPresent()` is false and `relayState()` reports
`unavailable`.

## Limits stated plainly

1. Android only. There is no iOS native code, calls are no-ops
   there.
2. Legacy module, no codegen. On new architecture hosts it is
   reached through the React Native interop layer. That route is
   unproven until a real new architecture app runs it.
3. Uncaught fatal JS errors are captured on a best effort basis.
   The capture call crosses the bridge while React Native is
   already handling the fatal error, so a hard process death right
   after can lose that one event. Handled errors and non fatal
   errors are the reliable path, and native crashes are recorded
   by the SDK crash handler as usual.
4. JS stack traces are stored as the JS engine produced them.
   Source map symbolication is not done by the adapter or the SDK.
5. The adapter compiles against `react-android` 0.76.0 as
   `compileOnly`. Only long stable bridge classes are used, and
   the host app provides the runtime version.
6. `captureMessage(message, stackTrace, source)` is the SDK entry
   point for JS errors. If a host app still carries an older SDK
   without it, the adapter falls back to an ERROR log carrying the
   message and stack, so the evidence is not lost.
7. Honest status: this adapter has JS unit tests and static
   checks, but it has not been built inside a real React Native
   host app or run on a phone yet. Treat the first host build as
   the proof step, debug and release both. The JitPack coordinate
   is likewise unproven until a clean outside build resolves it
   after the tag.

## Tests

```bash
npm test
```

Node 22.18 or newer, no install step: the tests run the TypeScript
sources directly through Node type stripping, with a mock native
module and mock ErrorUtils, plus static checks on the Android
files. Type checking, when TypeScript is available:

```bash
npx tsc --noEmit
```
