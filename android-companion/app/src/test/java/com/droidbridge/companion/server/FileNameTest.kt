package com.droidbridge.companion.server

import org.junit.Assert.*
import org.junit.Test

class FileNameTest {
    @Test fun localNamesOnly() {
        assertEquals("hello.txt", safeFileName("../../hello.txt"))
        assertEquals("résumé.pdf", safeFileName("C:\\folder\\résumé.pdf"))
        assertEquals("a_b", safeFileName("a:b"))
        assertThrows(IllegalArgumentException::class.java) { safeFileName("..") }
        assertThrows(IllegalArgumentException::class.java) { safeFileName("a".repeat(240)) }
    }
}
