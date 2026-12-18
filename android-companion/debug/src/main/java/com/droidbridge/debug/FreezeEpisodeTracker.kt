package com.droidbridge.debug

/**
 * Pure freeze episode and cooldown logic for the main thread watchdog.
 * One report per freeze episode, and a minimum gap between reports, so a
 * long hang or a repeating stall does not flood the store.
 */
internal class FreezeEpisodeTracker(
    private val cooldownMs: Long = DEFAULT_COOLDOWN_MS
) {
    private var episodeReported = false
    private var lastReportAtMs: Long? = null

    /**
     * Called by the watchdog while a heartbeat is still waiting.
     * Returns true exactly once when this episode should be reported.
     */
    @Synchronized
    fun onBlocked(blockedMs: Long, thresholdMs: Long, nowMs: Long): Boolean {
        if (blockedMs < thresholdMs) return false
        if (episodeReported) return false
        // Mark the episode either way. A report suppressed by the cooldown
        // must not fire later in the same episode once the cooldown passes.
        episodeReported = true
        val last = lastReportAtMs
        if (last != null && nowMs - last < cooldownMs) return false
        lastReportAtMs = nowMs
        return true
    }

    /** The main thread answered a heartbeat, so the episode is over. */
    @Synchronized
    fun onHeartbeatOk() {
        episodeReported = false
    }

    companion object {
        const val DEFAULT_COOLDOWN_MS: Long = 10_000L
    }
}
