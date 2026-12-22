# Changelog

## 0.3.0-alpha.8

First Flutter adapter. Android only. Reflection bridge to the
DroidBridge debug SDK, so the plugin carries no SDK classes and every
call is a safe no op when the host app has not added the SDK to its
debug build. Not yet proven on a device.
