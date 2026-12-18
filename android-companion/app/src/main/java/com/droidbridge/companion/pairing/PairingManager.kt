package com.droidbridge.companion.pairing

import java.nio.ByteBuffer
import java.security.SecureRandom
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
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

internal const val STEP_MS = 30_000L

internal fun newSecret(): String {
    val alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"
    val random = SecureRandom()
    return buildString { repeat(32) { append(alphabet[random.nextInt(32)]) } }
}

internal class Totp(secret: String) {
    private val key: SecretKeySpec

    init {
        require(secret.matches(Regex("[A-Z2-7]{32}")))
        var bits = 0
        val bytes = ByteArray(20)
        secret.forEachIndexed { i, c ->
            bits = (bits shl 5) or "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c)
            val count = (i + 1) * 5
            if (count % 8 < 5) bytes[count / 8 - 1] = (bits ushr (count % 8)).toByte()
        }
        key = SecretKeySpec(bytes, "HmacSHA1")
    }

    private fun sign(bytes: ByteArray) = Mac.getInstance("HmacSHA1").run {
        init(key)
        doFinal(bytes)
    }

    fun code(step: Long): String {
        val digest = sign(ByteBuffer.allocate(8).putLong(step).array())
        val offset = digest.last().toInt() and 15
        val value = ByteBuffer.wrap(digest, offset, 4).int and Int.MAX_VALUE
        return (value % 1_000_000).toString().padStart(6, '0')
    }

    // A distinct message lets Windows recognize the phone before submitting a code.
    fun phoneProof(step: Long): String = java.util.Base64.getEncoder()
        .encodeToString(sign("DroidBridge phone v1:$step".toByteArray()))
}

class PairingManager(
    secret: String,
    private var usedStep: Long = -1,
    private val now: () -> Long = System::currentTimeMillis,
    private val persistStep: (Long) -> Boolean
) {
    internal val setup = PairingSetup()
    @Volatile private var currentSecret = secret
    @Volatile private var totp = Totp(secret)
    private val sessions = ConcurrentHashMap<String, Session>()
    private var attempts = 0
    private var attemptStep = -1L

    @Volatile
    var lastPairedClient: String? = null
        private set

    fun phoneProof() = totp.phoneProof(now() / STEP_MS)
    @Synchronized
    fun availableCode(time: Long): String? {
        val step = time / STEP_MS
        return if (step > usedStep) totp.code(step) else null
    }

    @Synchronized
    fun confirm(code: String, clientName: String): Session? {
        val step = now() / STEP_MS
        if (attemptStep != step) {
            attemptStep = step
            attempts = 0
        }
        if (attempts >= 5) return null
        attempts++
        val normalized = code.trim()
        val accepted = listOf(step, step - 1, step + 1).firstOrNull {
            it > usedStep && totp.code(it) == normalized
        } ?: return null
        if (!persistStep(accepted)) return null
        usedStep = accepted
        val token = UUID.randomUUID().toString() + "-" + UUID.randomUUID().toString()
        val session = Session(token = token, clientName = clientName.ifBlank { "unknown" })
        sessions[token] = session
        lastPairedClient = session.clientName
        sessions.entries.removeIf { it.value.isExpired() }
        return session
    }

    /**
     * Raw pairing secret bytes for debug channel proofs.
     * Callers must never log or send this value.
     */
    internal fun secretBytesForDebug(): ByteArray =
        com.droidbridge.companion.debug.DebugCrypto.decodePairingSecret(currentSecret)

    fun validate(token: String?): Session? {
        if (token.isNullOrBlank()) return null
        return sessions[token]?.takeUnless { it.isExpired() }
    }

    @Synchronized
    fun reset(secret: String, save: () -> Boolean): Boolean {
        if (!save()) return false
        setup.close()
        currentSecret = secret
        totp = Totp(secret)
        usedStep = -1
        attempts = 0
        sessions.clear()
        lastPairedClient = null
        return true
    }
}
