package com.droidbridge.companion.pairing

import java.security.SecureRandom
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

data class Session(
    val token: String,
    val clientName: String,
    val createdAt: Long = System.currentTimeMillis(),
    val expiresAt: Long = System.currentTimeMillis() + SESSION_TTL_MS
) {
    fun isExpired(): Boolean = System.currentTimeMillis() > expiresAt
}

private const val SESSION_TTL_MS = 12L * 60 * 60 * 1000 // 12 hours

class PairingManager {
    private val random = SecureRandom()
    @Volatile
    private var currentCode: String = generateCode()
    @Volatile
    private var codeIssuedAt: Long = System.currentTimeMillis()
    private val sessions = ConcurrentHashMap<String, Session>()

    @Volatile
    var lastPairedClient: String? = null
        private set

    fun getCode(): String = currentCode

    fun regenerateCode(): String {
        currentCode = generateCode()
        codeIssuedAt = System.currentTimeMillis()
        return currentCode
    }

    fun confirm(code: String, clientName: String): Session? {
        val normalized = code.trim()
        val now = System.currentTimeMillis()
        // Code expires after 5 minutes to limit brute force window.
        if (now - codeIssuedAt > 5 * 60 * 1000) {
            regenerateCode()
            return null
        }
        if (normalized.length != 6 || normalized != currentCode) return null
        val token = UUID.randomUUID().toString() + "-" + UUID.randomUUID().toString()
        val session = Session(token = token, clientName = clientName.ifBlank { "unknown" })
        sessions[token] = session
        lastPairedClient = session.clientName
        // One-time code.
        regenerateCode()
        cleanup()
        return session
    }

    fun validate(token: String?): Session? {
        if (token.isNullOrBlank()) return null
        val session = sessions[token] ?: return null
        if (session.isExpired()) {
            sessions.remove(token)
            return null
        }
        return session
    }

    fun revokeAll() {
        sessions.clear()
        lastPairedClient = null
        regenerateCode()
    }

    private fun cleanup() {
        val expired = sessions.entries.filter { it.value.isExpired() }.map { it.key }
        expired.forEach { sessions.remove(it) }
    }

    private fun generateCode(): String {
        val n = random.nextInt(1_000_000)
        return n.toString().padStart(6, '0')
    }
}
