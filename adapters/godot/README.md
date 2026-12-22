# DroidBridge for Godot

Version 0.3.0-alpha.8. Godot 4.4 or newer, Android only, debug exports
only.

A Godot game reports native crashes, logs, manual GDScript errors,
performance samples, freezes, frame summaries and network records to
the DroidBridge companion on the same phone, then to the desktop Debug
page and MCP over the hotspot. No USB, no ADB, no cloud.

## What is automatic and what is not

Automatic, through the debug SDK starting itself in the exported game:
native Java and Kotlin crashes, lifecycle events, performance samples,
the main thread freeze watchdog, frame summaries, and relay to the
companion once you approve the game there.

Not automatic: GDScript errors. A script error is not a Java exception,
so the SDK cannot see it by itself. This adapter makes no claim of
catching every GDScript runtime error. Send the errors you care about
yourself:

```gdscript
DroidBridge.capture_error("save failed", get_stack())
```

## Add it to a game

1. Copy `addons/droidbridge` from this folder into your game, so the
   game has `res://addons/droidbridge/plugin.cfg`. The folder must
   contain the built `bin/debug/droidbridge-godot-debug.aar`. If it
   does not, build it first, see Building below.
2. In the editor, open Project, Project Settings, Plugins, and enable
   DroidBridge.
3. In your Android export preset, turn on Gradle build. The plugin
   hooks need it. Without Gradle build, Godot cannot add Android
   libraries or Maven dependencies, and the exported game will have no
   DroidBridge in it at all.
4. Set the preset min SDK to 26 or higher. The debug SDK requires it.
5. Export with debug turned on, install the APK, open the game once,
   then approve the game in the DroidBridge companion Debug apps
   section. Events then flow to the desktop and MCP like the native
   Test Lab.

## Use it from GDScript

`DroidBridge.gd` registers the global class name `DroidBridge`. No
autoload is needed, and do not add one with the same name. Every call
is a safe no op in the editor, on desktop and in release exports, so
game code needs no platform checks.

```gdscript
DroidBridge.log_info("level loaded")
DroidBridge.log_warn("low memory", "Save")
DroidBridge.log_error("boss AI missing")
DroidBridge.capture_error("save failed", get_stack())
DroidBridge.set_build_label("playtest 12")
var state := DroidBridge.relay_state()  # state, delivered, waiting, sdk_version
DroidBridge.send_now()
DroidBridge.set_performance_enabled(false)
DroidBridge.record_network("GET", url, 200, duration_ms)
DroidBridge.record_network("GET", url, -1, duration_ms, -1, -1, "UnknownHostException")
```

`record_network` keeps only method, host and path, with query values
stripped by the SDK. Never pass headers, bodies or tokens. Status code
-1 means no HTTP response, byte counts -1 mean unknown, failure type
"" means the call did not fail.

`trigger_native_crash()` and `trigger_freeze()` exist for proving the
pipeline from a sample game. The plugin is only in debug exports, so
they cannot run in a release build.

## Debug export only, and the release check

`export_plugin.gd` returns the plugin AAR, the debug SDK coordinate and
the JitPack repository only when the export is a debug export. For a
release export it returns empty lists, so neither the plugin nor the
SDK is added.

Prove it on every release APK before shipping:

```bash
scripts/check-release-apk.sh path/to/your-game-release.apk
```

Run it from the DroidBridge repo root. It fails if debug SDK classes
are inside the APK. One honest limit: that script looks for SDK
markers. To also check the Godot plugin class itself is absent, search
the dex for `com/droidbridge/godot` the same way.

## How the SDK gets into the export

Default route: Maven. The export plugin declares
`com.github.royshubham305.usb-connect:droidbridge-debug:0.3.0-alpha.8`
and `https://jitpack.io` for debug exports, because a local plugin AAR
carries no Maven metadata into the Godot Gradle build. The export
machine needs network access to JitPack the first time.

Bundled AAR route, for offline exports: put `droidbridge-debug.aar`
from the GitHub release assets at
`addons/droidbridge/bin/debug/droidbridge-debug.aar` and set
`USE_BUNDLED_SDK_AAR` to true in `export_plugin.gd`. The
export then adds both AAR files and resolves nothing from Maven.

## Building the plugin AAR

The Android library module is in `android/`, with its own Gradle root
in this folder. Plugin versions match the shared DroidBridge Android
build, and the module declares its plugins without versions, so it can
also be included as a module in that shared build.

```bash
cd adapters/godot
./gradlew :android:packageGodotAddon
./gradlew :android:testDebugUnitTest
```

`packageGodotAddon` builds the debug AAR and copies it to
`addons/droidbridge/bin/debug/droidbridge-godot-debug.aar`, the exact
path the export plugin returns. The Gradle wrapper jar is not in git,
same as the minimal sample. Copy `android-companion/gradle/wrapper/`
here first, or use a system Gradle of the same version, or build the
module from the shared Android build.

Dependencies: `org.godotengine:godot:4.4.1.stable` with implementation
scope, as the official Godot plugin template declares it, and the debug
SDK coordinate above. When the version moves, update the SDK coordinate
in `android/build.gradle.kts`, in `export_plugin.gd`, in `plugin.cfg`
and in this file together.

## Sample

`examples/godot-sample` in the repo root is a one scene game with Log,
Script error, Native crash, Freeze and Network buttons. Its README has
the export and proof steps.

## Proof status

Local proof on 22 Dec 2026: sample imported and plugin initialised in
Godot 4.8 and 4.4.1 headless, GDScript checks clean, wrapper no op
calls pass headless, Android unit tests 5 of 5, plugin AAR rebuilt.
Sample exported as Android debug and release APKs with Godot 4.4.1.
Debug APK contains the Godot plugin metadata, debug SDK provider and
SDK classes. Release APK contains none of them and passes
scripts/check-release-apk.sh, while the debug APK fails it as designed.
That export used a local Maven cache because Java downloads through
the workspace proxy fail, so a stock machine export is still worth
repeating. No phone install and no companion approval have been
proven yet. The remaining real proof is: install the debug sample,
approve it in the companion, tap Native crash, reopen the game, and
see the crash on the desktop Debug page and through MCP.
