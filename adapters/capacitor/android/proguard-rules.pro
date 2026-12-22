# The plugin reaches the debug SDK by reflection using plain class and
# method name strings, so no keep rules are needed for the SDK. Keep the
# plugin entry point name stable for Capacitor registration.
-keep class com.droidbridge.capacitor.DroidBridgePlugin { *; }
