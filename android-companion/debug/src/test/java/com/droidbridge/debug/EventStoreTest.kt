package com.droidbridge.debug

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class EventStoreTest {

    @get:Rule
    val temp = TemporaryFolder()

    private fun event(
        type: String,
        message: String,
        session: String = "session1"
    ): DebugEvent = DebugEvent(
        sessionId = session,
        buildId = "1.0+1",
        packageName = "com.example.testlab",
        type = type,
        severity = if (type == DebugEvent.TYPE_LOG) "INFO" else "ERROR",
        payload = mapOf("message" to message)
    )

    @Test
    fun eventJsonShapeAndEscaping() {
        val original = event(DebugEvent.TYPE_LOG, "quote \" newline \n tab \t backslash \\")
            .copy(sequence = 7)
        val json = original.toJson()
        assertTrue(json.contains("\"protocol\":\"DBDP\""))
        assertTrue(json.contains("\"version\":\"1.0\""))
        assertTrue(json.contains("\"event_id\""))
        assertTrue(json.contains("\"session_id\":\"session1\""))
        assertTrue(json.contains("\"sequence\":7"))
        val parsed = DebugEvent.fromJson(json)
        assertEquals(original.eventId, parsed.eventId)
        assertEquals(original.message(), parsed.message())
        assertEquals(7L, parsed.sequence)
    }

    @Test
    fun sequencePersistsAcrossStoreInstances() {
        val dir = File(temp.root, "droidbridge")
        val first = EventStore(dir)
        assertEquals(1L, first.write(event(DebugEvent.TYPE_HELLO, "start")).sequence)
        assertEquals(2L, first.write(event(DebugEvent.TYPE_LOG, "one")).sequence)
        val second = EventStore(dir)
        assertEquals(3L, second.write(event(DebugEvent.TYPE_LOG, "two")).sequence)
        assertEquals(listOf(1L, 2L, 3L), second.list().map { it.sequence })
    }

    @Test
    fun boundDropsOldestLogsBeforeCrashes() {
        val dir = File(temp.root, "bounded")
        val store = EventStore(dir, maxBytes = 3000)
        store.write(event(DebugEvent.TYPE_CRASH, "crash kept"))
        repeat(30) { index ->
            store.write(event(DebugEvent.TYPE_LOG, "log number $index with some padding text"))
        }
        val events = store.list()
        assertTrue("crash should survive log flood", events.any { it.type == DebugEvent.TYPE_CRASH })
        assertTrue("dropped counter should rise", store.droppedCount() > 0)
        val total = dir.listFiles { f -> f.name.endsWith(".json") && f.name != "state.json" }
            ?.sumOf { it.length() } ?: 0L
        assertTrue("store should stay near bound, was $total", total <= 3000)
    }

    @Test
    fun undeliveredSkipsDeliveredAndKeepsOrderAcrossRestart() {
        val dir = File(temp.root, "undelivered")
        val first = EventStore(dir)
        val ids = (1..5).map { first.write(event(DebugEvent.TYPE_PERF_SAMPLE, "n$it")).eventId }
        val store = EventStore(dir)
        assertEquals(ids.toSet(), store.ids())
        val waiting = store.undelivered(setOf(ids[0], ids[2]), limit = 2)
        assertEquals(listOf(ids[1], ids[3]), waiting.map { it.eventId })
    }

    @Test
    fun boundStillHoldsAfterRestart() {
        val dir = File(temp.root, "restart")
        val first = EventStore(dir, maxBytes = 3000)
        first.write(event(DebugEvent.TYPE_CRASH, "crash kept"))
        repeat(10) { first.write(event(DebugEvent.TYPE_FRAME, "frame $it")) }
        val second = EventStore(dir, maxBytes = 3000)
        repeat(10) { second.write(event(DebugEvent.TYPE_LOG, "log $it")) }
        val total = dir.listFiles { f -> f.name.endsWith(".json") && f.name != "state.json" }
            ?.sumOf { it.length() } ?: 0L
        assertTrue("store should stay in bound, was $total", total <= 3000)
        assertTrue(second.list().any { it.type == DebugEvent.TYPE_CRASH })
    }

    @Test
    fun truncationCapsEventSizeWithMarker() {
        val dir = File(temp.root, "truncate")
        val store = EventStore(dir)
        val big = DebugEvent(
            sessionId = "session1",
            buildId = "1.0+1",
            packageName = "com.example.testlab",
            type = DebugEvent.TYPE_CRASH,
            severity = "ERROR",
            payload = mapOf(
                "message" to "boom",
                "stackTrace" to "x".repeat(200000),
                "recentLogs" to listOf("a".repeat(5000))
            )
        )
        val stored = store.write(big)
        val json = stored.toJson()
        assertTrue(json.toByteArray(Charsets.UTF_8).size <= 64 * 1024)
        assertTrue(json.contains("truncated by DroidBridge"))
        assertEquals(1, store.list().size)
    }

    @Test
    fun recoveredMarkingOnlyForEarlierSessions() {
        val dir = File(temp.root, "recovered")
        val store = EventStore(dir)
        store.write(event(DebugEvent.TYPE_CRASH, "old crash", session = "old"))
        store.write(event(DebugEvent.TYPE_CRASH, "new crash", session = "new"))
        val changed = store.markRecovered("new")
        assertEquals(1, changed)
        val events = store.list()
        assertTrue(events.first { it.message() == "old crash" }.recovered)
        assertTrue(!events.first { it.message() == "new crash" }.recovered)
    }

    @Test
    fun crashHandlerChainsPreviousAndSurvivesRecordFailure() {
        val calls = mutableListOf<String>()
        val previous = Thread.UncaughtExceptionHandler { _, _ -> calls.add("previous") }
        val handler = CrashHandler(
            previous = previous,
            record = { _, _ ->
                calls.add("record")
                throw RuntimeException("record failed")
            },
            fallback = { _, _ -> calls.add("fallback") }
        )
        handler.uncaughtException(Thread.currentThread(), RuntimeException("boom"))
        assertEquals(listOf("record", "previous"), calls)
    }

    @Test
    fun crashHandlerUsesFallbackWithoutPrevious() {
        val calls = mutableListOf<String>()
        val handler = CrashHandler(
            previous = null,
            record = { _, _ -> calls.add("record") },
            fallback = { _, _ -> calls.add("fallback") }
        )
        handler.uncaughtException(Thread.currentThread(), RuntimeException("boom"))
        assertEquals(listOf("record", "fallback"), calls)
    }

    @Test
    fun capturedMessagePayloadCapsAdapterError() {
        val payload = DroidBridge.capturedMessagePayload(
            message = "x".repeat(2000),
            stackTrace = "frame\n".repeat(10000),
            source = "godot",
            recentLogs = listOf("INFO sample")
        )
        assertEquals(1000, (payload["message"] as String).length)
        assertEquals("CapturedError", payload["exceptionType"])
        assertEquals(24000, (payload["stackTrace"] as String).length)
        assertEquals("godot", payload["source"])
    }
}
