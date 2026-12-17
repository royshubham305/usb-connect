package com.droidbridge.companion.server

import java.io.OutputStream

internal class TransferProgress(
    val name: String, val size: Long?, val sending: Boolean,
    val token: String, val id: String
) {
    @Volatile var bytes = 0L
        private set
    @Volatile private var phase = "active"
    @Volatile private var waitingAt = 0L
    val state: String
        get() = if (phase == "waiting" && System.nanoTime() - waitingAt > 60_000_000_000L) "unconfirmed" else phase
    val percent: Int?
        get() = when {
            state == "done" -> 100
            size == null -> null
            size == 0L -> 0
            else -> (bytes * 100.0 / size).toInt().coerceIn(0, 99)
        }

    fun count(out: OutputStream) = object : OutputStream() {
        override fun write(data: ByteArray, offset: Int, length: Int) {
            out.write(data, offset, length)
            bytes += length
        }
        override fun write(value: Int) {
            out.write(value)
            bytes++
        }
        override fun flush() = out.flush()
    }

    @Synchronized fun finish(success: Boolean) { phase = if (success) "done" else "failed" }
    @Synchronized fun waiting() { if (phase == "active") { waitingAt = System.nanoTime(); phase = "waiting" } }
}
