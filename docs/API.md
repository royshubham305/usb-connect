# DroidBridge adapter API, version 0.3.0-alpha.8

All adapters call the same Android debug SDK. The SDK records locally first,
then relays to the approved companion. A crash is delivered on next launch.
Never log secrets. Release builds must not contain SDK classes.

Common operations, named per language convention:

- log(level, tag, message)
- captureError(message, stackTrace)
- setBuildLabel(label)
- relayState() returning state, deliveredCount, waitingCount where supported
- sendNow()
- setPerformanceEnabled(enabled)
- recordNetwork(method, url, statusCode, durationMs, failureType)
- triggerNativeCrash() for sample proof only

Network records keep method, host and path only. Query values, headers,
bodies, cookies and tokens are never recorded by the SDK API.

Engine error capture is honest per adapter: manual capture always works.
Automatic handlers are installed only when the app calls the install helper.
Native and Java crashes, lifecycle, perf, freeze and frame events come from
the SDK in debug builds. GDScript, Dart and JavaScript errors are handled
errors, not native crashes.
