package com.droidbridge.godot

import com.droidbridge.debug.DroidBridge
import org.godotengine.godot.Dictionary
import org.godotengine.godot.Godot
import org.godotengine.godot.plugin.GodotPlugin
import org.godotengine.godot.plugin.UsedByGodot

/**
 * DroidBridge Godot Android plugin, version 0.3.0-alpha.8.
 * Godot 4.4 or newer, debug exports only. The export plugin adds
 * nothing to a release export, so this class and the debug SDK are
 * absent from release builds.
 *
 * The debug SDK starts itself through its own content provider, so
 * native crashes, lifecycle, performance samples, the freeze
 * watchdog and frame summaries work with zero game code. This class
 * only forwards the calls a game makes on purpose through the
 * DroidBridge.gd wrapper.
 *
 * GDScript errors are not Java exceptions and are not captured
 * automatically. capture_error is the manual route, with the script
 * stack the game passes in.
 *
 * Method names are exact. Godot does no snake case conversion, so
 * the GDScript side calls these names as written.
 */
class DroidBridgeGodotPlugin(godot: Godot) : GodotPlugin(godot) {

    override fun getPluginName(): String = PLUGIN_NAME

    @UsedByGodot
    fun sdk_version(): String = DroidBridge.SDK_VERSION

    @UsedByGodot
    fun log(level: String, tag: String, message: String) {
        DroidBridge.log(GodotMapping.normalizeLevel(level), tag, message)
    }

    @UsedByGodot
    fun capture_error(message: String, stackTrace: String, source: String) {
        val args = GodotMapping.captureArgs(message, stackTrace, source)
        DroidBridge.captureMessage(args.message, args.stackTrace, args.source)
    }

    @UsedByGodot
    fun set_build_label(label: String) {
        DroidBridge.setBuildLabel(label)
    }

    @UsedByGodot
    fun relay_state(): Dictionary {
        val state = DroidBridge.relayState()
        val dictionary = Dictionary()
        for ((key, value) in GodotMapping.relayStateMap(
            state = state.state,
            deliveredCount = state.deliveredCount,
            waitingCount = state.waitingCount,
            sdkVersion = DroidBridge.SDK_VERSION
        )) {
            dictionary[key] = value
        }
        return dictionary
    }

    @UsedByGodot
    fun send_now() {
        DroidBridge.sendNow()
    }

    @UsedByGodot
    fun set_performance_enabled(enabled: Boolean) {
        DroidBridge.setPerformanceEnabled(enabled)
    }

    /**
     * Sentinels from GDScript: statusCode zero or below means no HTTP
     * response, byte counts below zero mean unknown, empty failureType
     * means the call did not fail. The SDK keeps method, host and path
     * only, with query values stripped.
     */
    @UsedByGodot
    fun record_network(
        method: String,
        url: String,
        statusCode: Int,
        durationMs: Long,
        requestBytes: Long,
        responseBytes: Long,
        failureType: String
    ) {
        val args = GodotMapping.networkArgs(
            method, url, statusCode, durationMs,
            requestBytes, responseBytes, failureType
        )
        DroidBridge.recordNetwork(
            method = args.method,
            url = args.url,
            statusCode = args.statusCode,
            durationMs = args.durationMs,
            requestBytes = args.requestBytes,
            responseBytes = args.responseBytes,
            failureType = args.failureType
        )
    }

    /**
     * Test only. Throws on the calling thread so the SDK crash handler
     * records a real native crash and relays it after relaunch. This
     * class only exists in debug exports.
     */
    @UsedByGodot
    fun trigger_native_crash() {
        throw RuntimeException("DroidBridge Godot sample native crash")
    }

    /**
     * Test only. Blocks the Android main thread, which is the thread
     * the SDK freeze watchdog watches. Blocking the Godot game thread
     * alone would not prove that watchdog.
     */
    @UsedByGodot
    fun trigger_freeze(durationMs: Long) {
        val blockedMs = durationMs.coerceIn(500L, 10_000L)
        activity?.runOnUiThread {
            try {
                Thread.sleep(blockedMs)
            } catch (_: InterruptedException) {
            }
        }
    }

    companion object {
        const val PLUGIN_NAME = "DroidBridge"
    }
}
