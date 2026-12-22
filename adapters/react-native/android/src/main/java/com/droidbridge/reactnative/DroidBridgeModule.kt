package com.droidbridge.reactnative

import android.os.Handler
import android.os.Looper
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableNativeMap

/**
 * Legacy React Native module named "DroidBridge".
 *
 * Every method forwards through [DroidBridgeReflection], so this
 * module works the same whether or not the debug SDK is in the
 * build. With no SDK (release builds) each call is a quiet no-op
 * and relayState reports "unavailable".
 */
class DroidBridgeModule(
    reactContext: ReactApplicationContext
) : ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = NAME

    override fun getConstants(): Map<String, Any> = mapOf<String, Any>(
        "sdkPresent" to DroidBridgeReflection.sdkPresent,
        "adapterVersion" to ADAPTER_VERSION
    )

    @ReactMethod
    fun log(level: String, tag: String, message: String) {
        DroidBridgeReflection.log(level, tag, message)
    }

    @ReactMethod
    fun captureMessage(message: String, stackTrace: String, source: String) {
        DroidBridgeReflection.captureMessage(message, stackTrace, source)
    }

    @ReactMethod
    fun setBuildLabel(label: String) {
        DroidBridgeReflection.setBuildLabel(label)
    }

    @ReactMethod
    fun relayState(promise: Promise) {
        try {
            val snapshot = DroidBridgeReflection.relayState()
            val map = WritableNativeMap().apply {
                putString("state", snapshot.state)
                putInt("deliveredCount", snapshot.deliveredCount)
                putInt("waitingCount", snapshot.waitingCount)
                putBoolean("available", snapshot.available)
            }
            promise.resolve(map)
        } catch (_: Throwable) {
            // JS treats a rejection the same as unavailable, but
            // resolve with the plain shape instead of rejecting.
            val map = WritableNativeMap().apply {
                putString("state", "unavailable")
                putInt("deliveredCount", 0)
                putInt("waitingCount", 0)
                putBoolean("available", false)
            }
            promise.resolve(map)
        }
    }

    @ReactMethod
    fun sendNow() {
        DroidBridgeReflection.sendNow()
    }

    @ReactMethod
    fun setPerformanceEnabled(enabled: Boolean) {
        DroidBridgeReflection.setPerformanceEnabled(enabled)
    }

    /**
     * Absent numbers arrive as -1 and absent failure text as "",
     * matching the JS side contract in src/core.ts.
     */
    @ReactMethod
    fun recordNetwork(
        method: String,
        url: String,
        statusCode: Double,
        durationMs: Double,
        requestBytes: Double,
        responseBytes: Double,
        failureType: String
    ) {
        DroidBridgeReflection.recordNetwork(
            methodName = method,
            url = url,
            statusCode = statusCode.takeIf { it >= 0 }?.toInt(),
            durationMs = durationMs.coerceAtLeast(0.0).toLong(),
            requestBytes = requestBytes.takeIf { it >= 0 }?.toLong(),
            responseBytes = responseBytes.takeIf { it >= 0 }?.toLong(),
            failureType = failureType.ifBlank { null }
        )
    }

    /**
     * Debug builds only. Throws on the Android main thread so the
     * SDK crash handler records a real crash, delivered on the next
     * launch. With no SDK present this is a no-op, so the same JS
     * call can never crash a release build.
     */
    @ReactMethod
    fun triggerNativeCrash(message: String) {
        if (!DroidBridgeReflection.sdkPresent) return
        val text = message.ifBlank {
            "DroidBridge test crash from React Native"
        }
        Handler(Looper.getMainLooper()).post {
            throw IllegalStateException(text)
        }
    }

    companion object {
        const val NAME = "DroidBridge"
        const val ADAPTER_VERSION = "0.3.0-alpha.8"
    }
}
