package com.droidbridge.companion.debug

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.File
import java.nio.file.Files
import java.security.KeyPair
import javax.crypto.spec.SecretKeySpec

class DebugChannelTest {

    private val secret = ByteArray(20) { (it + 1).toByte() }
    private val clock = 1_800_000_000_000L

    private fun testCore(): RelayCore {
        val base = Files.createTempDirectory("relay-channel-test").toFile()
        val registry = RelayRegistry(File(base, "registry"))
        val store = RelayEventStore(
            File(base, "events"),
            { SecretKeySpec(ByteArray(32) { 5 }, "AES") },
            now = { clock }
        )
        return RelayCore(registry, store, RelayService(registry, store, now = { clock }))
    }

    private fun eventJson(
        id: String,
        type: String = "LOG",
        pkg: String = "com.example.app",
        message: String = "hi",
        payloadJson: String? = null
    ): String =
        """{"protocol":"DBDP","version":"1.0","event_id":"$id","session_id":"s1",""" +
            """"build_id":"1.0+1","package":"$pkg","timestamp":$clock,"sequence":1,""" +
            """"type":"$type","severity":"INFO","recovered":false,""" +
            """"payload":${payloadJson ?: """{"message":"$message"}"""}}"""

    private fun seedApproved(core: RelayCore, events: List<String>) {
        val caller = RelayCaller(
            "com.example.app", setOf("com.example.app"), "aa".repeat(32), "Example"
        )
        core.service.hello(caller, "1.0")
        core.registry.approve("com.example.app", "aa".repeat(32))
        events.forEach { core.service.submit(caller, "1.0", listOf(it)) }
    }

    private fun hex(bytes: ByteArray): String =
        bytes.joinToString("") { "%02x".format(it) }

    private class Client(
        val keyPair: KeyPair = DebugCrypto.generateKeyPair(),
        val nonce: ByteArray = DebugCrypto.randomBytes(32)
    ) {
        var sessionId: String = ""
        var keys: DebugCrypto.SessionKeys? = null
        var sequence: Long = 0
    }

    private fun openSession(
        manager: DebugChannelManager,
        clientName: String = "opencode-mcp",
        secretBytes: ByteArray = secret
    ): Client {
        val client = Client()
        val clientPublic = DebugCrypto.publicKeyBase64(client.keyPair)
        val clientNonce = DebugCrypto.base64(client.nonce)
        val started = manager.start(clientName, "1", clientPublic, clientNonce)
        client.sessionId = started.sessionId
        val transcript = DebugCrypto.transcript(
            clientName = clientName,
            clientPublicKey = clientPublic,
            clientNonce = clientNonce,
            phonePublicKey = started.publicKey,
            phoneNonce = started.nonce,
            sessionId = started.sessionId
        )
        assertTrue(
            DebugCrypto.proofMatches(secretBytes, "phone", transcript, started.proof)
        )
        manager.finish(
            sessionId = started.sessionId,
            clientName = clientName,
            proof = DebugCrypto.proof(secretBytes, "client", transcript)
        )
        val shared = DebugCrypto.sharedSecret(client.keyPair, started.publicKey)
        client.keys = DebugCrypto.deriveSessionKeys(
            sharedSecret = shared,
            clientNonce = client.nonce,
            phoneNonce = DebugCrypto.decodeBase64(started.nonce, 32),
            sessionId = started.sessionId
        )
        shared.fill(0)
        return client
    }

    private fun send(
        manager: DebugChannelManager,
        client: Client,
        plaintext: String,
        clientName: String = "opencode-mcp"
    ): String {
        val keys = client.keys ?: error("session not open")
        client.sequence++
        val ciphertext = DebugCrypto.encryptFrame(
            key = keys.clientToPhone,
            sessionId = client.sessionId,
            direction = "client",
            sequence = client.sequence,
            plaintext = plaintext.toByteArray(Charsets.UTF_8)
        )
        val frame = manager.request(
            sessionId = client.sessionId,
            clientName = clientName,
            sequence = client.sequence,
            ciphertextBase64 = DebugCrypto.base64(ciphertext)
        )
        val response = DebugCrypto.decryptFrame(
            key = keys.phoneToClient,
            sessionId = client.sessionId,
            direction = "phone",
            sequence = frame.sequence,
            ciphertextAndTag = DebugCrypto.decodeBase64(frame.ciphertext)
        )
        return response.toString(Charsets.UTF_8)
    }

    @Test
    fun aesGcmFixedVector() {
        val combined = DebugCrypto.aesGcmEncrypt(
            key = ByteArray(32) { 7 },
            nonce = ByteArray(12) { 3 },
            aad = "session1|phone|1".toByteArray(Charsets.UTF_8),
            plaintext = "hello crash".toByteArray(Charsets.UTF_8)
        )
        assertEquals(
            "4d9bcf6f35083d301b332b674a5323808ddd349c487e97126737a1",
            hex(combined)
        )
    }

    @Test
    fun hkdfSharedVector() {
        val keys = DebugCrypto.deriveSessionKeys(
            sharedSecret = ByteArray(32) { it.toByte() },
            clientNonce = ByteArray(32) { 1 },
            phoneNonce = ByteArray(32) { 2 },
            sessionId = "session1"
        )
        assertEquals(
            "3ad57dd27098543bbd0c606cb88f047e2680a339f980644ac504352511650138c" +
                "69b5a6a9117cd9ad1618d81d4d17d0b0dd2c640f3b79cde638cd29485bd5603",
            hex(keys.clientToPhone + keys.phoneToClient)
        )
        assertEquals("434c4e540000000000000001", hex(DebugCrypto.frameNonce("client", 1)))
        assertEquals("50484f4e0000000000000002", hex(DebugCrypto.frameNonce("phone", 2)))
    }

    @Test
    fun proofWrongSecretRejected() {
        val transcript = DebugCrypto.transcript(
            "opencode-mcp", "CLIENTKEY", "CLIENTNONCE", "PHONEKEY", "PHONENONCE", "session1"
        )
        val proof = DebugCrypto.proof(secret, "phone", transcript)
        assertTrue(DebugCrypto.proofMatches(secret, "phone", transcript, proof))
        assertTrue(!DebugCrypto.proofMatches(ByteArray(20) { 9 }, "phone", transcript, proof))
        assertTrue(!DebugCrypto.proofMatches(secret, "client", transcript, proof))
    }

    @Test
    fun handshakeAndGetStatus() {
        val manager = DebugChannelManager({ secret }, { "0.3.0-alpha.1" }, { testCore() })
        val client = openSession(manager)
        val response = send(manager, client, """{"requestId":"r1","operation":"get_status"}""")
        assertTrue(response.contains("\"ok\":true"))
        assertTrue(response.contains("\"companionVersion\":\"0.3.0-alpha.1\""))
        assertTrue(response.contains("\"storedEventCount\":0"))
        assertTrue(response.contains("\"droppedEventCount\":0"))
        assertTrue(response.contains("\"crashCount\":0"))
        assertTrue(response.contains("\"freezeCount\":0"))
        assertTrue(response.contains("\"networkFailureCount\":0"))
        assertTrue(response.contains("\"approvedAppCount\":0"))
        assertTrue(response.contains("\"pendingAppCount\":0"))
        assertTrue(response.contains("\"newestReceiveSequence\":0"))
        assertEquals(1, manager.activeSessionCount())
    }

    @Test
    fun unknownOperationGetsEncryptedErrorAndSessionStays() {
        val manager = DebugChannelManager({ secret }, { "0.3.0-alpha.1" }, { testCore() })
        val client = openSession(manager)
        val response = send(manager, client, """{"requestId":"r2","operation":"get_crashes"}""")
        assertTrue(response.contains("\"ok\":false"))
        assertTrue(response.contains("Unknown debug operation."))
        assertEquals(1, manager.activeSessionCount())
    }

    @Test
    fun duplicateRequestIdReturnsCachedResponse() {
        val manager = DebugChannelManager({ secret }, { "0.3.0-alpha.1" }, { testCore() })
        val client = openSession(manager)
        val first = send(manager, client, """{"requestId":"same","operation":"get_status"}""")
        val second = send(manager, client, """{"requestId":"same","operation":"get_status"}""")
        assertEquals(first, second)
    }

    @Test
    fun replaySequenceClosesSession() {
        val manager = DebugChannelManager({ secret }, { "0.3.0-alpha.1" }, { testCore() })
        val client = openSession(manager)
        send(manager, client, """{"requestId":"r1","operation":"get_status"}""")
        val keys = client.keys ?: error("session not open")
        val ciphertext = DebugCrypto.encryptFrame(
            keys.clientToPhone, client.sessionId, "client", 1,
            """{"requestId":"r2","operation":"get_status"}""".toByteArray(Charsets.UTF_8)
        )
        try {
            manager.request(client.sessionId, "opencode-mcp", 1, DebugCrypto.base64(ciphertext))
            fail("replay should be rejected")
        } catch (_: DebugChannelException) {
        }
        assertEquals(0, manager.activeSessionCount())
    }

    @Test
    fun tamperClosesSession() {
        val manager = DebugChannelManager({ secret }, { "0.3.0-alpha.1" }, { testCore() })
        val client = openSession(manager)
        val keys = client.keys ?: error("session not open")
        val ciphertext = DebugCrypto.encryptFrame(
            keys.clientToPhone, client.sessionId, "client", 1,
            """{"requestId":"r1","operation":"get_status"}""".toByteArray(Charsets.UTF_8)
        )
        ciphertext[0] = (ciphertext[0].toInt() xor 1).toByte()
        try {
            manager.request(client.sessionId, "opencode-mcp", 1, DebugCrypto.base64(ciphertext))
            fail("tamper should be rejected")
        } catch (_: DebugChannelException) {
        }
        assertEquals(0, manager.activeSessionCount())
    }

    @Test
    fun wrongFinishProofRemovesSession() {
        val manager = DebugChannelManager({ secret }, { "0.3.0-alpha.1" }, { testCore() })
        val client = Client()
        val started = manager.start(
            "opencode-mcp", "1",
            DebugCrypto.publicKeyBase64(client.keyPair),
            DebugCrypto.base64(client.nonce)
        )
        try {
            manager.finish(started.sessionId, "opencode-mcp", DebugCrypto.base64(ByteArray(32)))
            fail("wrong proof should be rejected")
        } catch (_: DebugChannelException) {
        }
        assertEquals(0, manager.activeSessionCount())
    }

    @Test
    fun expiryAndOneSessionPerClient() {
        var testClock = 1_000_000L
        val manager = DebugChannelManager({ secret }, { "0.3.0-alpha.1" }, { testCore() }, now = { testClock })
        val first = openSession(manager)
        val second = openSession(manager)
        assertEquals(1, manager.activeSessionCount())
        // First session was replaced, so its frames are refused.
        try {
            send(manager, first, """{"requestId":"old","operation":"get_status"}""")
            fail("replaced session should be rejected")
        } catch (_: DebugChannelException) {
        }
        testClock += 12L * 60L * 60L * 1000L + 1L
        try {
            send(manager, second, """{"requestId":"late","operation":"get_status"}""")
            fail("expired session should be rejected")
        } catch (_: DebugChannelException) {
        }
        assertEquals(0, manager.activeSessionCount())
    }

    @Test
    fun statusReportsRealRelayNumbers() {
        val core = testCore()
        seedApproved(
            core,
            listOf(eventJson("e-1"), eventJson("e-2", type = "CRASH"))
        )
        // One more app waiting for approval.
        core.service.hello(
            RelayCaller("com.example.other", setOf("com.example.other"), "bb".repeat(32), "Other"),
            "1.0"
        )
        val manager = DebugChannelManager({ secret }, { "0.3.0-alpha.1" }, { core })
        val client = openSession(manager)
        val response = send(manager, client, """{"requestId":"s1","operation":"get_status"}""")
        assertTrue(response.contains("\"storedEventCount\":2"))
        assertTrue(response.contains("\"crashCount\":1"))
        assertTrue(response.contains("\"approvedAppCount\":1"))
        assertTrue(response.contains("\"pendingAppCount\":1"))
        assertTrue(response.contains("\"newestReceiveSequence\":2"))
    }

    @Test
    fun listEventsPagesWithCursorAndFilters() {
        val core = testCore()
        seedApproved(core, (1..5).map { eventJson("e-$it") })
        val manager = DebugChannelManager({ secret }, { "0.3.0-alpha.1" }, { core })
        val client = openSession(manager)
        val page1 = send(
            manager, client,
            """{"requestId":"p1","operation":"list_events","params":{"afterSequence":0,"limit":2}}"""
        )
        assertTrue(page1.contains("\"event_id\":\"e-1\""))
        assertTrue(page1.contains("\"event_id\":\"e-2\""))
        assertTrue(page1.contains("\"nextCursor\":2"))
        assertTrue(page1.contains("\"hasMore\":true"))
        val page2 = send(
            manager, client,
            """{"requestId":"p2","operation":"list_events","params":{"afterSequence":2,"limit":50}}"""
        )
        assertTrue(page2.contains("\"event_id\":\"e-5\""))
        assertTrue(page2.contains("\"nextCursor\":5"))
        assertTrue(page2.contains("\"hasMore\":false"))
        val filtered = send(
            manager, client,
            """{"requestId":"p3","operation":"list_events","params":{"type":"CRASH"}}"""
        )
        assertTrue(filtered.contains("\"events\":[]"))
        val badType = send(
            manager, client,
            """{"requestId":"p4","operation":"list_events","params":{"type":"METRIC"}}"""
        )
        assertTrue(badType.contains("\"ok\":false"))
    }

    @Test
    fun listEventsReplyStaysUnderByteCap() {
        val core = testCore()
        val big = "x".repeat(60 * 1024)
        seedApproved(core, (1..6).map { eventJson("big-$it", message = big) })
        val manager = DebugChannelManager({ secret }, { "0.3.0-alpha.1" }, { core })
        val client = openSession(manager)
        val response = send(
            manager, client,
            """{"requestId":"b1","operation":"list_events","params":{"limit":50}}"""
        )
        assertTrue(
            response.toByteArray(Charsets.UTF_8).size <=
                DebugChannelManager.MAX_LIST_RESPONSE_BYTES + 1024
        )
        assertTrue(response.contains("\"hasMore\":true"))
        assertTrue(response.contains("\"event_id\":\"big-1\""))
    }

    @Test
    fun getEventAndLatestCrash() {
        val core = testCore()
        seedApproved(
            core,
            listOf(
                eventJson("log-1"),
                eventJson("crash-1", type = "CRASH", message = "boom")
            )
        )
        val manager = DebugChannelManager({ secret }, { "0.3.0-alpha.1" }, { core })
        val client = openSession(manager)
        val found = send(
            manager, client,
            """{"requestId":"g1","operation":"get_event","params":{"eventId":"crash-1"}}"""
        )
        assertTrue(found.contains("\"ok\":true"))
        assertTrue(found.contains("\"receiveSequence\":2"))
        assertTrue(found.contains("boom"))
        val missing = send(
            manager, client,
            """{"requestId":"g2","operation":"get_event","params":{"eventId":"nope"}}"""
        )
        assertTrue(missing.contains("\"ok\":false"))
        val latest = send(
            manager, client,
            """{"requestId":"g3","operation":"get_latest_crash","params":{}}"""
        )
        assertTrue(latest.contains("\"event_id\":\"crash-1\""))
        val noneForPackage = send(
            manager, client,
            """{"requestId":"g4","operation":"get_latest_crash","params":{"packageName":"com.example.missing"}}"""
        )
        assertTrue(noneForPackage.contains("\"event\":null"))
    }

    @Test
    fun statusReportsFreezeAndNetworkFailureCounts() {
        val core = testCore()
        seedApproved(
            core,
            listOf(
                eventJson("freeze-1", type = "FREEZE"),
                eventJson("freeze-2", type = "FREEZE"),
                eventJson(
                    "net-fail", type = "NETWORK",
                    payloadJson = """{"failureType":"UnknownHostException","statusCode":0}"""
                ),
                eventJson(
                    "net-fail-status", type = "NETWORK",
                    payloadJson = """{"failureType":null,"statusCode":503}"""
                ),
                eventJson(
                    "net-ok", type = "NETWORK",
                    payloadJson = """{"failureType":null,"statusCode":200}"""
                )
            )
        )
        val manager = DebugChannelManager({ secret }, { "0.3.0-alpha.1" }, { core })
        val client = openSession(manager)
        val response = send(manager, client, """{"requestId":"s6","operation":"get_status"}""")
        assertTrue(response.contains("\"storedEventCount\":5"))
        assertTrue(response.contains("\"crashCount\":0"))
        assertTrue(response.contains("\"freezeCount\":2"))
        assertTrue(response.contains("\"networkFailureCount\":2"))
    }

    @Test
    fun getLatestFreezeMirrorsLatestCrash() {
        val core = testCore()
        seedApproved(
            core,
            listOf(
                eventJson("freeze-1", type = "FREEZE", message = "first hang"),
                eventJson("log-1"),
                eventJson("freeze-2", type = "FREEZE", message = "second hang")
            )
        )
        val manager = DebugChannelManager({ secret }, { "0.3.0-alpha.1" }, { core })
        val client = openSession(manager)
        val latest = send(
            manager, client,
            """{"requestId":"f1","operation":"get_latest_freeze","params":{}}"""
        )
        assertTrue(latest.contains("\"ok\":true"))
        assertTrue(latest.contains("\"operation\":\"get_latest_freeze\""))
        assertTrue(latest.contains("\"event_id\":\"freeze-2\""))
        assertTrue(latest.contains("second hang"))
        val forPackage = send(
            manager, client,
            """{"requestId":"f2","operation":"get_latest_freeze",""" +
                """"params":{"packageName":"com.example.app"}}"""
        )
        assertTrue(forPackage.contains("\"event_id\":\"freeze-2\""))
        val noneForPackage = send(
            manager, client,
            """{"requestId":"f3","operation":"get_latest_freeze",""" +
                """"params":{"packageName":"com.example.missing"}}"""
        )
        assertTrue(noneForPackage.contains("\"event\":null"))
    }

    @Test
    fun getPerfSummaryAggregatesNewestWindowForPackage() {
        val core = testCore()
        seedApproved(
            core,
            listOf(
                eventJson(
                    "perf-1", type = "PERF_SAMPLE",
                    payloadJson = """{"heapUsedBytes":100,"cpuPercent":10.0}"""
                ),
                eventJson(
                    "perf-2", type = "PERF_SAMPLE",
                    payloadJson = """{"heapUsedBytes":200,"cpuPercent":20.0}"""
                ),
                eventJson("log-1"),
                eventJson(
                    "perf-3", type = "PERF_SAMPLE",
                    payloadJson = """{"heapUsedBytes":300,"cpuPercent":30.0}"""
                )
            )
        )
        // A newer sample from another package must not leak into the window.
        core.store.submit(
            "com.example.other",
            listOf(
                eventJson(
                    "perf-other", type = "PERF_SAMPLE", pkg = "com.example.other",
                    payloadJson = """{"heapUsedBytes":9999,"cpuPercent":99.0}"""
                )
            )
        )
        val manager = DebugChannelManager({ secret }, { "0.3.0-alpha.1" }, { core })
        val client = openSession(manager)
        val summary = send(
            manager, client,
            """{"requestId":"p6","operation":"get_perf_summary",""" +
                """"params":{"packageName":"com.example.app","count":2}}"""
        )
        assertTrue(summary.contains("\"ok\":true"))
        assertTrue(summary.contains("\"operation\":\"get_perf_summary\""))
        assertTrue(summary.contains("\"packageName\":\"com.example.app\""))
        assertTrue(summary.contains("\"requestedCount\":2"))
        assertTrue(summary.contains("\"sampleCount\":2"))
        assertTrue(summary.contains("\"event_id\":\"perf-3\""))
        assertTrue(summary.contains("\"heapUsedBytes\":{\"min\":200,\"max\":300,\"average\":250.0}"))
        assertTrue(summary.contains("\"cpuPercent\":{\"min\":20.0,\"max\":30.0,\"average\":25.0}"))

        // No count means the default window, a huge count is capped.
        val defaulted = send(
            manager, client,
            """{"requestId":"p7","operation":"get_perf_summary",""" +
                """"params":{"packageName":"com.example.app"}}"""
        )
        assertTrue(defaulted.contains("\"requestedCount\":60"))
        assertTrue(defaulted.contains("\"sampleCount\":3"))
        val capped = send(
            manager, client,
            """{"requestId":"p8","operation":"get_perf_summary",""" +
                """"params":{"packageName":"com.example.app","count":9999}}"""
        )
        assertTrue(capped.contains("\"requestedCount\":240"))
        assertTrue(capped.contains("\"sampleCount\":3"))
    }

    @Test
    fun getPerfSummaryEmptyWindowIsPlainNulls() {
        val core = testCore()
        seedApproved(core, listOf(eventJson("log-1")))
        val manager = DebugChannelManager({ secret }, { "0.3.0-alpha.1" }, { core })
        val client = openSession(manager)
        val summary = send(
            manager, client,
            """{"requestId":"p9","operation":"get_perf_summary",""" +
                """"params":{"packageName":"com.example.missing"}}"""
        )
        assertTrue(summary.contains("\"ok\":true"))
        assertTrue(summary.contains("\"packageName\":\"com.example.missing\""))
        assertTrue(summary.contains("\"sampleCount\":0"))
        assertTrue(summary.contains("\"latest\":null"))
        assertTrue(summary.contains("\"heapUsedBytes\":null"))
        assertTrue(summary.contains("\"cpuPercent\":null"))
    }

    @Test
    fun listEventsFiltersStage6Types() {
        val core = testCore()
        val types = listOf(
            "PERF_SAMPLE", "FREEZE", "FRAME", "LIFECYCLE", "NETWORK"
        )
        seedApproved(
            core,
            types.mapIndexed { index, type -> eventJson("stage6-$index", type = type) }
        )
        val manager = DebugChannelManager({ secret }, { "0.3.0-alpha.1" }, { core })
        val client = openSession(manager)
        types.forEachIndexed { index, type ->
            val response = send(
                manager, client,
                """{"requestId":"t$index","operation":"list_events",""" +
                    """"params":{"type":"$type"}}"""
            )
            assertTrue(response.contains("\"ok\":true"))
            assertTrue(response.contains("\"event_id\":\"stage6-$index\""))
            assertTrue(response.contains("\"type\":\"$type\""))
        }
    }
}
