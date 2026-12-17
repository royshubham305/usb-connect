package com.droidbridge.companion.server

import java.io.ByteArrayOutputStream
import org.junit.Assert.*
import org.junit.Test

class ProgressTest {
    @Test fun counters() {
        val p = TransferProgress("file", 100, false, "session", "id")
        val out = p.count(ByteArrayOutputStream())
        out.write(ByteArray(57))
        assertEquals(57, p.percent)
        out.write(ByteArray(43))
        assertEquals(99, p.percent)
        p.waiting()
        assertEquals(99, p.percent)
        p.finish(true)
        assertEquals(100, p.percent)
        val unknown = TransferProgress("file", null, true, "session", "id")
        unknown.count(ByteArrayOutputStream()).write(1)
        assertNull(unknown.percent)
        assertEquals(1L, unknown.bytes)
        unknown.finish(false)
        assertEquals("failed", unknown.state)
    }
}
