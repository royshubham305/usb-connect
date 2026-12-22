class_name DroidBridge
extends RefCounted

## GDScript wrapper for the DroidBridge debug plugin, version
## 0.3.0-alpha.8, Godot 4.4 or newer, Android debug exports only.
##
## Call it directly, no autoload needed:
##   DroidBridge.log_info("level loaded")
##   DroidBridge.capture_error("save failed", get_stack())
##
## Every call is a safe no op when the Android plugin singleton is not
## present, which is the case in the editor, on desktop, and in release
## exports. Game code using this wrapper never needs platform checks.
##
## Honest scope: GDScript runtime errors are not Java exceptions, so
## they are NOT captured automatically. Send the ones you care about
## with capture_error and get_stack(). Native crashes, lifecycle,
## performance samples, freezes and frame summaries are captured by
## the debug SDK itself once the game is approved in the companion.

const SINGLETON_NAME := "DroidBridge"


static func _plugin() -> Object:
	if Engine.has_singleton(SINGLETON_NAME):
		return Engine.get_singleton(SINGLETON_NAME)
	return null


static func is_available() -> bool:
	return _plugin() != null


static func sdk_version() -> String:
	var plugin := _plugin()
	if plugin == null:
		return ""
	return str(plugin.call("sdk_version"))


## Level is one of VERBOSE, DEBUG, INFO, WARN, ERROR. Anything else is
## recorded as INFO by the SDK.
static func log_message(level: String, tag: String, message: String) -> void:
	var plugin := _plugin()
	if plugin != null:
		plugin.call("log", level, tag, message)


static func log_info(message: String, tag: String = "Godot") -> void:
	log_message("INFO", tag, message)


static func log_warn(message: String, tag: String = "Godot") -> void:
	log_message("WARN", tag, message)


static func log_error(message: String, tag: String = "Godot") -> void:
	log_message("ERROR", tag, message)


## Manual GDScript error capture. Pass get_stack() from the place that
## noticed the problem so the frames reach the desktop. This is the
## only GDScript error route, there is no automatic capture.
static func capture_error(message: String, stack: Array = [], source: String = "godot") -> void:
	var plugin := _plugin()
	if plugin == null:
		return
	plugin.call("capture_error", message, _format_stack(stack), source)


static func _format_stack(stack: Array) -> String:
	var lines: PackedStringArray = []
	for frame in stack:
		if frame is Dictionary:
			lines.append("%s:%s in %s" % [
				str(frame.get("source", "?")),
				str(frame.get("line", "?")),
				str(frame.get("function", "?")),
			])
		else:
			lines.append(str(frame))
	return "\n".join(lines)


static func set_build_label(label: String) -> void:
	var plugin := _plugin()
	if plugin != null:
		plugin.call("set_build_label", label)


## Keys: state, delivered, waiting, sdk_version. When the plugin is
## absent the state is "unavailable" and the counts are zero.
static func relay_state() -> Dictionary:
	var plugin := _plugin()
	if plugin == null:
		return {"state": "unavailable", "delivered": 0, "waiting": 0, "sdk_version": ""}
	var state: Variant = plugin.call("relay_state")
	if state is Dictionary:
		return state
	return {"state": "unavailable", "delivered": 0, "waiting": 0, "sdk_version": ""}


static func send_now() -> void:
	var plugin := _plugin()
	if plugin != null:
		plugin.call("send_now")


static func set_performance_enabled(enabled: bool) -> void:
	var plugin := _plugin()
	if plugin != null:
		plugin.call("set_performance_enabled", enabled)


## Records one network call the game made itself. The SDK keeps only
## method, host and path, with query values stripped. Never pass
## headers, bodies or tokens. Use status_code -1 when there was no
## HTTP response, byte counts -1 when unknown, and failure_type ""
## when the call did not fail.
static func record_network(
		method: String,
		url: String,
		status_code: int = -1,
		duration_ms: int = 0,
		request_bytes: int = -1,
		response_bytes: int = -1,
		failure_type: String = "") -> void:
	var plugin := _plugin()
	if plugin != null:
		plugin.call("record_network", method, url, status_code, duration_ms,
				request_bytes, response_bytes, failure_type)


## Test only. Crashes the game with a native exception so the crash
## capture and relaunch relay path can be proven. The plugin exists
## only in debug exports, so this can never run in a release build.
static func trigger_native_crash() -> void:
	var plugin := _plugin()
	if plugin != null:
		plugin.call("trigger_native_crash")


## Test only. Blocks the Android main thread so the SDK freeze
## watchdog can be proven from a game.
static func trigger_freeze(duration_ms: int = 2500) -> void:
	var plugin := _plugin()
	if plugin != null:
		plugin.call("trigger_freeze", duration_ms)
