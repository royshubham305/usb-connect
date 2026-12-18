package com.droidbridge.debug

import java.util.UUID

data class DebugEvent(
    val eventId: String = UUID.randomUUID().toString(),
    val sessionId: String,
    val buildId: String,
    val packageName: String,
    val timestamp: Long = System.currentTimeMillis(),
    val sequence: Long = 0,
    val type: String,
    val severity: String,
    val payload: Map<String, Any?> = emptyMap(),
    val recovered: Boolean = false
) {
    fun toJson(): String {
        val map = LinkedHashMap<String, Any?>()
        map["protocol"] = "DBDP"
        map["version"] = "1.0"
        map["event_id"] = eventId
        map["session_id"] = sessionId
        map["build_id"] = buildId
        map["package"] = packageName
        map["timestamp"] = timestamp
        map["sequence"] = sequence
        map["type"] = type
        map["severity"] = severity
        map["recovered"] = recovered
        map["payload"] = payload
        return Json.write(map)
    }

    fun message(): String {
        val value = payload["message"]
        return value?.toString().orEmpty()
    }

    companion object {
        const val TYPE_HELLO = "HELLO"
        const val TYPE_LOG = "LOG"
        const val TYPE_CRASH = "CRASH"
        const val TYPE_HANDLED_ERROR = "HANDLED_ERROR"
        const val TYPE_PERF_SAMPLE = "PERF_SAMPLE"
        const val TYPE_FREEZE = "FREEZE"
        const val TYPE_FRAME = "FRAME"
        const val TYPE_LIFECYCLE = "LIFECYCLE"
        const val TYPE_NETWORK = "NETWORK"

        fun fromJson(text: String): DebugEvent {
            val root = Json.parse(text) as? Map<*, *>
                ?: throw IllegalArgumentException("Event JSON is not an object")
            fun string(key: String): String = root[key]?.toString().orEmpty()
            fun long(key: String): Long = (root[key] as? Number)?.toLong() ?: 0L
            @Suppress("UNCHECKED_CAST")
            val payload = (root["payload"] as? Map<String, Any?>) ?: emptyMap()
            return DebugEvent(
                eventId = string("event_id"),
                sessionId = string("session_id"),
                buildId = string("build_id"),
                packageName = string("package"),
                timestamp = long("timestamp"),
                sequence = long("sequence"),
                type = string("type"),
                severity = string("severity"),
                payload = payload,
                recovered = root["recovered"] == true
            )
        }
    }
}
