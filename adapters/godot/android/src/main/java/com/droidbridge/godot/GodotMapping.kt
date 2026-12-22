package com.droidbridge.godot

/**
 * Pure value mapping between GDScript friendly arguments and the
 * DroidBridge debug SDK API. No Android or Godot types here, so this
 * is unit testable on the JVM.
 *
 * GDScript has no null int, so the wrapper uses sentinels: a status
 * code of zero or below means no HTTP response, a byte count below
 * zero means unknown, and an empty failure type means no failure.
 */
internal object GodotMapping {

    private val levels = setOf("VERBOSE", "DEBUG", "INFO", "WARN", "ERROR")

    fun normalizeLevel(level: String): String =
        level.trim().uppercase().takeIf { it in levels } ?: "INFO"

    fun nullableStatusCode(statusCode: Int): Int? =
        statusCode.takeIf { it > 0 }

    fun nullableByteCount(bytes: Long): Long? =
        bytes.takeIf { it >= 0L }

    fun blankToNull(value: String): String? =
        value.trim().ifBlank { null }

    data class NetworkArgs(
        val method: String,
        val url: String,
        val statusCode: Int?,
        val durationMs: Long,
        val requestBytes: Long?,
        val responseBytes: Long?,
        val failureType: String?
    )

    fun networkArgs(
        method: String,
        url: String,
        statusCode: Int,
        durationMs: Long,
        requestBytes: Long,
        responseBytes: Long,
        failureType: String
    ): NetworkArgs = NetworkArgs(
        method = method.trim().uppercase().ifBlank { "GET" },
        url = url.trim(),
        statusCode = nullableStatusCode(statusCode),
        durationMs = durationMs.coerceAtLeast(0L),
        requestBytes = nullableByteCount(requestBytes),
        responseBytes = nullableByteCount(responseBytes),
        failureType = blankToNull(failureType)
    )

    data class CaptureArgs(
        val message: String,
        val stackTrace: String,
        val source: String
    )

    /**
     * Stack trace and source stay non null strings so the call into
     * the SDK compiles whether its parameters are nullable or not.
     * Source defaults to "godot" so desktop filters can tell script
     * errors from native ones.
     */
    fun captureArgs(message: String, stackTrace: String, source: String): CaptureArgs =
        CaptureArgs(
            message = message.ifBlank { "GDScript error" },
            stackTrace = stackTrace,
            source = source.trim().ifBlank { "godot" }
        )

    /** Keys the GDScript wrapper promises in relay_state(). */
    fun relayStateMap(
        state: String,
        deliveredCount: Int,
        waitingCount: Int,
        sdkVersion: String
    ): Map<String, Any> = linkedMapOf(
        "state" to state,
        "delivered" to deliveredCount,
        "waiting" to waitingCount,
        "sdk_version" to sdkVersion
    )
}
