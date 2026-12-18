package com.droidbridge.testlab

/**
 * Release build facade. No debug SDK code is included in release builds.
 * The memory and CPU buttons still work so the release screen has the
 * same shape, they just record nothing.
 */
object TestLabDebug {
    val available: Boolean = false

    private val heldMemory = mutableListOf<ByteArray>()

    fun log(counter: Int) {
        // Release builds record nothing.
    }

    fun capture(error: Throwable) {
        // Release builds record nothing.
    }

    fun allocateMemory(): String {
        val heldMb = heldMemory.size * MEMORY_CHUNK_MB
        if (heldMb >= MEMORY_CAP_MB) {
            return "Held memory: $heldMb MB. Cap reached, release memory first."
        }
        val chunk = ByteArray(MEMORY_CHUNK_MB * 1024 * 1024)
        var index = 0
        while (index < chunk.size) {
            chunk[index] = 1
            index += 4096
        }
        heldMemory.add(chunk)
        return "Held memory: ${heldMemory.size * MEMORY_CHUNK_MB} MB. " +
            "Release builds record no perf samples."
    }

    fun releaseMemory(): String {
        val heldMb = heldMemory.size * MEMORY_CHUNK_MB
        heldMemory.clear()
        System.gc()
        return "Released $heldMb MB."
    }

    fun burnCpu(): String {
        val thread = Thread {
            val endAt = System.nanoTime() + 4_000_000_000L
            var value = 0.0
            while (System.nanoTime() < endAt) {
                value += Math.sqrt(value + 1.0)
            }
        }
        thread.name = "testlab-burn-cpu"
        thread.isDaemon = true
        thread.start()
        return "Burning CPU on a background thread for about 4 seconds. " +
            "Release builds record no perf samples."
    }

    fun networkSuccess(callback: (String) -> Unit) {
        callback("Network test is not included in release builds.")
    }

    fun networkFailure(callback: (String) -> Unit) {
        callback("Network test is not included in release builds.")
    }

    fun eventRows(): List<String> =
        listOf("Debug SDK is not included in release builds.")

    fun eventDetail(index: Int): String =
        "Debug SDK is not included in release builds. Build the debug variant to test crash capture."

    fun droppedCount(): Long = 0L

    fun relayLine(): String = "Relay is not included in release builds."

    fun sendNow() {
        // Release builds send nothing.
    }

    private const val MEMORY_CHUNK_MB = 8
    private const val MEMORY_CAP_MB = 256
}
