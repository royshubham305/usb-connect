package com.droidbridge.debug

/** Frame counts for one summary window. */
internal data class FrameSummary(
    val smoothFrames: Int,
    val slowFrames: Int,
    val frozenFrames: Int,
    val worstFrameMs: Long,
    val totalFrames: Int
)

/**
 * Pure frame bucket counting.
 * Smooth is inside a 60 fps frame budget, slow is past it, frozen matches
 * the Android vitals frozen frame line at 700 ms.
 * A gap past the idle limit is treated as the app sitting idle between
 * frames, not as one giant frozen frame, and is not counted.
 */
internal class FrameBuckets {

    private var smooth = 0
    private var slow = 0
    private var frozen = 0
    private var worstMs = 0L

    /** Records one frame gap. Returns false when the gap was not counted. */
    @Synchronized
    fun record(frameMs: Long): Boolean {
        if (frameMs < 0 || frameMs > IDLE_GAP_MS) return false
        when {
            frameMs <= SMOOTH_MAX_MS -> smooth++
            frameMs <= FROZEN_MIN_MS -> slow++
            else -> frozen++
        }
        if (frameMs > worstMs) worstMs = frameMs
        return true
    }

    @Synchronized
    fun hasSlowFrames(): Boolean = slow > 0 || frozen > 0

    @Synchronized
    fun summary(): FrameSummary = FrameSummary(
        smoothFrames = smooth,
        slowFrames = slow,
        frozenFrames = frozen,
        worstFrameMs = worstMs,
        totalFrames = smooth + slow + frozen
    )

    @Synchronized
    fun reset() {
        smooth = 0
        slow = 0
        frozen = 0
        worstMs = 0L
    }

    companion object {
        const val SMOOTH_MAX_MS: Long = 16L
        const val FROZEN_MIN_MS: Long = 700L
        const val IDLE_GAP_MS: Long = 5_000L
    }
}
