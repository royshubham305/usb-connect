package com.droidbridge.reactnative

import java.lang.reflect.Method
import java.util.concurrent.ConcurrentHashMap

/**
 * Reflection bridge to the DroidBridge debug SDK.
 *
 * This adapter ships in every build of the host app, release
 * included, so it must never reference SDK classes directly. The
 * SDK is added by the host with debugImplementation only. In a
 * release build the class lookup below simply fails, [sdkPresent]
 * stays false, and every call becomes a no-op. The release APK
 * therefore contains this small adapter and no SDK code at all.
 *
 * Only the dotted class name appears here, as a plain string. The
 * repo release check script searches dex files for the slash form
 * of the SDK package and for its init provider, so a clean release
 * build with this adapter still passes that check.
 */
internal object DroidBridgeReflection {

    private const val SDK_CLASS_NAME = "com.droidbridge.debug.DroidBridge"

    private val sdkClass: Class<*>? by lazy {
        try {
            Class.forName(SDK_CLASS_NAME)
        } catch (_: Throwable) {
            null
        }
    }

    private val sdkInstance: Any? by lazy {
        try {
            // Kotlin object singleton.
            sdkClass?.getField("INSTANCE")?.get(null)
        } catch (_: Throwable) {
            null
        }
    }

    private val methodCache = ConcurrentHashMap<String, Method>()
    private val missingMethods: MutableSet<String> =
        ConcurrentHashMap.newKeySet()

    val sdkPresent: Boolean
        get() = sdkInstance != null

    private fun method(name: String, vararg params: Class<*>): Method? {
        val key = name + "(" + params.joinToString(",") { it.name } + ")"
        methodCache[key]?.let { return it }
        if (missingMethods.contains(key)) return null
        val found = try {
            sdkClass?.getMethod(name, *params)
        } catch (_: Throwable) {
            null
        }
        if (found == null) {
            missingMethods.add(key)
        } else {
            methodCache[key] = found
        }
        return found
    }

    /** Invoke one SDK method. Returns null on any failure. */
    private fun invoke(name: String, params: Array<Class<*>>, args: Array<Any?>): Any? {
        val instance = sdkInstance ?: return null
        val target = method(name, *params) ?: return null
        return try {
            target.invoke(instance, *args)
        } catch (_: Throwable) {
            // The adapter must never crash the host app. The one
            // deliberate exception is triggerNativeCrash, which
            // throws on purpose and does not come through here.
            null
        }
    }

    private val stringClass: Class<*> = String::class.java

    fun log(level: String, tag: String, message: String) {
        invoke(
            "log",
            arrayOf<Class<*>>(stringClass, stringClass, stringClass),
            arrayOf<Any?>(level, tag, message)
        )
    }

    /**
     * Record a JS error with its JS stack trace. Newer SDK builds
     * expose captureMessage(message, stackTrace, source) for exactly
     * this. If the host app carries an older SDK without it, fall
     * back to an ERROR log carrying the message and stack, so the
     * evidence still reaches the companion instead of vanishing.
     */
    fun captureMessage(message: String, stackTrace: String, source: String) {
        if (!sdkPresent) return
        val target = method(
            "captureMessage", stringClass, stringClass, stringClass
        )
        if (target != null) {
            invoke(
                "captureMessage",
                arrayOf<Class<*>>(stringClass, stringClass, stringClass),
                arrayOf<Any?>(message, stackTrace, source)
            )
            return
        }
        val combined = if (stackTrace.isBlank()) {
            message
        } else {
            message + "\n" + stackTrace
        }
        log("ERROR", source.ifBlank { "react-native" }, combined)
    }

    fun setBuildLabel(label: String) {
        invoke("setBuildLabel", arrayOf<Class<*>>(stringClass), arrayOf<Any?>(label))
    }

    fun sendNow() {
        invoke("sendNow", emptyArray<Class<*>>(), emptyArray<Any?>())
    }

    fun setPerformanceEnabled(enabled: Boolean) {
        invoke(
            "setPerformanceEnabled",
            arrayOf<Class<*>>(java.lang.Boolean.TYPE),
            arrayOf<Any?>(enabled)
        )
    }

    fun recordNetwork(
        methodName: String,
        url: String,
        statusCode: Int?,
        durationMs: Long,
        requestBytes: Long?,
        responseBytes: Long?,
        failureType: String?
    ) {
        // Kotlin nullable Int and Long compile to the boxed types,
        // and the plain Long parameter to the primitive type.
        invoke(
            "recordNetwork",
            arrayOf<Class<*>>(
                stringClass,
                stringClass,
                Integer::class.java,
                java.lang.Long.TYPE,
                java.lang.Long::class.java,
                java.lang.Long::class.java,
                stringClass
            ),
            arrayOf<Any?>(
                methodName,
                url,
                statusCode,
                durationMs,
                requestBytes,
                responseBytes,
                failureType
            )
        )
    }

    data class RelaySnapshot(
        val state: String,
        val deliveredCount: Int,
        val waitingCount: Int,
        val available: Boolean
    )

    fun relayState(): RelaySnapshot {
        val unavailable = RelaySnapshot("unavailable", 0, 0, false)
        val result = invoke("relayState", emptyArray<Class<*>>(), emptyArray<Any?>())
            ?: return unavailable
        return try {
            val type = result.javaClass
            val state = type.getMethod("getState").invoke(result) as? String
            val delivered =
                (type.getMethod("getDeliveredCount").invoke(result) as? Number)
                    ?.toInt() ?: 0
            val waiting =
                (type.getMethod("getWaitingCount").invoke(result) as? Number)
                    ?.toInt() ?: 0
            RelaySnapshot(
                state = state?.ifBlank { "unavailable" } ?: "unavailable",
                deliveredCount = delivered.coerceAtLeast(0),
                waitingCount = waiting.coerceAtLeast(0),
                available = true
            )
        } catch (_: Throwable) {
            unavailable
        }
    }
}
