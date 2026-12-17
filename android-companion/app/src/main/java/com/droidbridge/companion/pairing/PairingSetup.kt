package com.droidbridge.companion.pairing

import java.security.KeyFactory
import java.security.SecureRandom
import java.security.interfaces.RSAPublicKey
import java.security.spec.MGF1ParameterSpec
import java.security.spec.X509EncodedKeySpec
import java.util.Base64
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.spec.OAEPParameterSpec
import javax.crypto.spec.PSource

// One request per locally opened dialog. Never send the comparison number in plaintext.
internal class PairingSetup(private val clock: () -> Long = System::nanoTime) {
    private var until = 0L
    private var pending: Request? = null
    private var approved: String? = null
    private data class Request(val id: String, val key: RSAPublicKey, val digits: String)
    data class Challenge(val id: String, val encrypted: String)

    @Synchronized fun open() {
        close()
        until = clock() + 90_000_000_000L
    }

    @Synchronized fun close() {
        until = 0
        pending = null
        approved = null
    }

    @Synchronized fun active(): Boolean = until != 0L && clock() < until

    @Synchronized fun start(encoded: String): Challenge? {
        if (!active() || pending != null || encoded.length !in 400..800) return null
        val key = KeyFactory.getInstance("RSA")
            .generatePublic(X509EncodedKeySpec(Base64.getDecoder().decode(encoded))) as RSAPublicKey
        require(key.modulus.bitLength() == 3072 && key.publicExponent.toString() == "65537")
        val digits = SecureRandom().nextInt(1_000_000).toString().padStart(6, '0')
        val request = Request(UUID.randomUUID().toString(), key, digits)
        val challenge = Challenge(request.id, encrypt(key, "match:$digits"))
        pending = request
        return challenge
    }

    @Synchronized fun code(): String? = if (active()) pending?.digits else null

    @Synchronized fun approve(displayed: String, secret: String): Boolean {
        val request = pending ?: return false
        if (!active() || approved != null || displayed != request.digits) return false
        approved = encrypt(request.key, "setup:$secret")
        until = clock() + 15_000_000_000L
        return true
    }

    @Synchronized fun result(id: String): String? {
        if (!active() || pending?.id != id) return null
        return approved ?: ""
    }

    private fun encrypt(key: RSAPublicKey, text: String): String {
        val cipher = Cipher.getInstance("RSA/ECB/OAEPPadding")
        val params = OAEPParameterSpec("SHA-256", "MGF1", MGF1ParameterSpec.SHA256, PSource.PSpecified.DEFAULT)
        cipher.init(Cipher.ENCRYPT_MODE, key, params)
        return Base64.getEncoder().encodeToString(cipher.doFinal(text.toByteArray()))
    }
}
