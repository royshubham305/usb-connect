package com.droidbridge.companion.install

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ApkStoreTest {
    private fun apk(id: String, receivedAt: Long) =
        ApkMeta(apkId = id, name = "$id.apk", sha256 = "", size = 1, path = "/tmp/$id", receivedAt = receivedAt)

    @Test
    fun onlyTheNewestUploadsAreKept() {
        val items = listOf(apk("b", 2), apk("d", 4), apk("a", 1), apk("c", 3))
        assertEquals(listOf("b", "a"), ApkStore.staleApks(items, keep = 2).map { it.apkId })
        assertTrue(ApkStore.staleApks(items, keep = 4).isEmpty())
    }
}
