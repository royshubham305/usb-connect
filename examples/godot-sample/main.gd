extends Control

## DroidBridge Godot sample, version 0.3.0-alpha.8.
## One scene, five proof buttons plus relay state. In the editor and
## on desktop every DroidBridge call is a safe no op and the status
## line says the plugin is unavailable. In an Android debug export the
## events go to the companion once this game is approved there.

var _status: Label
var _http: HTTPRequest
var _http_started_ms: int = 0


func _ready() -> void:
	var margin := MarginContainer.new()
	margin.set_anchors_preset(Control.PRESET_FULL_RECT)
	margin.add_theme_constant_override("margin_left", 32)
	margin.add_theme_constant_override("margin_right", 32)
	margin.add_theme_constant_override("margin_top", 48)
	margin.add_theme_constant_override("margin_bottom", 48)
	add_child(margin)

	var box := VBoxContainer.new()
	box.add_theme_constant_override("separation", 20)
	margin.add_child(box)

	var title := Label.new()
	title.text = "DroidBridge Godot Sample"
	title.add_theme_font_size_override("font_size", 40)
	box.add_child(title)

	_status = Label.new()
	_status.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	_status.add_theme_font_size_override("font_size", 26)
	box.add_child(_status)

	_add_button(box, "Log", _on_log_pressed)
	_add_button(box, "Script error (manual capture)", _on_script_error_pressed)
	_add_button(box, "Native crash", _on_native_crash_pressed)
	_add_button(box, "Freeze main thread 2.5 s", _on_freeze_pressed)
	_add_button(box, "Network failure", _on_network_pressed)
	_add_button(box, "Send now and show relay state", _on_send_now_pressed)

	_http = HTTPRequest.new()
	_http.request_completed.connect(_on_http_completed)
	add_child(_http)

	DroidBridge.set_build_label("godot sample 0.3.0-alpha.8")
	DroidBridge.log_info("sample started")
	_refresh_status("Ready.")


func _add_button(parent: Container, text: String, handler: Callable) -> void:
	var button := Button.new()
	button.text = text
	button.custom_minimum_size = Vector2(0, 84)
	button.add_theme_font_size_override("font_size", 30)
	button.pressed.connect(handler)
	parent.add_child(button)


func _refresh_status(note: String) -> void:
	if DroidBridge.is_available():
		var state := DroidBridge.relay_state()
		_status.text = "%s\nPlugin present, SDK %s.\nRelay %s, delivered %d, waiting %d." % [
			note,
			str(state.get("sdk_version", "")),
			str(state.get("state", "?")),
			int(state.get("delivered", 0)),
			int(state.get("waiting", 0)),
		]
	else:
		_status.text = note + "\nPlugin unavailable here. That is expected in the editor, on desktop and in release exports. Export Android debug to prove the pipeline."


func _on_log_pressed() -> void:
	DroidBridge.log_info("Log button tapped in the Godot sample")
	DroidBridge.log_warn("Sample warning from the Log button")
	_refresh_status("Log events sent to the SDK.")


func _on_script_error_pressed() -> void:
	# Manual capture is the honest route. GDScript errors are not
	# captured automatically, so the game sends the message and its
	# own stack. push_error only writes to the Godot log.
	DroidBridge.capture_error("Sample script error, captured manually", get_stack())
	push_error("Sample script error, captured manually through DroidBridge")
	_refresh_status("Script error captured manually with its stack.")


func _on_native_crash_pressed() -> void:
	# The crash is recorded by the SDK and relayed after the game is
	# reopened, same as the native Test Lab.
	DroidBridge.log_error("Native crash button tapped, crashing now")
	DroidBridge.send_now()
	DroidBridge.trigger_native_crash()
	_refresh_status("Native crash only runs in an Android debug export.")


func _on_freeze_pressed() -> void:
	# Blocks the Android main thread through the plugin, which is the
	# thread the SDK freeze watchdog watches.
	DroidBridge.trigger_freeze(2500)
	_refresh_status("Freeze requested. The phone UI should stall, then a freeze event should reach the desktop.")


func _on_network_pressed() -> void:
	# A real request to a host that cannot resolve, timed and then
	# recorded by hand. The SDK records only method, host and path.
	_http_started_ms = Time.get_ticks_msec()
	var err := _http.request("https://invalid.droidbridge.example/probe")
	if err != OK:
		DroidBridge.record_network("GET", "https://invalid.droidbridge.example/probe",
				-1, 0, -1, -1, "RequestStartError%d" % err)
		_refresh_status("Network request could not start, failure recorded.")
	else:
		_refresh_status("Network request running.")


func _on_http_completed(result: int, response_code: int, _headers: PackedStringArray, body: PackedByteArray) -> void:
	var duration_ms := Time.get_ticks_msec() - _http_started_ms
	var url := "https://invalid.droidbridge.example/probe"
	if result == HTTPRequest.RESULT_SUCCESS:
		DroidBridge.record_network("GET", url, response_code, duration_ms, -1, body.size(), "")
		_refresh_status("Network call finished with status %d and was recorded." % response_code)
	else:
		DroidBridge.record_network("GET", url, -1, duration_ms, -1, -1,
				"HttpResult%d" % result)
		_refresh_status("Network call failed as expected and was recorded.")


func _on_send_now_pressed() -> void:
	DroidBridge.send_now()
	_refresh_status("Send now requested.")
