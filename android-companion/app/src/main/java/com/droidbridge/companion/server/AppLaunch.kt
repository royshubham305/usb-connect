package com.droidbridge.companion.server

import kotlinx.serialization.Serializable

@Serializable
data class AppLaunchRequest(val packageName: String? = null)

@Serializable
data class AppLaunchResponse(
    val ok: Boolean,
    val launched: Boolean,
    val packageName: String,
    val launchedAt: Long,
    val newestReceiveSequence: Long,
    /** Android may ignore a launch while DroidBridge is not on screen. */
    val mayBeBlocked: Boolean = false,
    val note: String? = null
)

internal const val LAUNCH_BLOCKED_NOTE =
    "DroidBridge is not on screen, so Android may have ignored this launch. " +
        "If the app did not open, tap the DroidBridge notification on the phone."

/**
 * Strict package name check for the launch route. A valid name has at
 * least two dot separated segments, each segment starts with a letter
 * and then holds only letters, digits and underscores. Anything else,
 * including slashes, colons, spaces or a component name, is rejected,
 * so the route can only ever name a package and nothing more.
 */
internal fun isValidLaunchPackageName(packageName: String?): Boolean {
    if (packageName.isNullOrEmpty() || packageName.length > MAX_PACKAGE_NAME_LENGTH) return false
    return PACKAGE_NAME_PATTERN.matches(packageName)
}

private const val MAX_PACKAGE_NAME_LENGTH = 255

private val PACKAGE_NAME_PATTERN =
    Regex("[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z][A-Za-z0-9_]*)+")

/**
 * Sliding window rate limiter, one bucket per client key. Pure and
 * clock injected so unit tests can drive time by hand. A rejected
 * attempt is not recorded, so it never extends the wait.
 */
internal class LaunchRateLimiter(
    private val maxPerWindow: Int = DEFAULT_MAX_LAUNCHES_PER_MINUTE,
    private val windowMs: Long = DEFAULT_WINDOW_MS
) {
    init {
        require(maxPerWindow > 0) { "maxPerWindow must be positive" }
        require(windowMs > 0) { "windowMs must be positive" }
    }

    private val hitsByClient = HashMap<String, ArrayDeque<Long>>()

    @Synchronized
    fun tryAcquire(clientKey: String, nowMs: Long): Boolean {
        val cutoff = nowMs - windowMs
        pruneStaleClients(cutoff)
        val hits = hitsByClient.getOrPut(clientKey) { ArrayDeque() }
        while (hits.isNotEmpty() && hits.first() <= cutoff) hits.removeFirst()
        if (hits.size >= maxPerWindow) return false
        hits.addLast(nowMs)
        return true
    }

    /** Keeps the map bounded when many client keys come and go. */
    private fun pruneStaleClients(cutoff: Long) {
        if (hitsByClient.size <= MAX_TRACKED_CLIENTS) return
        val iterator = hitsByClient.entries.iterator()
        while (iterator.hasNext()) {
            val hits = iterator.next().value
            while (hits.isNotEmpty() && hits.first() <= cutoff) hits.removeFirst()
            if (hits.isEmpty()) iterator.remove()
        }
    }

    companion object {
        const val DEFAULT_MAX_LAUNCHES_PER_MINUTE = 30
        const val DEFAULT_WINDOW_MS = 60_000L
        private const val MAX_TRACKED_CLIENTS = 512
    }
}
