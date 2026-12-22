package com.droidbridge.capacitor

import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.PluginMethod

/**
 * Capacitor plugin named DroidBridge, version 0.3.0-alpha.8.
 *
 * Every method forwards to the DroidBridge debug SDK through
 * SdkBridge reflection. In a release build the SDK is absent, so
 * calls resolve quietly and relayState reports available false.
 * The only method that rejects in that case is triggerNativeCrash,
 * so a test button can never silently look like it worked.
 */
@CapacitorPlugin(name = "DroidBridge")
class DroidBridgePlugin : Plugin() {

    @PluginMethod
    fun log(call: PluginCall) {
        val level = call.getString("level", "INFO") ?: "INFO"
        val tag = call.getString("tag", "Capacitor") ?: "Capacitor"
        val message = call.getString("message", "") ?: ""
        SdkBridge.log(level, tag, message)
        call.resolve()
    }

    @PluginMethod
    fun captureMessage(call: PluginCall) {
        val message = call.getString("message", "") ?: ""
        val stackTrace = call.getString("stackTrace", "") ?: ""
        val source = call.getString("source", "capacitor") ?: "capacitor"
        SdkBridge.captureMessage(message, stackTrace, source)
        call.resolve()
    }

    @PluginMethod
    fun setBuildLabel(call: PluginCall) {
        SdkBridge.setBuildLabel(call.getString("label", "") ?: "")
        call.resolve()
    }

    @PluginMethod
    fun relayState(call: PluginCall) {
        val snapshot = SdkBridge.relayState()
        val result = JSObject()
        result.put("state", snapshot.state)
        result.put("deliveredCount", snapshot.deliveredCount)
        result.put("waitingCount", snapshot.waitingCount)
        result.put("available", snapshot.available)
        call.resolve(result)
    }

    @PluginMethod
    fun sendNow(call: PluginCall) {
        SdkBridge.sendNow()
        call.resolve()
    }

    @PluginMethod
    fun setPerformanceEnabled(call: PluginCall) {
        val enabled = call.getBoolean("enabled", true) ?: true
        SdkBridge.setPerformanceEnabled(enabled)
        call.resolve()
    }

    @PluginMethod
    fun recordNetwork(call: PluginCall) {
        val method = call.getString("method", "GET") ?: "GET"
        val url = call.getString("url", "") ?: ""
        if (url.isBlank()) {
            call.reject("recordNetwork needs a url")
            return
        }
        val data = call.data
        val statusCode =
            if (data.has("statusCode") && !data.isNull("statusCode")) {
                data.optInt("statusCode")
            } else {
                null
            }
        val durationMs = data.optLong("durationMs", 0L).coerceAtLeast(0L)
        val requestBytes =
            if (data.has("requestBytes") && !data.isNull("requestBytes")) {
                data.optLong("requestBytes")
            } else {
                null
            }
        val responseBytes =
            if (data.has("responseBytes") && !data.isNull("responseBytes")) {
                data.optLong("responseBytes")
            } else {
                null
            }
        val failureType = call.getString("failureType")
        SdkBridge.recordNetwork(
            method, url, statusCode, durationMs,
            requestBytes, responseBytes, failureType
        )
        call.resolve()
    }

    /**
     * Debug builds only. Throws an uncaught exception on a fresh
     * thread so the SDK default uncaught exception handler records a
     * real CRASH event, the same path a native crash takes. Throwing
     * on the plugin call thread instead would be caught by Capacitor
     * and turned into a promise rejection, which proves nothing.
     * Rejects when the SDK is absent, which covers release builds.
     */
    @PluginMethod
    fun triggerNativeCrash(call: PluginCall) {
        if (!SdkBridge.isAvailable()) {
            call.reject(
                "DroidBridge triggerNativeCrash needs an Android debug " +
                    "build with the debug SDK present."
            )
            return
        }
        val message = call.getString(
            "message",
            "DroidBridge test crash from Capacitor"
        ) ?: "DroidBridge test crash from Capacitor"
        call.resolve()
        Thread {
            throw RuntimeException(message)
        }.apply {
            name = "droidbridge-test-crash"
            start()
        }
    }
}
