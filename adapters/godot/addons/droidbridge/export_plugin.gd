@tool
extends EditorPlugin

# DroidBridge Godot Android plugin, version 0.3.0-alpha.8, Godot 4.4 or newer.
#
# Debug exports only. For a release export every hook below returns an
# empty list, so neither the plugin AAR nor the DroidBridge debug SDK is
# added to the game. Verify that on the exported release APK with
# scripts/check-release-apk.sh from the DroidBridge repo root.
#
# Android Gradle build must be enabled in the export preset. Without it
# Godot cannot add Android libraries or Maven dependencies at all, and
# this plugin silently does nothing in the exported game.

var _export_plugin: AndroidExportPlugin


func _enter_tree() -> void:
	_export_plugin = AndroidExportPlugin.new()
	add_export_plugin(_export_plugin)


func _exit_tree() -> void:
	remove_export_plugin(_export_plugin)
	_export_plugin = null


class AndroidExportPlugin:
	extends EditorExportPlugin

	# Set this to true only if you placed the debug SDK AAR yourself at
	# addons/droidbridge/bin/debug/droidbridge-debug.aar (for example
	# from the GitHub release assets) and want no Maven download at
	# export time. The default route resolves the SDK coordinate from
	# JitPack.
	const USE_BUNDLED_SDK_AAR := false

	const PLUGIN_AAR := "droidbridge/bin/debug/droidbridge-godot-debug.aar"
	const BUNDLED_SDK_AAR := "droidbridge/bin/debug/droidbridge-debug.aar"
	const SDK_COORDINATE := "com.github.royshubham305.usb-connect:droidbridge-debug:0.3.0-alpha.8"
	const JITPACK_REPO := "https://jitpack.io"

	func _supports_platform(platform: EditorExportPlatform) -> bool:
		return platform is EditorExportPlatformAndroid

	func _get_name() -> String:
		return "DroidBridge"

	# Paths are relative to res://addons/ as the Godot 4.4
	# EditorExportPlugin API requires.
	func _get_android_libraries(_platform: EditorExportPlatform, debug: bool) -> PackedStringArray:
		if not debug:
			return PackedStringArray()
		if USE_BUNDLED_SDK_AAR:
			return PackedStringArray([PLUGIN_AAR, BUNDLED_SDK_AAR])
		return PackedStringArray([PLUGIN_AAR])

	# A local AAR carries no Maven metadata into the Godot Gradle build,
	# so the debug SDK dependency of the plugin AAR must be declared here
	# as well. Debug only, same as the library above.
	func _get_android_dependencies(_platform: EditorExportPlatform, debug: bool) -> PackedStringArray:
		if not debug or USE_BUNDLED_SDK_AAR:
			return PackedStringArray()
		return PackedStringArray([SDK_COORDINATE])

	func _get_android_dependencies_maven_repos(_platform: EditorExportPlatform, debug: bool) -> PackedStringArray:
		if not debug or USE_BUNDLED_SDK_AAR:
			return PackedStringArray()
		return PackedStringArray([JITPACK_REPO])
