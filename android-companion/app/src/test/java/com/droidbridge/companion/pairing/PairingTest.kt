package com.droidbridge.companion.pairing

import org.junit.Assert.*
import org.junit.Test

class PairingTest {
    private val secret = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"
    private val totp = Totp(secret)

    @Test fun rfc6238() {
        assertEquals("287082", totp.code(59L / 30))
        assertEquals("081804", totp.code(1111111109L / 30))
        assertEquals("005924", totp.code(1234567890L / 30))
        assertEquals("ME8mr1R1qVvpjAQ/ahNwvL7hiKw=", totp.phoneProof(1))
    }

    @Test fun replayRestartAndRevocation() {
        var used = -1L
        var step = 10L
        fun manager() = PairingManager(secret, used, { step * STEP_MS }) { used = it; true }
        val phone = manager()
        val token = phone.confirm(totp.code(step), "PC")!!.token
        assertNotNull(phone.validate(token))
        assertNull(phone.confirm(totp.code(step), "PC"))
        assertNull(manager().confirm(totp.code(step), "PC"))
        step++
        assertNull(phone.confirm(totp.code(step - 1), "PC"))
        assertNotNull(phone.confirm(totp.code(step), "PC"))
        assertTrue(phone.reset(newSecret()) { true })
        assertNull(phone.validate(token))
    }

    @Test fun limitsAndClockSkew() {
        var step = 20L
        val phone = PairingManager(secret, -1, { step * STEP_MS }) { true }
        repeat(5) { assertNull(phone.confirm("wrong", "PC")) }
        assertNull(phone.confirm(totp.code(step), "PC"))
        step++
        assertNull(phone.confirm(totp.code(step - 2), "PC"))
        assertNotNull(phone.confirm(totp.code(step - 1), "PC"))
        assertNotNull(phone.confirm(totp.code(step + 1), "PC"))
    }
}
