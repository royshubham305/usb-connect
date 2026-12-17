package com.droidbridge.companion.pairing

import org.junit.Assert.*
import org.junit.Test
import java.security.KeyPairGenerator
import java.security.spec.MGF1ParameterSpec
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.spec.OAEPParameterSpec
import javax.crypto.spec.PSource

class SetupTest {
    @Test fun requiresLocalApprovalAndExpires() {
        var time = 0L
        val setup = PairingSetup { time }
        val pair = KeyPairGenerator.getInstance("RSA").apply { initialize(3072) }.generateKeyPair()
        val publicKey = Base64.getEncoder().encodeToString(pair.public.encoded)
        fun decrypt(value: String): String {
            val cipher = Cipher.getInstance("RSA/ECB/OAEPPadding")
            cipher.init(Cipher.DECRYPT_MODE, pair.private,
                OAEPParameterSpec("SHA-256", "MGF1", MGF1ParameterSpec.SHA256, PSource.PSpecified.DEFAULT))
            return String(cipher.doFinal(Base64.getDecoder().decode(value)))
        }
        assertNull(setup.start(publicKey))
        setup.open()
        val challenge = setup.start(publicKey)!!
        assertNull(setup.start(publicKey))
        val digits = setup.code()!!
        assertTrue(digits.matches(Regex("[0-9]{6}")))
        assertEquals("match:$digits", decrypt(challenge.encrypted))
        assertNull(setup.result("wrong"))
        assertFalse(setup.approve("wrong", newSecret()))
        assertEquals("", setup.result(challenge.id))
        val secret = newSecret()
        assertTrue(setup.approve(digits, secret))
        assertFalse(setup.approve(digits, secret))
        assertEquals("setup:$secret", decrypt(setup.result(challenge.id)!!))
        time += 16_000_000_000L
        assertNull(setup.result(challenge.id))
        setup.open()
        setup.start(publicKey)
        setup.close()
        assertNull(setup.code())
        setup.open()
        time += 91_000_000_000L
        assertNull(setup.start(publicKey))
    }
}
