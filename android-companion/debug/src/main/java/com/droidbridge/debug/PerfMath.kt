package com.droidbridge.debug

import kotlin.math.round

/**
 * Pure sample math for performance events.
 * Kept free of Android types so unit tests run on the JVM.
 */
internal object PerfMath {

    /**
     * Process CPU percent since the previous sample.
     * 100 means one full core. A multi thread process can pass 100, so the
     * caller passes the cap, usually core count times 100.
     * Returns null for the first sample or a broken counter reading.
     */
    fun cpuPercent(
        previousCpuMs: Long,
        previousWallMs: Long,
        cpuMs: Long,
        wallMs: Long,
        maxPercent: Double = 100.0
    ): Double? {
        if (previousCpuMs < 0 || previousWallMs < 0) return null
        val wallDelta = wallMs - previousWallMs
        val cpuDelta = cpuMs - previousCpuMs
        if (wallDelta <= 0 || cpuDelta < 0) return null
        val raw = cpuDelta.toDouble() * 100.0 / wallDelta.toDouble()
        val capped = raw.coerceIn(0.0, maxPercent.coerceAtLeast(0.0))
        return round(capped * 10.0) / 10.0
    }

    /** Java heap bytes in use from Runtime total and free readings. */
    fun heapUsedBytes(totalBytes: Long, freeBytes: Long): Long =
        (totalBytes - freeBytes).coerceAtLeast(0L)

    /** Bytes as mebibytes with one decimal, for short human messages. */
    fun mebibytes(bytes: Long): Double =
        round(bytes.toDouble() / 104857.6) / 10.0
}
