# DroidBridge debug SDK

Add this library only to debug builds of the app you want to test.

```kotlin
dependencies {
    debugImplementation(project(":debug"))
}
```

What it does:

1. Starts by itself through a content provider, so crash capture needs no setup code.
2. Records app start, log events, handled exceptions and crashes as JSON files in the app private files area, in a folder named droidbridge.
3. Keeps the store bounded at 10 MB. Perf samples and frame summaries are dropped first, then logs and lifecycle events, then handled errors, then freeze and network records, and crashes are kept longest. A dropped counter records what was removed.
5. Records performance signals in the foreground only. A PERF_SAMPLE every 5 seconds with Java heap, native heap, PSS every sixth sample, process CPU percent, thread count and uptime. A FREEZE event when the main thread blocks past 2 seconds, with its stack trace. A FRAME summary every 5 seconds only when slow frames occurred. LIFECYCLE events for activity and app foreground changes. No wake locks and no sampling in the background.
4. Marks crash events from an earlier session as recovered on the next launch.

Optional calls from app code:

```kotlin
DroidBridge.log("INFO", "MainActivity", "App started")
DroidBridge.captureException(error)
DroidBridge.setBuildLabel("test build 42")
DroidBridge.setPerformanceEnabled(true)
DroidBridge.setPerfSampleIntervalMs(5000)
DroidBridge.setFreezeThresholdMs(2000)
```

Network capture is opt in. Either record a call yourself, or add the
OkHttp interceptor to your own client in debug builds. Only method, host
and path are kept, with query values stripped. Never headers, never
bodies, never tokens. OkHttp is compile only for this SDK, so your app
provides its own OkHttp version.

```kotlin
DroidBridge.recordNetwork("GET", url, statusCode, durationMs)

val client = OkHttpClient.Builder()
    .addInterceptor(DroidBridgeNetworkInterceptor())
    .build()
```

Limits stated plainly:

1. Main process only in this first version. Other processes are ignored.
2. A native crash or a hard process kill may leave no crash event.
3. The SDK records what your code logs. If your code logs a secret, the SDK will store it, so never log secrets.
4. Release builds must not include this library. Use debugImplementation and check the release APK, the same way Test Lab does.
5. Events stay inside the tested app in this stage. Delivery to the companion is a later stage.
