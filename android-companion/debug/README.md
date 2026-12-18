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
3. Keeps the store bounded at 10 MB. Oldest log events are dropped first and crashes are kept longest. A dropped counter records what was removed.
4. Marks crash events from an earlier session as recovered on the next launch.

Optional calls from app code:

```kotlin
DroidBridge.log("INFO", "MainActivity", "App started")
DroidBridge.captureException(error)
DroidBridge.setBuildLabel("test build 42")
```

Limits stated plainly:

1. Main process only in this first version. Other processes are ignored.
2. A native crash or a hard process kill may leave no crash event.
3. The SDK records what your code logs. If your code logs a secret, the SDK will store it, so never log secrets.
4. Release builds must not include this library. Use debugImplementation and check the release APK, the same way Test Lab does.
5. Events stay inside the tested app in this stage. Delivery to the companion is a later stage.
