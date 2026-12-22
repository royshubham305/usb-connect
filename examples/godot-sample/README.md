# DroidBridge Godot sample

Version 0.3.0-alpha.8. Godot 4.4 or newer, Android debug export.

One scene with Log, Script error, Native crash, Freeze, Network
failure and Send now buttons. It proves the Godot adapter end to end:
game on the phone, companion approval, desktop Debug page, MCP.

## Set up

1. Build the plugin AAR if `adapters/godot/addons/droidbridge/bin/debug/`
   has no `droidbridge-godot-debug.aar` yet. See the adapter README.
2. Copy the addon into this sample:

   ```bash
   cp -r ../../adapters/godot/addons ./addons
   ```

   The sample then has `addons/droidbridge/plugin.cfg`, the export
   plugin, the `DroidBridge.gd` wrapper and the built AAR. Do this
   before opening the project, `main.gd` uses the `DroidBridge`
   global class from the wrapper.
3. Open the project in Godot 4.4 or newer. The DroidBridge plugin is
   already listed as enabled in `project.godot`. Confirm it under
   Project, Project Settings, Plugins.
4. Set up Android export in the editor if you have not yet: export
   templates for your Godot version, Android SDK, and a debug
   keystore. The presets in `export_presets.cfg` are placeholders for
   signing. Debug exports can use the editor debug keystore. Never
   commit a release keystore or its passwords.

## Export and prove it

1. Export the Android Debug preset with "Export With Debug" ticked.
   Gradle build is already on in the preset and must stay on, the
   plugin hooks need it. Min SDK is 26, which the debug SDK requires.
2. Install the debug APK on the phone and open the sample once. The
   status line should say the plugin is present with SDK
   0.3.0-alpha.8.
3. Approve DroidBridge Godot Sample in the companion Debug apps
   section.
4. Tap Log, then Script error, then Network failure, then Send now.
   Those events should reach the companion and the desktop Debug
   page. The script error is captured manually with its stack.
   GDScript errors are not captured automatically, and this sample
   does not claim they are.
5. Tap Freeze. The phone UI stalls for about 2.5 seconds and a freeze
   event should follow.
6. Tap Native crash. The game crashes. Reopen it, and the crash should
   relay to the companion, the desktop latest crash view and MCP
   `get_latest_crash`, naming the sample package
   `com.droidbridge.godotsample`.

## Release export check

Export the Android Release preset with "Export With Debug" unticked,
then run the release check from the repo root:

```bash
scripts/check-release-apk.sh examples/godot-sample/build/android/droidbridge-godot-sample-release.apk
```

It must pass. The export plugin adds nothing to a release export, so
neither the plugin nor the debug SDK should be inside. The game still
runs, every DroidBridge call is a safe no op, and the status line says
the plugin is unavailable.

## Editor and desktop

Run the sample in the editor or on desktop any time. Buttons work, the
network request really runs, and DroidBridge calls do nothing. That is
the wrapper contract game code relies on.

## Proof status

Export proven locally on 22 Dec 2026 with Godot 4.4.1: debug APK
contains the plugin and debug SDK, release APK contains neither and
passes the release check script. Phone run is not proven yet. The
steps above are the remaining proof, and until they pass on a real
phone this sample is unproven on device.
