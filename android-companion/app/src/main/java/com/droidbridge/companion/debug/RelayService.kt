package com.droidbridge.companion.debug

/** Caller identity proven by Android, never taken from what the SDK claims. */
data class RelayCaller(
    val claimedPackage: String,
    val uidPackages: Set<String>,
    val certDigest: String,
    val appLabel: String
)

data class RelayReply(
    val state: String,
    val acceptedIds: List<String> = emptyList(),
    val duplicateIds: List<String> = emptyList(),
    val rejectedIds: List<String> = emptyList(),
    val rejectedCount: Int = 0,
    val retryLater: Boolean = false,
    val retryAfterMs: Long = 0,
    val message: String = ""
)

/**
 * Relay rules between the exported provider and the registry and store.
 * Identity check, version check, approval gate, batch caps and rate limit
 * live here so they can be unit tested without Android.
 */
internal class RelayService(
    private val registry: RelayRegistry,
    private val store: RelayEventStore,
    private val onNewPending: (RelayAppEntry) -> Unit = {},
    private val now: () -> Long = System::currentTimeMillis,
    private val maxCallsPerMinute: Int = MAX_CALLS_PER_MINUTE
) {
    private val callTimes = HashMap<String, ArrayDeque<Long>>()

    fun hello(caller: RelayCaller, protocolVersion: String): RelayReply =
        when (val gate = gate(caller, protocolVersion)) {
            is GateResult.Entry -> RelayReply(state = stateWord(gate.entry.state))
            is GateResult.Refused -> gate.reply
        }

    @Synchronized
    fun submit(
        caller: RelayCaller,
        protocolVersion: String,
        eventJsonList: List<String>
    ): RelayReply {
        val entry = when (val gate = gate(caller, protocolVersion)) {
            is GateResult.Entry -> gate.entry
            is GateResult.Refused -> return gate.reply
        }
        if (entry.state != RelayAppState.APPROVED) {
            // Nothing is stored before approval. The SDK keeps its events.
            return RelayReply(state = stateWord(entry.state))
        }
        val totalBytes = eventJsonList.sumOf { it.toByteArray(Charsets.UTF_8).size }
        if (eventJsonList.size > MAX_BATCH_EVENTS || totalBytes > MAX_BATCH_BYTES) {
            store.recordRejected(eventJsonList.size)
            return RelayReply(
                state = STATE_APPROVED,
                rejectedCount = eventJsonList.size,
                message = "Batch is too large."
            )
        }
        val retryAfter = rateLimitRetryAfter(caller)
        if (retryAfter > 0) {
            return RelayReply(
                state = STATE_APPROVED,
                retryLater = true,
                retryAfterMs = retryAfter,
                message = "Too many calls. Retry later."
            )
        }
        val outcome = store.submit(caller.claimedPackage, eventJsonList)
        return RelayReply(
            state = STATE_APPROVED,
            acceptedIds = outcome.acceptedIds,
            duplicateIds = outcome.duplicateIds,
            rejectedIds = outcome.rejectedIds,
            rejectedCount = outcome.rejectedCount
        )
    }

    private sealed interface GateResult {
        data class Entry(val entry: RelayAppEntry) : GateResult
        data class Refused(val reply: RelayReply) : GateResult
    }

    private fun gate(caller: RelayCaller, protocolVersion: String): GateResult {
        if (!isCallerValid(caller)) {
            return GateResult.Refused(
                RelayReply(
                    state = STATE_REJECTED,
                    message = "Caller identity could not be proven."
                )
            )
        }
        if (protocolVersion != RelayEventStore.PROTOCOL_VERSION) {
            return GateResult.Refused(
                RelayReply(
                    state = STATE_INCOMPATIBLE,
                    message = "Protocol version is not accepted."
                )
            )
        }
        val contact = registry.contact(
            packageName = caller.claimedPackage,
            appLabel = caller.appLabel,
            certDigest = caller.certDigest,
            now = now()
        )
        if (contact.createdPending) {
            try {
                onNewPending(contact.entry)
            } catch (_: Exception) {
                // A failed notification must not break the relay call.
            }
        }
        return GateResult.Entry(contact.entry)
    }

    private fun rateLimitRetryAfter(caller: RelayCaller): Long {
        val current = now()
        val key = caller.claimedPackage + "|" + caller.certDigest.lowercase()
        val times = callTimes.getOrPut(key) { ArrayDeque() }
        while (times.isNotEmpty() && current - times.first() >= RATE_WINDOW_MS) {
            times.removeFirst()
        }
        if (times.size >= maxCallsPerMinute) {
            val oldest = times.firstOrNull() ?: current
            return (oldest + RATE_WINDOW_MS - current).coerceAtLeast(1)
        }
        times.addLast(current)
        return 0
    }

    private fun stateWord(state: RelayAppState): String = when (state) {
        RelayAppState.PENDING -> STATE_PENDING
        RelayAppState.APPROVED -> STATE_APPROVED
        RelayAppState.REVOKED -> STATE_REVOKED
    }

    companion object {
        const val STATE_APPROVED = "approved"
        const val STATE_PENDING = "pending"
        const val STATE_REVOKED = "revoked"
        const val STATE_INCOMPATIBLE = "incompatible"
        const val STATE_REJECTED = "rejected"
        const val MAX_BATCH_EVENTS = 20
        const val MAX_BATCH_BYTES = 128 * 1024
        const val MAX_CALLS_PER_MINUTE = 60
        private const val RATE_WINDOW_MS = 60_000L

        /** The claimed package must own the calling UID and carry a digest. */
        internal fun isCallerValid(caller: RelayCaller): Boolean {
            if (caller.claimedPackage.isBlank()) return false
            if (caller.claimedPackage !in caller.uidPackages) return false
            val digest = caller.certDigest.trim()
            if (digest.length < 32) return false
            return digest.all { it.isDigit() || it in 'a'..'f' || it in 'A'..'F' }
        }
    }
}

/** Registry, store and service together. One instance per companion process. */
internal class RelayCore(
    val registry: RelayRegistry,
    val store: RelayEventStore,
    val service: RelayService
)
