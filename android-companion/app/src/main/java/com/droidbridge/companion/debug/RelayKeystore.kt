package com.droidbridge.companion.debug

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyStore
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey

/**
 * AES 256 GCM key for stored relay events, held in the Android Keystore so
 * the key never sits in a plain file. Created once, then reused.
 */
internal object RelayKeystore {

    private const val ALIAS = "droidbridge_debug_relay"
    private const val PROVIDER = "AndroidKeyStore"

    @Volatile
    private var cached: SecretKey? = null

    fun key(): SecretKey {
        cached?.let { return it }
        synchronized(this) {
            cached?.let { return it }
            val keyStore = KeyStore.getInstance(PROVIDER)
            keyStore.load(null)
            val existing = keyStore.getKey(ALIAS, null) as? SecretKey
            if (existing != null) {
                cached = existing
                return existing
            }
            val generator = KeyGenerator.getInstance(
                KeyProperties.KEY_ALGORITHM_AES, PROVIDER
            )
            val spec = KeyGenParameterSpec.Builder(
                ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
            generator.init(spec)
            val created = generator.generateKey()
            cached = created
            return created
        }
    }
}
