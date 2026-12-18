package com.droidbridge.companion.debug

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.longOrNull

/** Heap figures over a window of PERF_SAMPLE payloads, in bytes. */
internal data class HeapStats(
    val minBytes: Long,
    val maxBytes: Long,
    val averageBytes: Double
)

/** CPU figures over a window of PERF_SAMPLE payloads, in percent. */
internal data class CpuStats(
    val minPercent: Double,
    val maxPercent: Double,
    val averagePercent: Double
)

/**
 * Aggregate over the newest PERF_SAMPLE payloads for one package.
 * sampleCount counts every sample in the window. Heap and CPU figures
 * cover only the samples that carried a readable value, and stay null
 * when no sample in the window did.
 */
internal data class PerfSummary(
    val sampleCount: Int,
    val heap: HeapStats?,
    val cpu: CpuStats?
)

/**
 * Pure aggregation for stage 6 performance samples, kept apart from the
 * store and channel so it can be unit tested on its own.
 *
 * Payload field names the SDK is expected to send are heapUsedBytes and
 * cpuPercent. Reading is tolerant of the likely aliases below, and of
 * numbers sent as strings, so a naming drift in the SDK degrades to a
 * missing figure instead of a broken summary. Negative values and
 * non finite values are ignored as unreadable.
 */
internal object PerfSummaryCalculator {

    private val HEAP_FIELDS = listOf(
        "heapUsedBytes",
        "javaHeapUsedBytes",
        "heapUsed",
        "javaHeapUsed",
        "usedHeapBytes"
    )

    private val CPU_FIELDS = listOf(
        "cpuPercent",
        "processCpuPercent",
        "cpuUsagePercent",
        "processCpuUsagePercent"
    )

    fun summarize(payloads: List<JsonObject>): PerfSummary {
        val heapValues = payloads.mapNotNull { heapUsedBytes(it) }
        val cpuValues = payloads.mapNotNull { cpuPercent(it) }
        return PerfSummary(
            sampleCount = payloads.size,
            heap = if (heapValues.isEmpty()) {
                null
            } else {
                HeapStats(
                    minBytes = heapValues.min(),
                    maxBytes = heapValues.max(),
                    averageBytes = heapValues.average()
                )
            },
            cpu = if (cpuValues.isEmpty()) {
                null
            } else {
                CpuStats(
                    minPercent = cpuValues.min(),
                    maxPercent = cpuValues.max(),
                    averagePercent = cpuValues.average()
                )
            }
        )
    }

    fun heapUsedBytes(payload: JsonObject): Long? =
        firstLong(payload, HEAP_FIELDS)?.takeIf { it >= 0 }

    fun cpuPercent(payload: JsonObject): Double? =
        firstDouble(payload, CPU_FIELDS)?.takeIf { it >= 0.0 && it.isFinite() }

    /**
     * The payload object of a stored event envelope. Falls back to the
     * envelope itself when there is no payload object, and returns null
     * when the event JSON cannot be read at all.
     */
    fun payloadOf(eventJson: String): JsonObject? {
        val root = try {
            Json.parseToJsonElement(eventJson).jsonObject
        } catch (_: Exception) {
            return null
        }
        return (root["payload"] as? JsonObject) ?: root
    }

    private fun firstLong(payload: JsonObject, fields: List<String>): Long? {
        for (field in fields) {
            val primitive = payload[field] as? JsonPrimitive ?: continue
            if (primitive is JsonNull) continue
            primitive.longOrNull?.let { return it }
            primitive.doubleOrNull?.takeIf { it.isFinite() }?.let { return it.toLong() }
            primitive.contentOrNull?.trim()?.toLongOrNull()?.let { return it }
            primitive.contentOrNull?.trim()?.toDoubleOrNull()
                ?.takeIf { it.isFinite() }?.let { return it.toLong() }
        }
        return null
    }

    private fun firstDouble(payload: JsonObject, fields: List<String>): Double? {
        for (field in fields) {
            val primitive = payload[field] as? JsonPrimitive ?: continue
            if (primitive is JsonNull) continue
            primitive.doubleOrNull?.let { return it }
            primitive.contentOrNull?.trim()?.toDoubleOrNull()?.let { return it }
        }
        return null
    }
}

/**
 * One exact rule for whether a NETWORK event counts as a failure, shared
 * by the status count here and mirrored by the desktop and MCP sides:
 * the payload failureType is a non blank string (or boolean true), or
 * the payload statusCode is 0 (no response) or 400 or above. Snake case
 * aliases failure_type and status_code are read the same way. A NETWORK
 * event with neither field, or with a status below 400 and no failure
 * type, is not a failure. Slow successes are not failures either.
 */
internal object NetworkFailure {

    private val FAILURE_TYPE_FIELDS = listOf("failureType", "failure_type")
    private val STATUS_CODE_FIELDS = listOf(
        "statusCode",
        "status_code",
        "httpStatusCode",
        "httpStatus"
    )

    fun isFailure(payload: JsonObject?): Boolean {
        if (payload == null) return false
        for (field in FAILURE_TYPE_FIELDS) {
            val primitive = payload[field] as? JsonPrimitive ?: continue
            if (primitive is JsonNull) continue
            if (primitive.booleanOrNull == true) return true
            if (!primitive.isString) continue
            if (!primitive.contentOrNull.isNullOrBlank()) return true
        }
        for (field in STATUS_CODE_FIELDS) {
            val primitive = payload[field] as? JsonPrimitive ?: continue
            if (primitive is JsonNull) continue
            val code = primitive.longOrNull
                ?: primitive.contentOrNull?.trim()?.toLongOrNull()
                ?: continue
            if (code == 0L || code >= 400L) return true
        }
        return false
    }

    fun isFailureEvent(eventJson: String): Boolean =
        isFailure(PerfSummaryCalculator.payloadOf(eventJson))
}
