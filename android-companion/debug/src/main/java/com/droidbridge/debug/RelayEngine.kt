package com.droidbridge.debug

import java.io.File

/**
 * Relay state for the host app to show.
 * State words: companion_missing, waiting_for_approval, connected,
 * revoked, incompatible.
 */
data class RelayState(
    val state: String,
    val deliveredCount: Int,
    val waitingCount: Int
)

internal data class RelayReplyData(
    val state: String,
    val acceptedIds: List<String> = emptyList(),
    val duplicateIds: List<String> = emptyList(),
    val rejectedIds: List<String> = emptyList(),
    val rejectedCount: Int = 0,
    val retryLater: Boolean = false,
    val retryAfterMs: Long = 0
)

/** One companion connection. Null reply means the call itself failed. */
internal interface RelayTransport {
    fun hello(): RelayReplyData?
    fun submit(eventJsonList: List<String>): RelayReplyData?
}

internal data class RelayCandidate(val packageName: String, val authority: String)

internal object RelayDiscovery {
    const val ACTION_DEBUG_RELAY = "com.droidbridge.action.DEBUG_RELAY"
    private const val COMPANION_PACKAGE = "com.droidbridge.companion"
    private const val COMPANION_TEST_PACKAGE = "com.droidbridge.companion.test"

    /** Prefer the real companion, then the test variant, else missing. */
    fun choose(candidates: List<RelayCandidate>): RelayCandidate? =
        candidates.firstOrNull { it.packageName == COMPANION_PACKAGE }
            ?: candidates.firstOrNull { it.packageName == COMPANION_TEST_PACKAGE }
}

/** Delivered event IDs, one per line, so resends never duplicate work. */
internal class DeliveredState(private val dir: File) {

    private val ids = LinkedHashSet<String>()
    private var loaded = false

    @Synchronized
    fun load(): Set<String> {
        ensureLoaded()
        return ids.toSet()
    }

    @Synchronized
    fun mark(newIds: Collection<String>) {
        ensureLoaded()
        if (ids.addAll(newIds)) persist()
    }

    /** Forget delivered IDs whose events left the local store. */
    @Synchronized
    fun prune(keepIds: Set<String>) {
        ensureLoaded()
        if (ids.retainAll(keepIds)) persist()
    }

    private fun ensureLoaded() {
        if (loaded) return
        loaded = true
        val file = File(dir, FILE_NAME)
        if (!file.isFile) return
        try {
            file.readLines(Charsets.UTF_8)
                .map { it.trim() }
                .filter { it.isNotEmpty() }
                .forEach { ids.add(it) }
        } catch (_: Exception) {
            ids.clear()
        }
    }

    private fun persist() {
        dir.mkdirs()
        val target = File(dir, FILE_NAME)
        val temp = File(dir, FILE_NAME + ".tmp")
        temp.writeText(ids.joinToString("\n"), Charsets.UTF_8)
        if (!temp.renameTo(target)) {
            target.writeText(ids.joinToString("\n"), Charsets.UTF_8)
            temp.delete()
        }
    }

    companion object {
        private const val FILE_NAME = "delivered.txt"
    }
}

internal object BatchPlanner {
    const val MAX_BATCH_EVENTS = 20
    const val MAX_BATCH_BYTES = 128 * 1024

    /** Oldest undelivered events first, capped by count and total bytes. */
    fun plan(
        events: List<DebugEvent>,
        deliveredIds: Set<String>,
        maxEvents: Int = MAX_BATCH_EVENTS,
        maxBytes: Int = MAX_BATCH_BYTES
    ): List<DebugEvent> {
        val batch = mutableListOf<DebugEvent>()
        var bytes = 0
        for (event in events.sortedBy { it.sequence }) {
            if (event.eventId in deliveredIds) continue
            if (batch.size >= maxEvents) break
            val eventBytes = event.toJson().toByteArray(Charsets.UTF_8).size
            if (batch.isNotEmpty() && bytes + eventBytes > maxBytes) break
            batch.add(event)
            bytes += eventBytes
        }
        return batch
    }
}

internal data class RelayAttemptOutcome(
    val stateWord: String,
    val retryAfterMs: Long
)

/**
 * Delivery logic beside the local store. Events are always saved locally
 * first. This only copies them to the companion and remembers what the
 * companion acknowledged. Pure logic with a fake transport in unit tests.
 */
internal class RelayEngine(
    private val eventsSupplier: () -> List<DebugEvent>,
    private val deliveredState: DeliveredState,
    private val transportSupplier: () -> RelayTransport?,
    // The real store answers these two without reading every stored event.
    private val undeliveredSupplier: (Set<String>) -> List<DebugEvent> = { eventsSupplier() },
    private val idsSupplier: () -> Set<String> = {
        eventsSupplier().mapTo(HashSet()) { it.eventId }
    }
) {
    @Volatile
    private var stateWord: String = STATE_COMPANION_MISSING

    fun stateWord(): String = stateWord

    fun counts(): Pair<Int, Int> {
        val ids = idsSupplier()
        val delivered = deliveredState.load()
        val deliveredCount = ids.count { it in delivered }
        return deliveredCount to (ids.size - deliveredCount)
    }

    @Synchronized
    fun attempt(): RelayAttemptOutcome {
        val transport = try {
            transportSupplier()
        } catch (_: Exception) {
            null
        }
        if (transport == null) {
            stateWord = STATE_COMPANION_MISSING
            return RelayAttemptOutcome(stateWord, RETRY_MISSING_MS)
        }
        val hello = try {
            transport.hello()
        } catch (_: Exception) {
            null
        } ?: return RelayAttemptOutcome(stateWord, RETRY_FAILURE_MS)
        when (hello.state) {
            "pending" -> {
                stateWord = STATE_WAITING
                return RelayAttemptOutcome(stateWord, RETRY_PENDING_MS)
            }
            "revoked" -> {
                stateWord = STATE_REVOKED
                return RelayAttemptOutcome(stateWord, 0)
            }
            "incompatible" -> {
                stateWord = STATE_INCOMPATIBLE
                return RelayAttemptOutcome(stateWord, 0)
            }
            "approved" -> stateWord = STATE_CONNECTED
            else -> return RelayAttemptOutcome(stateWord, RETRY_FAILURE_MS)
        }
        while (true) {
            val delivered = deliveredState.load()
            val batch = BatchPlanner.plan(undeliveredSupplier(delivered), delivered)
            if (batch.isEmpty()) {
                deliveredState.prune(idsSupplier())
                return RelayAttemptOutcome(stateWord, 0)
            }
            val reply = try {
                transport.submit(batch.map { it.toJson() })
            } catch (_: Exception) {
                null
            } ?: return RelayAttemptOutcome(stateWord, RETRY_FAILURE_MS)
            when (reply.state) {
                "approved" -> Unit
                "pending" -> {
                    stateWord = STATE_WAITING
                    return RelayAttemptOutcome(stateWord, RETRY_PENDING_MS)
                }
                "revoked" -> {
                    stateWord = STATE_REVOKED
                    return RelayAttemptOutcome(stateWord, 0)
                }
                "incompatible" -> {
                    stateWord = STATE_INCOMPATIBLE
                    return RelayAttemptOutcome(stateWord, 0)
                }
                else -> return RelayAttemptOutcome(stateWord, RETRY_FAILURE_MS)
            }
            if (reply.retryLater) {
                val wait = reply.retryAfterMs.coerceIn(1_000L, 120_000L)
                return RelayAttemptOutcome(stateWord, wait)
            }
            // Rejected events are malformed for good. Marking them delivered
            // stops one bad event from blocking every later event. The local
            // copy stays in the store either way.
            val done = reply.acceptedIds + reply.duplicateIds + reply.rejectedIds
            if (done.isEmpty()) {
                return RelayAttemptOutcome(stateWord, RETRY_FAILURE_MS)
            }
            deliveredState.mark(done)
        }
    }

    companion object {
        const val STATE_COMPANION_MISSING = "companion_missing"
        const val STATE_WAITING = "waiting_for_approval"
        const val STATE_CONNECTED = "connected"
        const val STATE_REVOKED = "revoked"
        const val STATE_INCOMPATIBLE = "incompatible"

        private const val RETRY_MISSING_MS = 60_000L
        private const val RETRY_PENDING_MS = 15_000L
        private const val RETRY_FAILURE_MS = 30_000L
    }
}
