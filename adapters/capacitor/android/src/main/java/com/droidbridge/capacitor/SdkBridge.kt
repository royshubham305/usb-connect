package com.droidbridge.capacitor

import java.lang.reflect.InvocationTargetException
import java.lang.reflect.Method

/**
 * Reflection bridge to the DroidBridge debug SDK.
 *
 * The SDK is a compileOnly dependency of this plugin and a
 * debugImplementation dependency of the host app, so in a release
 * build the SDK classes are simply not in the APK. Nothing in this
 * file imports or links against an SDK class. Every call looks the
 * SDK up by name at runtime and quietly does nothing when it is
 * absent, which is what makes the same plugin code safe to ship in
 * release builds.
 *
 * SDK entry point: com.droidbridge.debug.DroidBridge, a Kotlin object.
 */
internal object SdkBridge {

    private const val SDK_CLASS = "com.droidbridge.debug.DroidBridge"

    @Volatile
    private var lookupDone = false

    @Volatile
    private var sdkInstance: Any? = null

    @Volatile
    private var sdkClass: Class<*>? = null

    /** True when the debug SDK is present in this build. */
    fun isAvailable(): Boolean = instance() != null

    private fun instance(): Any? {
        if (!lookupDone) {
            synchronized(this) {
                if (!lookupDone) {
                    try {
                        val clazz = Class.forName(SDK_CLASS)
                        sdkClass = clazz
                        // Kotlin object singleton.
                        sdkInstance = clazz.getField("INSTANCE").get(null)
                    } catch (_: Throwable) {
                        // ClassNotFoundException in release builds is
                        // the expected path, not an error.
                        sdkClass = null
                        sdkInstance = null
                    }
                    lookupDone = true
                }
            }
        }
        return sdkInstance
    }

    private fun method(name: String, vararg types: Class<*>): Method? {
        val clazz = sdkClass ?: return null
        return try {
            clazz.getMethod(name, *types)
        } catch (_: Throwable) {
            null
        }
    }

    private fun call(name: String, types: Array<Class<*>>, vararg args: Any?): Any? {
        val target = instance() ?: return null
        val found = method(name, *types) ?: return null
        return try {
            found.invoke(target, *args)
        } catch (error: InvocationTargetException) {
            // The SDK is written to never throw into the host app.
            // If it ever does, the adapter still must not.
            null
        } catch (_: Throwable) {
            null
        }
    }

    fun log(level: String, tag: String, message: String) {
        call(
            "log",
            arrayOf(String::class.java, String::class.java, String::class.java),
            level, tag, message
        )
    }

    /**
     * Sends a JavaScript error to the SDK. Prefers the SDK
     * captureMessage(message, stackTrace, source) entry point. Alpha 8
     * provides it. With an older SDK this falls back to an ERROR log
     * carrying the message, source and stack text.
     * The fallback is deliberate and documented in the README, it is
     * not a silent claim of a handled error event.
     */
    fun captureMessage(message: String, stackTrace: String, source: String) {
        if (!isAvailable()) return
        val capture = method(
            "captureMessage",
            String::class.java, String::class.java, String::class.java
        )
        if (capture != null) {
            call(
                "captureMessage",
                arrayOf(String::class.java, String::class.java, String::class.java),
                message, stackTrace, source
            )
            return
        }
        val body = buildString {
            append(message)
            if (stackTrace.isNotBlank()) {
                append('\n')
                append(stackTrace)
            }
        }
        // The SDK log message field is capped, keep the head of the
        // stack where the throwing frame lives.
        log("ERROR", source.take(64).ifBlank { "Capacitor" }, body.take(4000))
    }

    fun setBuildLabel(label: String) {
        call("setBuildLabel", arrayOf(String::class.java), label)
    }

    data class RelaySnapshot(
        val state: String,
        val deliveredCount: Int,
        val waitingCount: Int,
        val available: Boolean
    )

    fun relayState(): RelaySnapshot {
        if (!isAvailable()) {
            return RelaySnapshot("unavailable", 0, 0, false)
        }
        val state = call("relayState", emptyArray())
            ?: return RelaySnapshot("unavailable", 0, 0, false)
        // RelayState is a Kotlin data class with state,
        // deliveredCount and waitingCount properties. Read them by
        // getter name so no SDK type is linked here.
        val word = readProperty(state, "getState") as? String ?: "unavailable"
        val delivered = (readProperty(state, "getDeliveredCount") as? Number)?.toInt() ?: 0
        val waiting = (readProperty(state, "getWaitingCount") as? Number)?.toInt() ?: 0
        return RelaySnapshot(word, delivered, waiting, true)
    }

    private fun readProperty(target: Any, getter: String): Any? {
        return try {
            target.javaClass.getMethod(getter).invoke(target)
        } catch (_: Throwable) {
            null
        }
    }

    fun sendNow() {
        call("sendNow", emptyArray())
    }

    fun setPerformanceEnabled(enabled: Boolean) {
        call(
            "setPerformanceEnabled",
            arrayOf(Boolean::class.javaPrimitiveType!!),
            enabled
        )
    }

    fun recordNetwork(
        method: String,
        url: String,
        statusCode: Int?,
        durationMs: Long,
        requestBytes: Long?,
        responseBytes: Long?,
        failureType: String?
    ) {
        // SDK signature: recordNetwork(String, String, Integer, long,
        // Long, Long, String). The SDK strips query values itself and
        // keeps only method, host and path.
        call(
            "recordNetwork",
            arrayOf(
                String::class.java,
                String::class.java,
                Integer::class.java,
                Long::class.javaPrimitiveType!!,
                Long::class.java,
                Long::class.java,
                String::class.java
            ),
            method, url, statusCode, durationMs,
            requestBytes, responseBytes, failureType
        )
    }
}
