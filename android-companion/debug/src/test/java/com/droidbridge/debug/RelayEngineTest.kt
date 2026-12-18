package com.droidbridge.debug

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class RelayEngineTest {

    @get:Rule
    val temp = TemporaryFolder()

    private fun event(id: String, sequence: Long, message: String = "hi") = DebugEvent(
        eventId = id,
        sessionId = "session1",
        buildId = "1.0+1",
        packageName = "com.example.app",
        timestamp = 1_800_000_000_000L,
        sequence = sequence,
        type = DebugEvent.TYPE_LOG,
        severity = "INFO",
        payload = mapOf("message" to message)
    )

    private class FakeTransport(
        var helloReply: RelayReplyData?,
        var submitReply: (List<String>) -> RelayReplyData?
    ) : RelayTransport {
        var helloCalls = 0
        val submittedBatches = mutableListOf<List<String>>()

        override fun hello(): RelayReplyData? {
            helloCalls++
            return helloReply
        }

        override fun submit(eventJsonList: List<String>): RelayReplyData? {
            submittedBatches.add(eventJsonList)
            return submitReply(eventJsonList)
        }
    }

    private fun acceptingTransport(): FakeTransport = FakeTransport(
        helloReply = RelayReplyData(state = "approved"),
        submitReply = { batch ->
            val ids = batch.map { json ->
                DebugEvent.fromJson(json).eventId
            }
            RelayReplyData(state = "approved", acceptedIds = ids)
        }
    )

    @Test
    fun batchPlannerCapsCountBytesAndSkipsDelivered() {
        val events = (1..30).map { event("e-$it", it.toLong()) }
        val batch = BatchPlanner.plan(events, setOf("e-1", "e-2"))
        assertEquals(20, batch.size)
        assertEquals("e-3", batch.first().eventId)

        val big = (1..5).map { event("big-$it", it.toLong(), "x".repeat(40 * 1024)) }
        val byteBatch = BatchPlanner.plan(big, emptySet())
        assertEquals(3, byteBatch.size)
        val bytes = byteBatch.sumOf { it.toJson().toByteArray(Charsets.UTF_8).size }
        assertTrue(bytes <= BatchPlanner.MAX_BATCH_BYTES)
    }

    @Test
    fun deliveredStatePersistsAndPrunes() {
        val dir = temp.newFolder()
        val state = DeliveredState(dir)
        state.mark(listOf("a", "b"))
        assertEquals(setOf("a", "b"), DeliveredState(dir).load())
        state.prune(setOf("b"))
        assertEquals(setOf("b"), DeliveredState(dir).load())
    }

    @Test
    fun missingCompanionState() {
        val engine = RelayEngine(
            eventsSupplier = { listOf(event("e-1", 1)) },
            deliveredState = DeliveredState(temp.newFolder()),
            transportSupplier = { null }
        )
        val outcome = engine.attempt()
        assertEquals(RelayEngine.STATE_COMPANION_MISSING, outcome.stateWord)
        assertEquals(0 to 1, engine.counts())
    }

    @Test
    fun pendingKeepsEventsWaiting() {
        val transport = FakeTransport(
            helloReply = RelayReplyData(state = "pending"),
            submitReply = { RelayReplyData(state = "pending") }
        )
        val engine = RelayEngine(
            eventsSupplier = { listOf(event("e-1", 1)) },
            deliveredState = DeliveredState(temp.newFolder()),
            transportSupplier = { transport }
        )
        val outcome = engine.attempt()
        assertEquals(RelayEngine.STATE_WAITING, outcome.stateWord)
        assertTrue(outcome.retryAfterMs > 0)
        assertTrue(transport.submittedBatches.isEmpty())
        assertEquals(0 to 1, engine.counts())
    }

    @Test
    fun approvedDeliversOldestFirstAndMarksDelivered() {
        val events = (1..25).map { event("e-$it", it.toLong()) }
        val transport = acceptingTransport()
        val delivered = DeliveredState(temp.newFolder())
        val engine = RelayEngine({ events }, delivered, { transport })
        val outcome = engine.attempt()
        assertEquals(RelayEngine.STATE_CONNECTED, outcome.stateWord)
        assertEquals(2, transport.submittedBatches.size)
        assertEquals(20, transport.submittedBatches[0].size)
        assertEquals(5, transport.submittedBatches[1].size)
        assertEquals(25 to 0, engine.counts())

        // A second attempt sends nothing again.
        engine.attempt()
        assertEquals(2, transport.submittedBatches.size)
    }

    @Test
    fun duplicateAndRejectedIdsStopResending() {
        val events = listOf(event("e-1", 1), event("e-2", 2))
        val transport = FakeTransport(
            helloReply = RelayReplyData(state = "approved"),
            submitReply = {
                RelayReplyData(
                    state = "approved",
                    duplicateIds = listOf("e-1"),
                    rejectedIds = listOf("e-2"),
                    rejectedCount = 1
                )
            }
        )
        val engine = RelayEngine(
            { events }, DeliveredState(temp.newFolder()), { transport }
        )
        engine.attempt()
        assertEquals(2 to 0, engine.counts())
        engine.attempt()
        assertEquals(1, transport.submittedBatches.size)
    }

    @Test
    fun revokedAndIncompatibleStates() {
        val revoked = RelayEngine(
            { listOf(event("e-1", 1)) },
            DeliveredState(temp.newFolder()),
            { FakeTransport(RelayReplyData(state = "revoked")) { null } }
        )
        assertEquals(RelayEngine.STATE_REVOKED, revoked.attempt().stateWord)

        val incompatible = RelayEngine(
            { listOf(event("e-1", 1)) },
            DeliveredState(temp.newFolder()),
            { FakeTransport(RelayReplyData(state = "incompatible")) { null } }
        )
        assertEquals(
            RelayEngine.STATE_INCOMPATIBLE, incompatible.attempt().stateWord
        )
    }

    @Test
    fun retryLaterKeepsConnectedAndWaits() {
        val transport = FakeTransport(
            helloReply = RelayReplyData(state = "approved"),
            submitReply = {
                RelayReplyData(
                    state = "approved", retryLater = true, retryAfterMs = 45_000
                )
            }
        )
        val engine = RelayEngine(
            { listOf(event("e-1", 1)) },
            DeliveredState(temp.newFolder()),
            { transport }
        )
        val outcome = engine.attempt()
        assertEquals(RelayEngine.STATE_CONNECTED, outcome.stateWord)
        assertEquals(45_000L, outcome.retryAfterMs)
        assertEquals(0 to 1, engine.counts())
    }

    @Test
    fun discoveryPrefersCompanionThenTestVariant() {
        val test = RelayCandidate(
            "com.droidbridge.companion.test", "com.droidbridge.companion.test.debugrelay"
        )
        val real = RelayCandidate(
            "com.droidbridge.companion", "com.droidbridge.companion.debugrelay"
        )
        val other = RelayCandidate("com.example.other", "com.example.other.debugrelay")
        assertEquals(real, RelayDiscovery.choose(listOf(other, test, real)))
        assertEquals(test, RelayDiscovery.choose(listOf(other, test)))
        assertEquals(null, RelayDiscovery.choose(listOf(other)))
        assertEquals(null, RelayDiscovery.choose(emptyList()))
    }
}
