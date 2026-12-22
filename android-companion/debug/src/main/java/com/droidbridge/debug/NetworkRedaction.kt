package com.droidbridge.debug

/** The only parts of a URL a network event may keep. */
internal data class RedactedUrl(val host: String, val path: String)

/**
 * Pure network record redaction and classification.
 * A network event keeps method, host and path only. Query values, fragment,
 * user info, port and path parameters are stripped here, and headers,
 * bodies and tokens never reach this code at all.
 */
internal object NetworkRedaction {

    /** Same limit as SLOW_NETWORK_MS in the desktop app and MCP server. */
    const val SLOW_THRESHOLD_MS: Long = 3_000L

    fun redact(url: String): RedactedUrl {
        var rest = url.trim()
        // Fragment and query go first, before any other parsing, so a value
        // inside them can never leak into host or path.
        rest = rest.substringBefore('#').substringBefore('?')
        val schemeEnd = rest.indexOf("://")
        if (schemeEnd >= 0) rest = rest.substring(schemeEnd + 3)
        val slash = rest.indexOf('/')
        val authority = if (slash >= 0) rest.substring(0, slash) else rest
        val rawPath = if (slash >= 0) rest.substring(slash) else "/"
        return RedactedUrl(host = cleanHost(authority), path = cleanPath(rawPath))
    }

    private fun cleanHost(authority: String): String {
        // Drop user info, which can carry a password.
        var host = authority.substringAfterLast('@')
        host = if (host.startsWith("[")) {
            // IPv6 literal, keep the address and drop any port after it.
            host.substringBefore(']') + "]"
        } else {
            host.substringBefore(':')
        }
        host = host.trim().lowercase().take(253)
        return host.ifBlank { "unknown" }
    }

    private fun cleanPath(rawPath: String): String {
        // Drop path parameters such as ;jsessionid=... from every segment.
        val cleaned = rawPath.split('/').joinToString("/") { segment ->
            segment.substringBefore(';')
        }
        val path = cleaned.ifBlank { "/" }.take(512)
        return if (path.startsWith("/")) path else "/$path"
    }

    fun isSlow(durationMs: Long, slowThresholdMs: Long = SLOW_THRESHOLD_MS): Boolean =
        durationMs >= slowThresholdMs

    fun isSuccess(statusCode: Int?, failureType: String?): Boolean =
        failureType.isNullOrBlank() && statusCode != null && statusCode in 200..399

    fun severity(statusCode: Int?, durationMs: Long, failureType: String?): String = when {
        !failureType.isNullOrBlank() -> "ERROR"
        statusCode != null && statusCode >= 400 -> "WARN"
        isSlow(durationMs) -> "WARN"
        else -> "INFO"
    }
}
