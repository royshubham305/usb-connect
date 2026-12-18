package com.droidbridge.companion.debug

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class RelayRegistryTest {

    @get:Rule
    val temp = TemporaryFolder()

    private fun registry(
        dir: File = temp.newFolder(),
        maxPending: Int = 20,
        maxApproved: Int = 50
    ) = RelayRegistry(dir, maxPending, maxApproved)

    @Test
    fun contactCreatesPendingThenApproveRevokeApproveAgain() {
        val registry = registry()
        val contact = registry.contact("com.example.app", "Example", "aa".repeat(32), 1000)
        assertTrue(contact.createdPending)
        assertEquals(RelayAppState.PENDING, contact.entry.state)
        assertEquals(1, registry.pendingCount())

        val again = registry.contact("com.example.app", "Example", "aa".repeat(32), 2000)
        assertFalse(again.createdPending)
        assertEquals(1, registry.pendingCount())

        assertEquals(
            ApproveOutcome.APPROVED,
            registry.approve("com.example.app", "aa".repeat(32))
        )
        assertEquals(1, registry.approvedCount())
        assertEquals(0, registry.pendingCount())
        assertEquals(
            ApproveOutcome.ALREADY_APPROVED,
            registry.approve("com.example.app", "aa".repeat(32))
        )

        assertTrue(registry.revoke("com.example.app", "aa".repeat(32)))
        assertEquals(
            RelayAppState.REVOKED,
            registry.find("com.example.app", "aa".repeat(32))?.state
        )
        assertEquals(
            ApproveOutcome.APPROVED,
            registry.approve("com.example.app", "aa".repeat(32))
        )
    }

    @Test
    fun rejectPendingLandsInRevoked() {
        val registry = registry()
        registry.contact("com.example.app", "Example", "bb".repeat(32), 1000)
        assertTrue(registry.revoke("com.example.app", "bb".repeat(32)))
        assertEquals(0, registry.pendingCount())
        assertEquals(
            RelayAppState.REVOKED,
            registry.find("com.example.app", "bb".repeat(32))?.state
        )
    }

    @Test
    fun differentCertificateIsNewPendingEntry() {
        val registry = registry()
        registry.contact("com.example.app", "Example", "aa".repeat(32), 1000)
        registry.approve("com.example.app", "aa".repeat(32))
        val resigned = registry.contact("com.example.app", "Example", "cc".repeat(32), 2000)
        assertTrue(resigned.createdPending)
        assertEquals(RelayAppState.PENDING, resigned.entry.state)
        assertEquals(1, registry.approvedCount())
        assertEquals(1, registry.pendingCount())
        assertEquals(2, registry.entries().size)
    }

    @Test
    fun pendingCapEvictsOldest() {
        val registry = registry(maxPending = 3)
        for (i in 1..4) {
            registry.contact("com.example.app$i", "App $i", "%02x".format(i).repeat(32), i * 1000L)
        }
        assertEquals(3, registry.pendingCount())
        assertEquals(null, registry.find("com.example.app1", "01".repeat(32)))
        assertTrue(registry.find("com.example.app4", "04".repeat(32)) != null)
    }

    @Test
    fun approvedCapRefusesNewApproval() {
        val registry = registry(maxApproved = 1)
        registry.contact("com.example.one", "One", "aa".repeat(32), 1000)
        registry.contact("com.example.two", "Two", "bb".repeat(32), 2000)
        assertEquals(ApproveOutcome.APPROVED, registry.approve("com.example.one", "aa".repeat(32)))
        assertEquals(
            ApproveOutcome.APPROVED_FULL,
            registry.approve("com.example.two", "bb".repeat(32))
        )
        assertEquals(
            RelayAppState.PENDING,
            registry.find("com.example.two", "bb".repeat(32))?.state
        )
        assertEquals(
            ApproveOutcome.NOT_FOUND,
            registry.approve("com.example.missing", "dd".repeat(32))
        )
    }

    @Test
    fun registrySurvivesReload() {
        val dir = temp.newFolder()
        val first = registry(dir)
        first.contact("com.example.app", "Example", "aa".repeat(32), 1000)
        first.approve("com.example.app", "aa".repeat(32))
        first.contact("com.example.other", "Other", "bb".repeat(32), 2000)

        val reloaded = registry(dir)
        assertEquals(1, reloaded.approvedCount())
        assertEquals(1, reloaded.pendingCount())
        assertEquals("Example", reloaded.find("com.example.app", "aa".repeat(32))?.appLabel)
    }
}
