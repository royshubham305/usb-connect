package com.droidbridge.companion.debug

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import javax.crypto.spec.SecretKeySpec

class RelayServiceTest {

    @get:Rule
    val temp = TemporaryFolder()

    private val key = SecretKeySpec(ByteArray(32) { 9 }, "AES")
    private var clock = 1_800_000_000_000L
    private val pendingNotices = mutableListOf<RelayAppEntry>()

    private fun core(maxCallsPerMinute: Int = 60): RelayCore {
        val registry = RelayRegistry(temp.newFolder())
        val store = RelayEventStore(temp.newFolder(), { key }, now = { clock })
        val service = RelayService(
            registry = registry,
            store = store,
            onNewPending = { pendingNotices.add(it) },
            now = { clock },
            maxCallsPerMinute = maxCallsPerMinute
        )
        return RelayCore(registry, store, service)
    }

    private fun caller(
        pkg: String = "com.example.app",
        uidPackages: Set<String> = setOf(pkg),
        digest: String = "aa".repeat(32)
    ) = RelayCaller(pkg, uidPackages, digest, "Example")

    private fun eventJson(id: String, pkg: String = "com.example.app"): String =
        """{"protocol":"DBDP","version":"1.0","event_id":"$id","session_id":"s1",""" +
            """"build_id":"1.0+1","package":"$pkg","timestamp":$clock,"sequence":1,""" +
            """"type":"LOG","severity":"INFO","recovered":false,"payload":{"message":"hi"}}"""

    @Test
    fun callerPackageMismatchIsRejected() {
        val core = core()
        val impostor = caller(uidPackages = setOf("com.example.other"))
        val reply = core.service.hello(impostor, "1.0")
        assertEquals(RelayService.STATE_REJECTED, reply.state)
        assertEquals(0, core.registry.entries().size)
        assertTrue(pendingNotices.isEmpty())
        // A missing digest is also refused.
        val noDigest = caller(digest = "")
        assertEquals(
            RelayService.STATE_REJECTED,
            core.service.hello(noDigest, "1.0").state
        )
    }

    @Test
    fun pendingStoresNothingAndNotifiesOnce() {
        val core = core()
        val hello = core.service.hello(caller(), "1.0")
        assertEquals(RelayService.STATE_PENDING, hello.state)
        assertEquals(1, pendingNotices.size)

        val submit = core.service.submit(caller(), "1.0", listOf(eventJson("e-1")))
        assertEquals(RelayService.STATE_PENDING, submit.state)
        assertEquals(0, core.store.stats().storedCount)
        assertEquals(1, pendingNotices.size)
    }

    @Test
    fun approvedStoresAndRevokedRefuses() {
        val core = core()
        core.service.hello(caller(), "1.0")
        core.registry.approve("com.example.app", "aa".repeat(32))
        val submit = core.service.submit(caller(), "1.0", listOf(eventJson("e-1")))
        assertEquals(RelayService.STATE_APPROVED, submit.state)
        assertEquals(listOf("e-1"), submit.acceptedIds)
        assertEquals(1, core.store.stats().storedCount)

        core.registry.revoke("com.example.app", "aa".repeat(32))
        val afterRevoke = core.service.submit(caller(), "1.0", listOf(eventJson("e-2")))
        assertEquals(RelayService.STATE_REVOKED, afterRevoke.state)
        assertEquals(1, core.store.stats().storedCount)
    }

    @Test
    fun incompatibleVersionCreatesNoEntry() {
        val core = core()
        val reply = core.service.hello(caller(), "9.9")
        assertEquals(RelayService.STATE_INCOMPATIBLE, reply.state)
        assertEquals(0, core.registry.entries().size)
    }

    @Test
    fun batchCapsRefuseWholeBatchAndCountRejected() {
        val core = core()
        core.service.hello(caller(), "1.0")
        core.registry.approve("com.example.app", "aa".repeat(32))
        val tooMany = (1..21).map { eventJson("e-$it") }
        val reply = core.service.submit(caller(), "1.0", tooMany)
        assertEquals(21, reply.rejectedCount)
        assertEquals(0, core.store.stats().storedCount)
        assertEquals(21L, core.store.stats().rejectedCount)
    }

    @Test
    fun rateLimitRefusesWithRetryLater() {
        val core = core(maxCallsPerMinute = 2)
        core.service.hello(caller(), "1.0")
        core.registry.approve("com.example.app", "aa".repeat(32))
        assertEquals(
            listOf("e-1"),
            core.service.submit(caller(), "1.0", listOf(eventJson("e-1"))).acceptedIds
        )
        assertEquals(
            listOf("e-2"),
            core.service.submit(caller(), "1.0", listOf(eventJson("e-2"))).acceptedIds
        )
        val limited = core.service.submit(caller(), "1.0", listOf(eventJson("e-3")))
        assertTrue(limited.retryLater)
        assertTrue(limited.retryAfterMs > 0)
        assertEquals(2, core.store.stats().storedCount)

        clock += 61_000
        assertEquals(
            listOf("e-3"),
            core.service.submit(caller(), "1.0", listOf(eventJson("e-3"))).acceptedIds
        )
    }
}
