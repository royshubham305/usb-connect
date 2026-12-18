package com.droidbridge.companion.debug

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import java.security.KeyPair
import java.util.UUID

class DebugChannelException(message: String) : Exception(message)

data class DebugHandshakeStart(
    val sessionId: String,
    val publicKey: String,
    val nonce: String,
    val proof: String,
    val expiresAt: Long
)

data class DebugFrame(
    val sessionId: String,
    val sequence: Long,
    val ciphertext: String
)

/**
 * Encrypted debug channel sessions for the companion.
 * Read operations over the relay event store: get_status, list_events,
 * get_event, get_latest_crash, get_latest_freeze and get_perf_summary.
 * Clearing events is not a channel operation. It lives in the
 * companion Debug section.
 * Pure JVM logic with an injectable clock for unit tests.
 */
internal class DebugChannelManager(
    private val secretBytes: () -> ByteArray,
    private val companionVersion: () -> String,
    private val relay: () -> RelayCore,
    private val now: () -> Long = System::currentTimeMillis
) {
    private class Session(
        val sessionId: String,
        val clientName: String,
        val transcript: String,
        val keyPair: KeyPair,
        val clientPublicKey: String,
        val clientNonce: ByteArray,
        val phoneNonce: ByteArray,
        val createdAt: Long,
        val expiresAt: Long
    ) {
        var active: Boolean = false
        var keys: DebugCrypto.SessionKeys? = null
        var lastClientSequence: Long = 0
        var nextPhoneSequence: Long = 1
        val responseCache = LinkedHashMap<String, String>()

        fun clear() {
            keys?.clear()
            keys = null
            clientNonce.fill(0)
            phoneNonce.fill(0)
            responseCache.clear()
        }
    }

    private val sessions = LinkedHashMap<String, Session>()

    @Synchronized
    fun start(
        clientName: String,
        version: String,
        clientPublicKey: String,
        clientNonceBase64: String
    ): DebugHandshakeStart {
        pruneExpired()
        if (version != DebugCrypto.VERSION) reject("Unsupported debug protocol version.")
        if (clientName.isBlank() || clientName.length > 128) reject("Invalid debug client.")
        val clientNonce = try {
            DebugCrypto.decodeBase64(clientNonceBase64, expectedBytes = 32)
        } catch (_: Exception) {
            reject("Invalid debug handshake.")
        }
        // One pending or active session per client. A new start replaces the old.
        sessions.values.filter { it.clientName == clientName }
            .map { it.sessionId }
            .forEach { removeSession(it) }
        if (sessions.size >= MAX_SESSIONS) reject("Too many debug sessions.")
        val keyPair = DebugCrypto.generateKeyPair()
        // Validate the peer key now so finish cannot be surprised later.
        try {
            DebugCrypto.sharedSecret(keyPair, clientPublicKey).fill(0)
        } catch (_: Exception) {
            reject("Invalid debug handshake.")
        }
        val phoneNonce = DebugCrypto.randomBytes(32)
        val sessionId = UUID.randomUUID().toString()
        val phonePublicKey = DebugCrypto.publicKeyBase64(keyPair)
        val phoneNonceBase64 = DebugCrypto.base64(phoneNonce)
        val transcript = DebugCrypto.transcript(
            clientName = clientName,
            clientPublicKey = clientPublicKey,
            clientNonce = clientNonceBase64,
            phonePublicKey = phonePublicKey,
            phoneNonce = phoneNonceBase64,
            sessionId = sessionId
        )
        val createdAt = now()
        val session = Session(
            sessionId = sessionId,
            clientName = clientName,
            transcript = transcript,
            keyPair = keyPair,
            clientPublicKey = clientPublicKey,
            clientNonce = clientNonce,
            phoneNonce = phoneNonce,
            createdAt = createdAt,
            expiresAt = createdAt + SESSION_TTL_MS
        )
        sessions[sessionId] = session
        return DebugHandshakeStart(
            sessionId = sessionId,
            publicKey = phonePublicKey,
            nonce = phoneNonceBase64,
            proof = DebugCrypto.proof(secretBytes(), "phone", transcript),
            expiresAt = session.expiresAt
        )
    }

    @Synchronized
    fun finish(sessionId: String, clientName: String, proof: String): Long {
        pruneExpired()
        val session = sessions[sessionId] ?: reject("Debug session is not available.")
        if (session.clientName != clientName || session.active ||
            now() > session.createdAt + PENDING_TTL_MS
        ) {
            removeSession(sessionId)
            reject("Debug session is not available.")
        }
        if (!DebugCrypto.proofMatches(secretBytes(), "client", session.transcript, proof)) {
            removeSession(sessionId)
            reject("Debug handshake proof was rejected.")
        }
        val shared = try {
            DebugCrypto.sharedSecret(session.keyPair, session.clientPublicKey)
        } catch (_: Exception) {
            removeSession(sessionId)
            reject("Invalid debug handshake.")
        }
        try {
            session.keys = DebugCrypto.deriveSessionKeys(
                sharedSecret = shared,
                clientNonce = session.clientNonce,
                phoneNonce = session.phoneNonce,
                sessionId = session.sessionId
            )
        } finally {
            shared.fill(0)
        }
        session.active = true
        return session.expiresAt
    }

    @Synchronized
    fun request(
        sessionId: String,
        clientName: String,
        sequence: Long,
        ciphertextBase64: String
    ): DebugFrame {
        pruneExpired()
        val session = sessions[sessionId] ?: reject("Debug session is not available.")
        val keys = session.keys
        if (!session.active || keys == null || session.clientName != clientName) {
            removeSession(sessionId)
            reject("Debug session is not available.")
        }
        if (sequence < 1 || sequence <= session.lastClientSequence) {
            removeSession(sessionId)
            reject("Debug frame sequence was rejected.")
        }
        val ciphertext = try {
            DebugCrypto.decodeBase64(ciphertextBase64)
        } catch (_: Exception) {
            removeSession(sessionId)
            reject("Debug frame was rejected.")
        }
        if (ciphertext.size > MAX_FRAME_BYTES) {
            removeSession(sessionId)
            reject("Debug frame is too large.")
        }
        val plaintext = try {
            DebugCrypto.decryptFrame(
                key = keys.clientToPhone,
                sessionId = sessionId,
                direction = "client",
                sequence = sequence,
                ciphertextAndTag = ciphertext
            )
        } catch (_: Exception) {
            removeSession(sessionId)
            reject("Debug frame was rejected.")
        }
        session.lastClientSequence = sequence
        val responsePlaintext = handlePlaintext(session, plaintext)
        val phoneSequence = session.nextPhoneSequence++
        val responseCiphertext = DebugCrypto.encryptFrame(
            key = keys.phoneToClient,
            sessionId = sessionId,
            direction = "phone",
            sequence = phoneSequence,
            plaintext = responsePlaintext.toByteArray(Charsets.UTF_8)
        )
        return DebugFrame(
            sessionId = sessionId,
            sequence = phoneSequence,
            ciphertext = DebugCrypto.base64(responseCiphertext)
        )
    }

    @Synchronized
    fun closeSession(sessionId: String) {
        removeSession(sessionId)
    }

    @Synchronized
    fun closeAll() {
        sessions.values.forEach { it.clear() }
        sessions.clear()
    }

    @Synchronized
    fun activeSessionCount(): Int {
        pruneExpired()
        return sessions.values.count { it.active }
    }

    private fun handlePlaintext(session: Session, plaintext: ByteArray): String {
        val request = try {
            Json.parseToJsonElement(plaintext.toString(Charsets.UTF_8)).jsonObject
        } catch (_: Exception) {
            return errorResponse("", "Debug request was not valid JSON.")
        }
        val requestId = request["requestId"]?.jsonPrimitive?.contentOrNull.orEmpty()
        if (requestId.isNotBlank()) {
            session.responseCache[requestId]?.let { return it }
        }
        val operation = request["operation"]?.jsonPrimitive?.contentOrNull.orEmpty()
        val params = (request["params"] as? JsonObject) ?: JsonObject(emptyMap())
        val response = try {
            when (operation) {
                "get_status" -> statusResponse(requestId, session)
                "list_events" -> listEventsResponse(requestId, params)
                "get_event" -> getEventResponse(requestId, params)
                "get_latest_crash" -> latestCrashResponse(requestId, params)
                "get_latest_freeze" -> latestFreezeResponse(requestId, params)
                "get_perf_summary" -> perfSummaryResponse(requestId, params)
                else -> errorResponse(requestId, "Unknown debug operation.")
            }
        } catch (_: Exception) {
            errorResponse(requestId, "Debug operation failed.")
        }
        if (requestId.isNotBlank()) {
            session.responseCache[requestId] = response
            while (session.responseCache.size > MAX_CACHED_RESPONSES) {
                val oldest = session.responseCache.keys.firstOrNull() ?: break
                session.responseCache.remove(oldest)
            }
        }
        return response
    }

    private fun statusResponse(requestId: String, session: Session): String {
        val core = relay()
        val stats = core.store.stats()
        return buildJsonObject {
            put("requestId", requestId)
            put("ok", true)
            put("operation", "get_status")
            put("companionVersion", companionVersion())
            put("debugProtocolVersion", DebugCrypto.VERSION)
            put("sessionExpiresAt", session.expiresAt)
            put("storedEventCount", stats.storedCount)
            put("droppedEventCount", stats.droppedCount)
            put("crashCount", stats.crashCount)
            put("freezeCount", stats.freezeCount)
            put("networkFailureCount", stats.networkFailureCount)
            put("approvedAppCount", core.registry.approvedCount())
            put("pendingAppCount", core.registry.pendingCount())
            put("newestReceiveSequence", stats.newestReceiveSequence)
        }.toString()
    }

    private fun listEventsResponse(requestId: String, params: JsonObject): String {
        val afterSequence = params["afterSequence"]?.jsonPrimitive?.longOrNull ?: 0L
        val limit = (params["limit"]?.jsonPrimitive?.intOrNull ?: DEFAULT_LIST_LIMIT)
            .coerceIn(1, MAX_LIST_LIMIT)
        val packageName = params["packageName"]?.jsonPrimitive?.contentOrNull
            ?.takeIf { it.isNotBlank() }
        val type = params["type"]?.jsonPrimitive?.contentOrNull
            ?.takeIf { it.isNotBlank() }
        if (type != null && type !in RelayEventStore.EVENT_TYPES) {
            return errorResponse(requestId, "Unknown event type filter.")
        }
        // One extra row tells us whether more events wait past this page.
        val fetched = relay().store.list(
            afterSequence = afterSequence,
            limit = limit + 1,
            packageName = packageName,
            type = type
        )
        val wrappers = mutableListOf<String>()
        var usedBytes = LIST_RESPONSE_OVERHEAD_BYTES
        for (event in fetched) {
            if (wrappers.size >= limit) break
            val wrapper = wrapperJson(event)
            val wrapperBytes = wrapper.toByteArray(Charsets.UTF_8).size + 1
            if (wrappers.isNotEmpty() &&
                usedBytes + wrapperBytes > MAX_LIST_RESPONSE_BYTES
            ) {
                break
            }
            wrappers.add(wrapper)
            usedBytes += wrapperBytes
        }
        val hasMore = fetched.size > wrappers.size
        val nextCursor = if (wrappers.isEmpty()) {
            afterSequence
        } else {
            fetched[wrappers.size - 1].receiveSequence
        }
        return buildString {
            append("{\"requestId\":")
            append(JsonPrimitive(requestId).toString())
            append(",\"ok\":true,\"operation\":\"list_events\",\"events\":[")
            append(wrappers.joinToString(","))
            append("],\"nextCursor\":")
            append(nextCursor)
            append(",\"hasMore\":")
            append(hasMore)
            append("}")
        }
    }

    private fun getEventResponse(requestId: String, params: JsonObject): String {
        val eventId = params["eventId"]?.jsonPrimitive?.contentOrNull
            ?.takeIf { it.isNotBlank() }
            ?: return errorResponse(requestId, "eventId is required.")
        val event = relay().store.getById(eventId)
            ?: return errorResponse(requestId, "Event not found.")
        return buildJsonObject {
            put("requestId", requestId)
            put("ok", true)
            put("operation", "get_event")
            put("event", Json.parseToJsonElement(wrapperJson(event)))
        }.toString()
    }

    private fun latestCrashResponse(requestId: String, params: JsonObject): String =
        latestEventResponse(requestId, params, "get_latest_crash") { packageName ->
            relay().store.latestCrash(packageName)
        }

    private fun latestFreezeResponse(requestId: String, params: JsonObject): String =
        latestEventResponse(requestId, params, "get_latest_freeze") { packageName ->
            relay().store.latestFreeze(packageName)
        }

    private fun latestEventResponse(
        requestId: String,
        params: JsonObject,
        operation: String,
        latest: (String?) -> StoredRelayEvent?
    ): String {
        val packageName = params["packageName"]?.jsonPrimitive?.contentOrNull
            ?.takeIf { it.isNotBlank() }
        val event = latest(packageName)
        return buildJsonObject {
            put("requestId", requestId)
            put("ok", true)
            put("operation", operation)
            if (event == null) {
                put("event", JsonNull)
            } else {
                put("event", Json.parseToJsonElement(wrapperJson(event)))
            }
        }.toString()
    }

    /**
     * Newest PERF_SAMPLE plus heap and CPU min, max and average over the
     * last count samples for a package, computed here from stored
     * payloads so the reply stays small. count defaults to 60 and is
     * capped at RelayEventStore.MAX_PERF_SUMMARY_SAMPLES, limit is read
     * as an alias. Without a packageName the window spans every package,
     * the same way get_latest_crash does. No samples is a plain empty
     * summary, latest and both figure objects null, sampleCount 0.
     */
    private fun perfSummaryResponse(requestId: String, params: JsonObject): String {
        val packageName = params["packageName"]?.jsonPrimitive?.contentOrNull
            ?.takeIf { it.isNotBlank() }
        val requested = params["count"]?.jsonPrimitive?.intOrNull
            ?: params["limit"]?.jsonPrimitive?.intOrNull
            ?: DEFAULT_PERF_SUMMARY_COUNT
        val count = requested.coerceIn(1, RelayEventStore.MAX_PERF_SUMMARY_SAMPLES)
        val samples = relay().store.perfSamples(packageName, count)
        val payloads = samples.mapNotNull { PerfSummaryCalculator.payloadOf(it.eventJson) }
        // sampleCount is the window size even if a payload is unreadable.
        val summary = PerfSummaryCalculator.summarize(payloads)
            .copy(sampleCount = samples.size)
        val latest = samples.lastOrNull()
        return buildJsonObject {
            put("requestId", requestId)
            put("ok", true)
            put("operation", "get_perf_summary")
            if (packageName == null) {
                put("packageName", JsonNull)
            } else {
                put("packageName", packageName)
            }
            put("requestedCount", count)
            put("sampleCount", summary.sampleCount)
            if (latest == null) {
                put("latest", JsonNull)
            } else {
                put("latest", Json.parseToJsonElement(wrapperJson(latest)))
            }
            val heap = summary.heap
            if (heap == null) {
                put("heapUsedBytes", JsonNull)
            } else {
                put("heapUsedBytes", buildJsonObject {
                    put("min", heap.minBytes)
                    put("max", heap.maxBytes)
                    put("average", heap.averageBytes)
                })
            }
            val cpu = summary.cpu
            if (cpu == null) {
                put("cpuPercent", JsonNull)
            } else {
                put("cpuPercent", buildJsonObject {
                    put("min", cpu.minPercent)
                    put("max", cpu.maxPercent)
                    put("average", cpu.averagePercent)
                })
            }
        }.toString()
    }

    private fun wrapperJson(event: StoredRelayEvent): String = buildJsonObject {
        put("receiveSequence", event.receiveSequence)
        put("event", Json.parseToJsonElement(event.eventJson))
    }.toString()

    private fun errorResponse(requestId: String, message: String): String =
        buildJsonObject {
            put("requestId", requestId)
            put("ok", false)
            put("error", message)
        }.toString()

    private fun pruneExpired() {
        val current = now()
        val expired = sessions.values.filter { session ->
            current > session.expiresAt ||
                (!session.active && current > session.createdAt + PENDING_TTL_MS)
        }.map { it.sessionId }
        expired.forEach { removeSession(it) }
    }

    private fun removeSession(sessionId: String) {
        sessions.remove(sessionId)?.clear()
    }

    private fun reject(message: String): Nothing = throw DebugChannelException(message)

    companion object {
        const val MAX_FRAME_BYTES: Int = 256 * 1024
        const val MAX_LIST_RESPONSE_BYTES: Int = 180 * 1024
        private const val LIST_RESPONSE_OVERHEAD_BYTES = 256
        private const val DEFAULT_LIST_LIMIT = 20
        private const val MAX_LIST_LIMIT = 50
        private const val DEFAULT_PERF_SUMMARY_COUNT = 60
        private const val MAX_SESSIONS = 8
        private const val MAX_CACHED_RESPONSES = 16
        private const val PENDING_TTL_MS = 90_000L
        private const val SESSION_TTL_MS = 12L * 60L * 60L * 1000L
    }
}
