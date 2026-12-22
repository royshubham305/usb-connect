package com.droidbridge.flutter

import android.os.Handler
import android.os.Looper
import io.flutter.embedding.engine.plugins.FlutterPlugin
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import java.lang.reflect.InvocationTargetException
import java.lang.reflect.Method

/**
 * Flutter shim for the DroidBridge debug SDK.
 *
 * This class holds no reference to any SDK type. The SDK is reached by
 * reflection only, by class name, so the plugin itself can ship in a
 * release build while the SDK stays out of it. The host app adds the
 * SDK with debugImplementation, which puts the SDK classes in debug
 * builds only. In a release build the lookup fails, every call answers
 * false or the unavailable state, and nothing else happens.
 *
 * The plugin package is com.droidbridge.flutter on purpose. A release
 * check that scans the APK for SDK class names under
 * com/droidbridge/debug must stay clean, and this shim adds no class
 * under that path. The only trace is the class name string below,
 * which is data, not SDK code.
 */
class DroidBridgeDebugPlugin : FlutterPlugin, MethodChannel.MethodCallHandler {

    private var channel: MethodChannel? = null

    override fun onAttachedToEngine(binding: FlutterPlugin.FlutterPluginBinding) {
        channel = MethodChannel(binding.binaryMessenger, CHANNEL_NAME).also {
            it.setMethodCallHandler(this)
        }
    }

    override fun onDetachedFromEngine(binding: FlutterPlugin.FlutterPluginBinding) {
        channel?.setMethodCallHandler(null)
        channel = null
    }

    override fun onMethodCall(call: MethodCall, result: MethodChannel.Result) {
        try {
            when (call.method) {
                "isAvailable" -> result.success(SdkBridge.isAvailable())
                "log" -> result.success(
                    SdkBridge.call(
                        "log",
                        arrayOf<Class<*>>(String::class.java, String::class.java, String::class.java),
                        arrayOf<Any?>(
                            call.argument<String>("level") ?: "INFO",
                            call.argument<String>("tag") ?: "Flutter",
                            call.argument<String>("message") ?: ""
                        )
                    )
                )
                "captureError" -> result.success(
                    SdkBridge.call(
                        "captureMessage",
                        arrayOf<Class<*>>(String::class.java, String::class.java, String::class.java),
                        arrayOf<Any?>(
                            call.argument<String>("message") ?: "Captured error",
                            call.argument<String>("stackTrace"),
                            call.argument<String>("source") ?: "flutter"
                        )
                    )
                )
                "setBuildLabel" -> result.success(
                    SdkBridge.call(
                        "setBuildLabel",
                        arrayOf<Class<*>>(String::class.java),
                        arrayOf<Any?>(call.argument<String>("label") ?: "")
                    )
                )
                "relayState" -> result.success(relayState())
                "sendNow" -> result.success(
                    SdkBridge.call("sendNow", emptyArray<Class<*>>(), emptyArray<Any?>())
                )
                "setPerformanceEnabled" -> result.success(
                    SdkBridge.call(
                        "setPerformanceEnabled",
                        arrayOf<Class<*>>(Boolean::class.javaPrimitiveType!!),
                        arrayOf<Any?>(call.argument<Boolean>("enabled") ?: true)
                    )
                )
                "recordNetwork" -> result.success(recordNetwork(call))
                "triggerNativeCrash" -> result.success(triggerNativeCrash())
                else -> result.notImplemented()
            }
        } catch (error: Throwable) {
            // The Dart side turns a platform error into a safe false.
            result.error("droidbridge_error", error.message, null)
        }
    }

    private fun relayState(): Map<String, Any?> {
        val state = SdkBridge.callForValue("relayState", emptyArray<Class<*>>(), emptyArray<Any?>())
            ?: return mapOf(
                "available" to false,
                "state" to "unavailable",
                "deliveredCount" to 0,
                "waitingCount" to 0
            )
        return mapOf(
            "available" to true,
            "state" to (readProperty(state, "getState")?.toString() ?: "unavailable"),
            "deliveredCount" to ((readProperty(state, "getDeliveredCount") as? Number)?.toInt() ?: 0),
            "waitingCount" to ((readProperty(state, "getWaitingCount") as? Number)?.toInt() ?: 0)
        )
    }

    private fun recordNetwork(call: MethodCall): Boolean {
        // MethodChannel numbers arrive as Integer or Long depending on
        // size, so read them as Number and convert to the SDK types.
        fun longArg(name: String): Long? =
            (call.argument<Any>(name) as? Number)?.toLong()

        return SdkBridge.call(
            "recordNetwork",
            arrayOf<Class<*>>(
                String::class.java,
                String::class.java,
                Integer::class.java,
                Long::class.javaPrimitiveType!!,
                Long::class.java,
                Long::class.java,
                String::class.java
            ),
            arrayOf<Any?>(
                call.argument<String>("method") ?: "GET",
                call.argument<String>("url") ?: "",
                (call.argument<Any>("statusCode") as? Number)?.toInt(),
                longArg("durationMs") ?: 0L,
                longArg("requestBytes"),
                longArg("responseBytes"),
                call.argument<String>("failureType")
            )
        )
    }

    private fun triggerNativeCrash(): Boolean {
        if (!SdkBridge.isAvailable()) {
            // Release build, or the host forgot the debug line. A test
            // crash must never fire without the SDK there to record it.
            return false
        }
        // Throwing inside the method call handler would only become a
        // platform error reply, because the embedding catches it. Post
        // the throw to the main thread instead, after the reply, so it
        // reaches the uncaught exception handler the SDK installed.
        Handler(Looper.getMainLooper()).postDelayed(
            {
                throw RuntimeException("DroidBridge test crash from Flutter")
            },
            CRASH_DELAY_MS
        )
        return true
    }

    private fun readProperty(target: Any, getter: String): Any? {
        return try {
            target.javaClass.getMethod(getter).invoke(target)
        } catch (_: Throwable) {
            null
        }
    }

    companion object {
        const val CHANNEL_NAME = "com.droidbridge.debug/flutter"
        private const val CRASH_DELAY_MS = 150L
    }
}

/**
 * Reflection bridge to com.droidbridge.debug.DroidBridge, the SDK entry
 * point object. Looked up once, absence is cached too, because a build
 * either carries the SDK classes or it does not, that cannot change
 * while the process runs.
 */
private object SdkBridge {

    private const val SDK_CLASS_NAME = "com.droidbridge.debug.DroidBridge"

    @Volatile
    private var lookedUp = false

    @Volatile
    private var sdkClass: Class<*>? = null

    @Volatile
    private var sdkInstance: Any? = null

    fun isAvailable(): Boolean = resolve() != null

    /** Calls an SDK method that returns nothing useful. True on success. */
    fun call(name: String, types: Array<Class<*>>, args: Array<Any?>): Boolean {
        return try {
            val method = method(name, types) ?: return false
            method.invoke(sdkInstance, *args)
            true
        } catch (_: InvocationTargetException) {
            false
        } catch (_: Throwable) {
            false
        }
    }

    /** Calls an SDK method and returns its value, or null on any failure. */
    fun callForValue(name: String, types: Array<Class<*>>, args: Array<Any?>): Any? {
        return try {
            val method = method(name, types) ?: return null
            method.invoke(sdkInstance, *args)
        } catch (_: Throwable) {
            null
        }
    }

    private fun method(name: String, types: Array<Class<*>>): Method? {
        val clazz = resolve() ?: return null
        return try {
            clazz.getMethod(name, *types)
        } catch (_: Throwable) {
            // An older SDK without this method. Stay a no op rather
            // than failing the host app.
            null
        }
    }

    private fun resolve(): Class<*>? {
        if (lookedUp) {
            return sdkClass
        }
        synchronized(this) {
            if (lookedUp) {
                return sdkClass
            }
            try {
                val clazz = Class.forName(SDK_CLASS_NAME)
                // Kotlin object entry point.
                sdkInstance = clazz.getField("INSTANCE").get(null)
                sdkClass = clazz
            } catch (_: Throwable) {
                // ClassNotFoundException in release builds is the normal
                // path. Any other failure also means no SDK for us.
                sdkClass = null
                sdkInstance = null
            }
            lookedUp = true
            return sdkClass
        }
    }
}
