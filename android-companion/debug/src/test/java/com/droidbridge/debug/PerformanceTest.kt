package com.droidbridge.debug

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class PerformanceTest {

    @get:Rule
    val temp = TemporaryFolder()

    @Test
    fun cpuPercentSinceLastSample() {
        // 250 ms of CPU in 5000 ms of wall time is 5 percent of one core.
        assertEquals(
            5.0,
            PerfMath.cpuPercent(1_000, 10_000, 1_250, 15_000)!!,
            0.001
        )
        // Multi thread work can pass 100 when the cap allows it.
        assertEquals(
            200.0,
            PerfMath.cpuPercent(0, 1_000, 2_000, 2_000, maxPercent = 400.0)!!,
            0.001
        )
        // The cap holds against a bad counter reading.
        assertEquals(
            100.0,
            PerfMath.cpuPercent(0, 1_000, 99_000, 2_000)!!,
            0.001
        )
    }

    @Test
    fun cpuPercentRejectsFirstSampleAndBrokenCounters() {
        assertNull(PerfMath.cpuPercent(-1, -1, 100, 5_000))
        assertNull(PerfMath.cpuPercent(100, 5_000, 200, 5_000))
        assertNull(PerfMath.cpuPercent(200, 5_000, 100, 10_000))
    }

    @Test
    fun heapUsedMath() {
        assertEquals(600L, PerfMath.heapUsedBytes(1_000, 400))
        assertEquals(0L, PerfMath.heapUsedBytes(400, 1_000))
        assertEquals(1.0, PerfMath.mebibytes(1024L * 1024L), 0.001)
    }

    @Test
    fun freezeReportsOncePerEpisode() {
        val tracker = FreezeEpisodeTracker(cooldownMs = 10_000)
        assertFalse(tracker.onBlocked(1_000, 2_000, nowMs = 0))
        assertTrue(tracker.onBlocked(2_000, 2_000, nowMs = 2_000))
        // Still blocked in the same episode, no second report.
        assertFalse(tracker.onBlocked(5_000, 2_000, nowMs = 5_000))
        assertFalse(tracker.onBlocked(30_000, 2_000, nowMs = 30_000))
    }

    @Test
    fun freezeCooldownSuppressesQuickSecondEpisode() {
        val tracker = FreezeEpisodeTracker(cooldownMs = 10_000)
        assertTrue(tracker.onBlocked(3_000, 2_000, nowMs = 3_000))
        tracker.onHeartbeatOk()
        // A new episode inside the cooldown is suppressed, and stays
        // suppressed for the rest of that episode.
        assertFalse(tracker.onBlocked(3_000, 2_000, nowMs = 8_000))
        assertFalse(tracker.onBlocked(9_000, 2_000, nowMs = 14_000))
        tracker.onHeartbeatOk()
        // After the cooldown a fresh episode reports again.
        assertTrue(tracker.onBlocked(3_000, 2_000, nowMs = 20_000))
    }

    @Test
    fun frameBucketsCountSmoothSlowFrozen() {
        val buckets = FrameBuckets()
        buckets.record(8)
        buckets.record(16)
        buckets.record(17)
        buckets.record(120)
        buckets.record(700)
        buckets.record(701)
        val summary = buckets.summary()
        assertEquals(2, summary.smoothFrames)
        assertEquals(3, summary.slowFrames)
        assertEquals(1, summary.frozenFrames)
        assertEquals(701L, summary.worstFrameMs)
        assertEquals(6, summary.totalFrames)
        assertTrue(buckets.hasSlowFrames())
        buckets.reset()
        assertFalse(buckets.hasSlowFrames())
        assertEquals(0, buckets.summary().totalFrames)
    }

    @Test
    fun frameBucketsIgnoreIdleGaps() {
        val buckets = FrameBuckets()
        assertFalse(buckets.record(60_000))
        assertFalse(buckets.record(-1))
        assertEquals(0, buckets.summary().totalFrames)
        assertFalse(buckets.hasSlowFrames())
    }

    @Test
    fun networkRedactionStripsQueryAndFragment() {
        val redacted = NetworkRedaction.redact(
            "https://api.example.com/v1/users?token=secret123&page=2#section"
        )
        assertEquals("api.example.com", redacted.host)
        assertEquals("/v1/users", redacted.path)
    }

    @Test
    fun networkRedactionStripsUserInfoPortAndPathParams() {
        val redacted = NetworkRedaction.redact(
            "https://user:password@example.com:8443/app/home;jsessionid=abc123?x=1"
        )
        assertEquals("example.com", redacted.host)
        assertEquals("/app/home", redacted.path)
    }

    @Test
    fun networkRedactionHandlesRootAndOddUrls() {
        assertEquals(
            RedactedUrl("example.com", "/"),
            NetworkRedaction.redact("https://example.com")
        )
        assertEquals(
            RedactedUrl("example.com", "/"),
            NetworkRedaction.redact("https://example.com/?q=secret")
        )
        assertEquals(
            RedactedUrl("unknown", "/just/path"),
            NetworkRedaction.redact("/just/path?token=secret")
        )
        assertEquals(
            RedactedUrl("nonexistent.droidbridge.invalid", "/"),
            NetworkRedaction.redact("https://nonexistent.droidbridge.invalid/")
        )
    }

    @Test
    fun networkClassification() {
        assertTrue(NetworkRedaction.isSuccess(200, null))
        assertTrue(NetworkRedaction.isSuccess(302, null))
        assertFalse(NetworkRedaction.isSuccess(500, null))
        assertFalse(NetworkRedaction.isSuccess(null, "UnknownHostException"))
        assertTrue(NetworkRedaction.isSlow(3_000))
        assertFalse(NetworkRedaction.isSlow(2_999))
        assertEquals("ERROR", NetworkRedaction.severity(null, 10, "IOException"))
        assertEquals("WARN", NetworkRedaction.severity(404, 10, null))
        assertEquals("WARN", NetworkRedaction.severity(200, 5_000, null))
        assertEquals("INFO", NetworkRedaction.severity(200, 10, null))
    }

    @Test
    fun dropOrderRanksNewTypes() {
        val perf = EventStore.dropRank(DebugEvent.TYPE_PERF_SAMPLE)
        val frame = EventStore.dropRank(DebugEvent.TYPE_FRAME)
        val log = EventStore.dropRank(DebugEvent.TYPE_LOG)
        val hello = EventStore.dropRank(DebugEvent.TYPE_HELLO)
        val lifecycle = EventStore.dropRank(DebugEvent.TYPE_LIFECYCLE)
        val handled = EventStore.dropRank(DebugEvent.TYPE_HANDLED_ERROR)
        val freeze = EventStore.dropRank(DebugEvent.TYPE_FREEZE)
        val network = EventStore.dropRank(DebugEvent.TYPE_NETWORK)
        val crash = EventStore.dropRank(DebugEvent.TYPE_CRASH)
        assertEquals(perf, frame)
        assertTrue(perf < log)
        assertEquals(log, hello)
        assertEquals(log, lifecycle)
        assertTrue(log < handled)
        assertTrue(handled < freeze)
        assertEquals(freeze, network)
        assertTrue(freeze < crash)
    }

    @Test
    fun storeDropsPerfSamplesBeforeFreezeNetworkAndCrash() {
        val dir = File(temp.root, "perfdrop")
        val store = EventStore(dir, maxBytes = 4_000)
        fun event(type: String, message: String) = DebugEvent(
            sessionId = "session1",
            buildId = "1.0+1",
            packageName = "com.example.testlab",
            type = type,
            severity = "INFO",
            payload = mapOf("message" to message)
        )
        store.write(event(DebugEvent.TYPE_CRASH, "crash kept"))
        store.write(event(DebugEvent.TYPE_FREEZE, "freeze kept"))
        store.write(event(DebugEvent.TYPE_NETWORK, "network kept"))
        repeat(40) { index ->
            store.write(
                event(
                    DebugEvent.TYPE_PERF_SAMPLE,
                    "perf sample number $index with some padding text"
                )
            )
        }
        val types = store.list().map { it.type }
        assertTrue("crash should survive", DebugEvent.TYPE_CRASH in types)
        assertTrue("freeze should survive", DebugEvent.TYPE_FREEZE in types)
        assertTrue("network should survive", DebugEvent.TYPE_NETWORK in types)
        assertTrue("dropped counter should rise", store.droppedCount() > 0)
    }
}
