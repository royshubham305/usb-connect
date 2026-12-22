# DroidBridge debug SDK

Add this library only to debug builds of the app you want to test.
It records logs, handled exceptions, real crashes, performance
samples, main thread freezes, frame summaries, lifecycle events and
opt in network calls inside your app, then relays them to the
DroidBridge companion on the same phone after you approve your app
there once. The desktop app and MCP read them back over the
encrypted debug channel, so an AI agent can see the real stack trace
and fix the code. No cable, no ADB, no router, no cloud.

## Add it, two lines

One repository line in `settings.gradle.kts`:

```kotlin
dependencyResolutionManagement {
    repositories {
        google()
        mavenCentral()
        maven { url = uri("https://jitpack.io") }
    }
}
```

One dependency line in your app module `build.gradle.kts`:

```kotlin
dependencies {
    debugImplementation("com.github.royshubham305.usb-connect:droidbridge-debug:0.3.0-alpha.8")
}
```

Pin the exact alpha version. Alpha coordinates can change between
alphas, so never use a plus range.

Honest status: JitPack builds this coordinate from the GitHub tag.
Until a clean outside build has resolved it from JitPack after the
tag, treat the public route as unproven. The same AAR ships as a
GitHub release asset, and the local routes below always work.

## First run

1. Build and install your debug build on the phone.
2. Open your app once. The SDK starts by itself through a content
   provider, crash capture needs no setup code.
3. Open the DroidBridge companion, find your app in the Debug apps
   section, and tap Approve. Approval is once per app and signing
   key. You can revoke it there any time.
4. Use your app. Events relay to the companion and appear on the
   desktop Debug page and through MCP. A crash is delivered on the
   next app launch, because the dying process cannot send it.

## Optional calls

Crash and performance capture work with no code at all. These calls
add detail when you want it:

```kotlin
DroidBridge.log("INFO", "MainActivity", "App started")
DroidBridge.captureException(error)
DroidBridge.setBuildLabel("test build 42")
DroidBridge.setPerformanceEnabled(true)
DroidBridge.setPerfSampleIntervalMs(5000)
DroidBridge.setFreezeThresholdMs(2000)
```

If your main code calls the SDK, keep those calls behind a small
debug and release pair of files with the same shape, like
`examples/minimal-app` does, so release code never references the
SDK.

Network capture is opt in. Either record a call yourself, or add the
OkHttp interceptor to your own client in debug builds. Only method,
host and path are kept, with query values stripped. Never headers,
never bodies, never cookies, never tokens. OkHttp is compile only
for this SDK, so your app provides its own OkHttp version.

```kotlin
DroidBridge.recordNetwork("GET", url, statusCode, durationMs)

val client = OkHttpClient.Builder()
    .addInterceptor(DroidBridgeNetworkInterceptor())
    .build()
```

## Check your release build

Release builds must not include this library. Use
`debugImplementation` and prove it before shipping. Either run the
script from this repo against your release APK:

```bash
scripts/check-release-apk.sh path/to/app-release.apk
```

or copy the `verifyReleaseHasNoDebugSdk` Gradle task from
`examples/minimal-app/app/build.gradle.kts` into your app module and
run it. Both fail if any SDK class is inside the release APK.

## What it records

1. App start, log events, handled exceptions and crashes with stack
   traces, saved as JSON files in your app private files area, in a
   folder named droidbridge. Crash events from an earlier session
   are marked recovered on the next launch.
2. Performance signals in the foreground only. A PERF_SAMPLE every
   5 seconds with Java heap, native heap, PSS every sixth sample,
   process CPU percent, thread count and uptime. A FREEZE event when
   the main thread blocks past 2 seconds, with its stack trace. A
   FRAME summary every 5 seconds only when slow frames occurred.
   LIFECYCLE events for activity and app foreground changes. No wake
   locks and no sampling in the background.
3. The store is bounded at 10 MB. Perf samples and frame summaries
   are dropped first, then logs and lifecycle events, then handled
   errors, then freeze and network records, and crashes are kept
   longest. A dropped counter records what was removed.

## Offline and local routes

No JitPack, no problem. Pick one:

1. Release AAR file. Download `droidbridge-debug-0.3.0-alpha.8.aar`
   from the GitHub prerelease, put it in your app `libs` folder, and
   use `debugImplementation(files("libs/droidbridge-debug-0.3.0-alpha.8.aar"))`.
2. Local publish. In this repo run
   `./gradlew :debug:publishToMavenLocal` inside `android-companion`,
   add `mavenLocal()` to your repositories, and keep the same
   coordinate line. This is how `examples/minimal-app` is tested.
3. Local module. Copy the `debug` module into your project and use
   `debugImplementation(project(":debug"))`, the way Test Lab does.

## Limits stated plainly

1. Main process only. Other processes are ignored.
2. A native crash or a hard process kill may leave no crash event.
3. The SDK records what your code logs. If your code logs a secret,
   the SDK will store it and relay it, so never log secrets.
4. Events stay on the phone until you approve your app in the
   companion. Nothing goes to any cloud.
5. CPU percent is a trend signal, not profiler grade. A freeze stack
   trace shows where the main thread was when the watchdog fired.
