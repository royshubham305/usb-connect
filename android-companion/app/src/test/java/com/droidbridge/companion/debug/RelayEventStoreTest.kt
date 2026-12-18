package com.droidbridge.companion.debug

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import javax.crypto.spec.SecretKeySpec

class RelayEventStoreTest {

    @get:Rule
    val temp = TemporaryFolder()

    private val key = SecretKeySpec(ByteArray(32) { 7 }, "AES")
    private var clock = 1_800_000_000_000L

    private fun store(
        dir: File = temp.newFolder(),
        maxTotalBytes: Long = RelayEventStore.MAX_TOTAL_BYTES,
        maxPerAppBytes: Long = RelayEventStore.MAX_PER_APP_BYTES
    ) = RelayEventStore(dir, { key }, maxTotalBytes, maxPerAppBytes, now = { clock })

    private fun eventJson(
        id: String,
        type: String = "LOG",
        pkg: String = "com.example.app",
        message: String = "hello",
        timestamp: Long = clock,
        session: String = "session1",
        protocol: String = "DBDP",
        version: String = "1.0",
        payloadJson: String? = null
    ): String =
        """{"protocol":"$protocol","version":"$version","event_id":"$id",""" +
            """"session_id":"$session","build_id":"1.0+1","package":"$pkg",""" +
            """"timestamp":$timestamp,"sequence":1,"type":"$type","severity":"INFO",""" +
            """"recovered":false,"payload":${payloadJson ?: """{"message":"$message"}"""}}"""

    @Test
    fun submitStoresAndReadsBackEncrypted() {
        val dir = temp.newFolder()
        val store = store(dir)
        val outcome = store.submit(
            "com.example.app",
            listOf(eventJson("event-1", message = "secret log line"))
        )
        assertEquals(listOf("event-1"), outcome.acceptedIds)
        val stored = store.getById("event-1")
        assertEquals(1L, stored?.receiveSequence)
        assertTrue(stored?.eventJson?.contains("secret log line") == true)

        val files = dir.walkTopDown().filter { it.isFile && it.name.endsWith(".bin") }.toList()
        assertEquals(1, files.size)
        val raw = files[0].readBytes().toString(Charsets.ISO_8859_1)
        assertFalse(raw.contains("secret log line"))
    }

    @Test
    fun duplicateEventIdsAreAcknowledgedNotStoredTwice() {
        val store = store()
        val json = eventJson("event-1")
        store.submit("com.example.app", listOf(json))
        val second = store.submit("com.example.app", listOf(json, json))
        assertEquals(emptyList<String>(), second.acceptedIds)
        assertEquals(listOf("event-1", "event-1"), second.duplicateIds)
        assertEquals(1, store.stats().storedCount)
    }

    @Test
    fun validationRejectsMalformedEvents() {
        val store = store()
        val bad = listOf(
            eventJson("bad-protocol", protocol = "XXXX"),
            eventJson("bad-version", version = "2.0"),
            eventJson("bad-type", type = "METRIC"),
            eventJson("bad-package", pkg = "com.example.other"),
            eventJson("bad-old", timestamp = 1000),
            eventJson("bad-future", timestamp = clock + 30L * 24 * 60 * 60 * 1000),
            eventJson("bad-session", session = ""),
            "not json at all",
            eventJson("bad-size", message = "x".repeat(70 * 1024))
        )
        val outcome = store.submit("com.example.app", bad)
        assertEquals(emptyList<String>(), outcome.acceptedIds)
        assertEquals(bad.size, outcome.rejectedCount)
        assertEquals(bad.size.toLong(), store.stats().rejectedCount)
        assertEquals(0, store.stats().storedCount)
        assertTrue(outcome.rejectedIds.contains("bad-protocol"))
    }

    @Test
    fun receiveSequenceRisesAcrossAppsAndSurvivesReload() {
        val dir = temp.newFolder()
        val store = store(dir)
        store.submit("com.example.app", listOf(eventJson("a-1")))
        store.submit(
            "com.example.other",
            listOf(eventJson("b-1", pkg = "com.example.other"))
        )
        store.submit("com.example.app", listOf(eventJson("a-2")))
        assertEquals(1L, store.getById("a-1")?.receiveSequence)
        assertEquals(2L, store.getById("b-1")?.receiveSequence)
        assertEquals(3L, store.getById("a-2")?.receiveSequence)
        assertEquals(3L, store.stats().newestReceiveSequence)

        val reloaded = store(dir)
        assertEquals(3, reloaded.stats().storedCount)
        reloaded.submit("com.example.app", listOf(eventJson("a-3")))
        assertEquals(4L, reloaded.getById("a-3")?.receiveSequence)
        // Duplicate detection also survives the reload.
        val dup = reloaded.submit("com.example.app", listOf(eventJson("a-1")))
        assertEquals(listOf("a-1"), dup.duplicateIds)
    }

    @Test
    fun boundsDropOldestLogsThenHandledThenCrashes() {
        // Measure real file sizes first, then reload with a tight bound.
        val dir = temp.newFolder()
        val roomy = store(dir)
        val crash = eventJson("crash-1", type = "CRASH", message = "x".repeat(400))
        val handled = eventJson("handled-1", type = "HANDLED_ERROR", message = "x".repeat(400))
        val hello = eventJson("hello-1", type = "HELLO", message = "x".repeat(400))
        val log1 = eventJson("log-1", type = "LOG", message = "x".repeat(400))
        val log2 = eventJson("log-2", type = "LOG", message = "x".repeat(400))
        roomy.submit("com.example.app", listOf(crash, handled, hello, log1, log2))
        val totalBytes = dir.walkTopDown()
            .filter { it.isFile && it.name.endsWith(".bin") }
            .sumOf { it.length() }
        val perFile = totalBytes / 5

        // Bound fits about three events. Logs and hello must drop first.
        val bounded = store(dir, maxTotalBytes = perFile * 3 + perFile / 2)
        bounded.submit(
            "com.example.app",
            listOf(eventJson("log-3", type = "LOG", message = "x".repeat(400)))
        )
        val remaining = bounded.list(0, 50).map { it.eventId }
        assertTrue(remaining.contains("crash-1"))
        assertTrue(remaining.contains("handled-1"))
        assertFalse(remaining.contains("hello-1"))
        assertTrue(bounded.stats().droppedCount >= 2)
    }

    @Test
    fun perAppBoundDropsOnlyThatApp() {
        val dir = temp.newFolder()
        val roomy = store(dir)
        roomy.submit(
            "com.example.app",
            listOf(eventJson("a-1", message = "x".repeat(400)))
        )
        val perFile = dir.walkTopDown()
            .filter { it.isFile && it.name.endsWith(".bin") }
            .sumOf { it.length() }

        val bounded = store(
            dir,
            maxTotalBytes = perFile * 100,
            maxPerAppBytes = perFile * 2 + perFile / 2
        )
        bounded.submit(
            "com.example.other",
            listOf(eventJson("b-1", pkg = "com.example.other", message = "x".repeat(400)))
        )
        bounded.submit(
            "com.example.app",
            listOf(
                eventJson("a-2", message = "x".repeat(400)),
                eventJson("a-3", message = "x".repeat(400)),
                eventJson("a-4", message = "x".repeat(400))
            )
        )
        assertEquals(1, bounded.list(0, 50, packageName = "com.example.other").size)
        assertTrue(bounded.list(0, 50, packageName = "com.example.app").size <= 3)
        assertTrue(bounded.stats().droppedCount >= 1)
    }

    @Test
    fun listFiltersAndLatestCrash() {
        val store = store()
        store.submit(
            "com.example.app",
            listOf(
                eventJson("log-1"),
                eventJson("crash-1", type = "CRASH"),
                eventJson("log-2")
            )
        )
        store.submit(
            "com.example.other",
            listOf(eventJson("crash-2", type = "CRASH", pkg = "com.example.other"))
        )
        assertEquals(
            listOf("crash-1", "log-2", "crash-2"),
            store.list(1, 50).map { it.eventId }
        )
        assertEquals(
            listOf("crash-1", "crash-2"),
            store.list(0, 50, type = "CRASH").map { it.eventId }
        )
        assertEquals("crash-2", store.latestCrash()?.eventId)
        assertEquals("crash-1", store.latestCrash("com.example.app")?.eventId)
        assertNull(store.latestCrash("com.example.missing"))
        assertEquals(2, store.stats().crashCount)
        assertEquals(
            3, store.stats().perPackage["com.example.app"]?.eventCount
        )
    }

    @Test
    fun clearRemovesEventsButKeepsSequenceAndCounters() {
        val store = store()
        store.submit("com.example.app", listOf(eventJson("a-1"), eventJson("bad", type = "NOPE")))
        assertEquals(1, store.clear())
        assertEquals(0, store.stats().storedCount)
        assertEquals(1L, store.stats().rejectedCount)
        store.submit("com.example.app", listOf(eventJson("a-2")))
        assertEquals(2L, store.getById("a-2")?.receiveSequence)
    }

    @Test
    fun validationAcceptsStage6TypesAndListFiltersThem() {
        val store = store()
        val types = listOf(
            "PERF_SAMPLE", "FREEZE", "FRAME", "LIFECYCLE", "NETWORK"
        )
        val outcome = store.submit(
            "com.example.app",
            types.mapIndexed { index, type -> eventJson("stage6-$index", type = type) }
        )
        assertEquals(types.size, outcome.acceptedIds.size)
        assertEquals(0, outcome.rejectedCount)
        types.forEachIndexed { index, type ->
            assertEquals(
                listOf("stage6-$index"),
                store.list(0, 50, type = type).map { it.eventId }
            )
        }
        // Unknown types are still refused.
        val bad = store.submit(
            "com.example.app", listOf(eventJson("bad-metric", type = "METRIC"))
        )
        assertEquals(1, bad.rejectedCount)
    }

    @Test
    fun boundsDropPerfAndFrameFirstFreezeAndNetworkLateCrashLast() {
        // Equal length events, so every stored file is the same size.
        fun sized(id: String, type: String): String =
            eventJson(id, type = type, message = "x".repeat(600 - type.length))

        val dir = temp.newFolder()
        val roomy = store(dir)
        roomy.submit(
            "com.example.app",
            listOf(
                sized("ev-01", "CRASH"),
                sized("ev-02", "FREEZE"),
                sized("ev-03", "NETWORK"),
                sized("ev-04", "HANDLED_ERROR"),
                sized("ev-05", "LOG"),
                sized("ev-06", "HELLO"),
                sized("ev-07", "LIFECYCLE"),
                sized("ev-08", "FRAME"),
                sized("ev-09", "PERF_SAMPLE")
            )
        )
        val totalBytes = dir.walkTopDown()
            .filter { it.isFile && it.name.endsWith(".bin") }
            .sumOf { it.length() }
        val perFile = totalBytes / 9

        // Bound fits about four events. One more crash forces six drops:
        // perf and frame, then log, hello, lifecycle, then handled.
        val bounded = store(dir, maxTotalBytes = perFile * 4 + perFile / 2)
        bounded.submit("com.example.app", listOf(sized("ev-10", "CRASH")))
        assertEquals(
            listOf("ev-01", "ev-02", "ev-03", "ev-10"),
            bounded.list(0, 50).map { it.eventId }
        )

        // Tighter still, freeze and network go before any crash.
        val tighter = store(dir, maxTotalBytes = perFile * 2 + perFile / 2)
        tighter.submit("com.example.app", listOf(sized("ev-11", "CRASH")))
        assertEquals(
            listOf("ev-10", "ev-11"),
            tighter.list(0, 50).map { it.eventId }
        )
    }

    @Test
    fun statsCountFreezesAndNetworkFailures() {
        val dir = temp.newFolder()
        val store = store(dir)
        store.submit(
            "com.example.app",
            listOf(
                eventJson("freeze-1", type = "FREEZE"),
                eventJson("freeze-2", type = "FREEZE"),
                eventJson(
                    "net-fail-type", type = "NETWORK",
                    payloadJson = """{"failureType":"UnknownHostException","statusCode":0}"""
                ),
                eventJson(
                    "net-fail-status", type = "NETWORK",
                    payloadJson = """{"failureType":null,"statusCode":500}"""
                ),
                eventJson(
                    "net-ok", type = "NETWORK",
                    payloadJson = """{"failureType":null,"statusCode":200}"""
                ),
                eventJson(
                    "net-redirect", type = "NETWORK",
                    payloadJson = """{"failureType":"","statusCode":302}"""
                ),
                eventJson("crash-1", type = "CRASH")
            )
        )
        val stats = store.stats()
        assertEquals(1, stats.crashCount)
        assertEquals(2, stats.freezeCount)
        assertEquals(2, stats.networkFailureCount)
        assertEquals(2, stats.perPackage["com.example.app"]?.freezeCount)
        assertEquals(2, stats.perPackage["com.example.app"]?.networkFailureCount)

        // Counts survive a reload, network flags are read back from disk.
        val reloaded = store(dir).stats()
        assertEquals(2, reloaded.freezeCount)
        assertEquals(2, reloaded.networkFailureCount)
    }

    @Test
    fun latestFreezeMirrorsLatestCrash() {
        val store = store()
        assertNull(store.latestFreeze())
        store.submit(
            "com.example.app",
            listOf(
                eventJson("freeze-1", type = "FREEZE"),
                eventJson("log-1"),
                eventJson("freeze-2", type = "FREEZE")
            )
        )
        store.submit(
            "com.example.other",
            listOf(eventJson("freeze-3", type = "FREEZE", pkg = "com.example.other"))
        )
        assertEquals("freeze-3", store.latestFreeze()?.eventId)
        assertEquals("freeze-2", store.latestFreeze("com.example.app")?.eventId)
        assertNull(store.latestFreeze("com.example.missing"))
    }

    @Test
    fun perfSamplesReturnsNewestWindowOldestFirst() {
        val store = store()
        store.submit(
            "com.example.app",
            listOf(
                eventJson("perf-1", type = "PERF_SAMPLE"),
                eventJson("log-1"),
                eventJson("perf-2", type = "PERF_SAMPLE"),
                eventJson("perf-3", type = "PERF_SAMPLE"),
                eventJson("perf-4", type = "PERF_SAMPLE")
            )
        )
        store.submit(
            "com.example.other",
            listOf(eventJson("perf-5", type = "PERF_SAMPLE", pkg = "com.example.other"))
        )
        assertEquals(
            listOf("perf-2", "perf-3", "perf-4"),
            store.perfSamples("com.example.app", 3).map { it.eventId }
        )
        assertEquals(
            listOf("perf-1", "perf-2", "perf-3", "perf-4", "perf-5"),
            store.perfSamples(null, 60).map { it.eventId }
        )
        assertEquals(
            emptyList<String>(),
            store.perfSamples("com.example.missing", 60).map { it.eventId }
        )
        assertEquals(
            emptyList<String>(),
            store.perfSamples("com.example.app", 0).map { it.eventId }
        )
    }
}
