package com.droidbridge.companion.debug

import java.nio.ByteBuffer
import java.security.KeyFactory
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.X509EncodedKeySpec
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Standard cryptography only for the encrypted debug channel.
 * Pure JVM code so unit tests can run without Android.
 */
internal object DebugCrypto {

    const val VERSION = "1"

    fun randomBytes(count: Int): ByteArray =
        ByteArray(count).also { SecureRandom().nextBytes(it) }

    fun base64(bytes: ByteArray): String = Base64.getEncoder().encodeToString(bytes)

    fun decodeBase64(value: String, expectedBytes: Int? = null): ByteArray {
        val decoded = Base64.getDecoder().decode(value)
        // Reject non canonical encodings so one value has one wire form.
        require(base64(decoded) == value) { "Non canonical base64" }
        if (expectedBytes != null) {
            require(decoded.size == expectedBytes) { "Unexpected byte length" }
        }
        return decoded
    }

    /** The pairing secret string is base32 and decodes to 20 raw bytes. */
    fun decodePairingSecret(secret: String): ByteArray {
        require(secret.matches(Regex("[A-Z2-7]{32}"))) { "Invalid pairing secret" }
        val alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"
        var bits = 0
        val bytes = ByteArray(20)
        secret.forEachIndexed { index, ch ->
            bits = (bits shl 5) or alphabet.indexOf(ch)
            val count = (index + 1) * 5
            if (count % 8 < 5) bytes[count / 8 - 1] = (bits ushr (count % 8)).toByte()
        }
        return bytes
    }

    fun transcript(
        clientName: String,
        clientPublicKey: String,
        clientNonce: String,
        phonePublicKey: String,
        phoneNonce: String,
        sessionId: String
    ): String = listOf(
        VERSION,
        clientName,
        clientPublicKey,
        clientNonce,
        phonePublicKey,
        phoneNonce,
        sessionId
    ).joinToString("|")

    fun proof(secretBytes: ByteArray, role: String, transcript: String): String {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(secretBytes, "HmacSHA256"))
        val digest = mac.doFinal((role + "|" + transcript).toByteArray(Charsets.UTF_8))
        return base64(digest)
    }

    fun proofMatches(secretBytes: ByteArray, role: String, transcript: String, given: String): Boolean {
        val expected = try {
            decodeBase64(proof(secretBytes, role, transcript))
        } catch (_: Exception) {
            return false
        }
        val actual = try {
            decodeBase64(given)
        } catch (_: Exception) {
            return false
        }
        return MessageDigest.isEqual(expected, actual)
    }

    fun generateKeyPair(): KeyPair {
        val generator = KeyPairGenerator.getInstance("EC")
        generator.initialize(ECGenParameterSpec("secp256r1"), SecureRandom())
        return generator.generateKeyPair()
    }

    fun publicKeyBase64(keyPair: KeyPair): String = base64(keyPair.public.encoded)

    fun sharedSecret(keyPair: KeyPair, peerPublicKeyBase64: String): ByteArray {
        val encoded = decodeBase64(peerPublicKeyBase64)
        require(encoded.size in 80..120) { "Unexpected public key size" }
        val peer = KeyFactory.getInstance("EC")
            .generatePublic(X509EncodedKeySpec(encoded)) as? ECPublicKey
            ?: throw IllegalArgumentException("Peer key is not an EC public key")
        // secp256r1 field size is 256 bits. Reject other curves.
        require(peer.params.curve.field.fieldSize == 256) { "Peer key is not P 256" }
        val agreement = KeyAgreement.getInstance("ECDH")
        agreement.init(keyPair.private)
        agreement.doPhase(peer, true)
        val secret = agreement.generateSecret()
        require(secret.size == 32) { "Unexpected shared secret size" }
        return secret
    }

    fun hkdfSha256(
        inputKeyMaterial: ByteArray,
        salt: ByteArray,
        info: ByteArray,
        outputBytes: Int
    ): ByteArray {
        val mac = Mac.getInstance("HmacSHA256")
        val effectiveSalt = if (salt.isEmpty()) ByteArray(32) else salt
        mac.init(SecretKeySpec(effectiveSalt, "HmacSHA256"))
        val pseudoRandomKey = mac.doFinal(inputKeyMaterial)
        val output = ByteArray(outputBytes)
        var previous = ByteArray(0)
        var offset = 0
        var counter = 1
        while (offset < outputBytes) {
            mac.init(SecretKeySpec(pseudoRandomKey, "HmacSHA256"))
            mac.update(previous)
            mac.update(info)
            mac.update(counter.toByte())
            previous = mac.doFinal()
            val take = minOf(previous.size, outputBytes - offset)
            System.arraycopy(previous, 0, output, offset, take)
            offset += take
            counter++
        }
        pseudoRandomKey.fill(0)
        return output
    }

    data class SessionKeys(val clientToPhone: ByteArray, val phoneToClient: ByteArray) {
        fun clear() {
            clientToPhone.fill(0)
            phoneToClient.fill(0)
        }
    }

    fun deriveSessionKeys(
        sharedSecret: ByteArray,
        clientNonce: ByteArray,
        phoneNonce: ByteArray,
        sessionId: String
    ): SessionKeys {
        val material = hkdfSha256(
            inputKeyMaterial = sharedSecret,
            salt = clientNonce + phoneNonce,
            info = ("DroidBridge debug v1|" + sessionId).toByteArray(Charsets.UTF_8),
            outputBytes = 64
        )
        return SessionKeys(
            clientToPhone = material.copyOfRange(0, 32),
            phoneToClient = material.copyOfRange(32, 64)
        ).also { material.fill(0) }
    }

    fun frameNonce(direction: String, sequence: Long): ByteArray {
        val prefix = when (direction) {
            "client" -> "CLNT"
            "phone" -> "PHON"
            else -> throw IllegalArgumentException("Unknown direction")
        }
        return prefix.toByteArray(Charsets.US_ASCII) +
            ByteBuffer.allocate(8).putLong(sequence).array()
    }

    fun frameAad(sessionId: String, direction: String, sequence: Long): ByteArray =
        (VERSION + "|" + sessionId + "|" + direction + "|" + sequence)
            .toByteArray(Charsets.UTF_8)

    /** Returns ciphertext plus 128 bit tag, the Java Cipher output shape. */
    fun encryptFrame(
        key: ByteArray,
        sessionId: String,
        direction: String,
        sequence: Long,
        plaintext: ByteArray
    ): ByteArray = aesGcmEncrypt(
        key = key,
        nonce = frameNonce(direction, sequence),
        aad = frameAad(sessionId, direction, sequence),
        plaintext = plaintext
    )

    fun decryptFrame(
        key: ByteArray,
        sessionId: String,
        direction: String,
        sequence: Long,
        ciphertextAndTag: ByteArray
    ): ByteArray = aesGcmDecrypt(
        key = key,
        nonce = frameNonce(direction, sequence),
        aad = frameAad(sessionId, direction, sequence),
        ciphertextAndTag = ciphertextAndTag
    )

    fun aesGcmEncrypt(
        key: ByteArray,
        nonce: ByteArray,
        aad: ByteArray,
        plaintext: ByteArray
    ): ByteArray {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(
            Cipher.ENCRYPT_MODE,
            SecretKeySpec(key, "AES"),
            GCMParameterSpec(128, nonce)
        )
        cipher.updateAAD(aad)
        return cipher.doFinal(plaintext)
    }

    fun aesGcmDecrypt(
        key: ByteArray,
        nonce: ByteArray,
        aad: ByteArray,
        ciphertextAndTag: ByteArray
    ): ByteArray {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(
            Cipher.DECRYPT_MODE,
            SecretKeySpec(key, "AES"),
            GCMParameterSpec(128, nonce)
        )
        cipher.updateAAD(aad)
        return cipher.doFinal(ciphertextAndTag)
    }
}
