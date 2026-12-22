# Built AAR goes here

`droidbridge-godot-debug.aar` is a build product. It is not written by
hand and it is not in this folder until the adapter is built:

```bash
cd adapters/godot
./gradlew :android:packageGodotAddon
```

That task builds the plugin debug AAR and copies it to this folder,
which is the path `export_plugin.gd` returns for debug exports.

For the bundled SDK route, `droidbridge-debug.aar` from the GitHub
release assets also goes in this folder, and `USE_BUNDLED_SDK_AAR` in
`export_plugin.gd` is set to true. See the adapter README.
