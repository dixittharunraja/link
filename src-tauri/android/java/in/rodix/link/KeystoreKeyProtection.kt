package `in`.rodix.link

import `in`.rodix.link.crypto.LinkKeyWrap
import javax.crypto.SecretKey
import uniffi.app_lib.KeyException
import uniffi.app_lib.KeyProtection

/**
 * Seals the Rust core's identity key at rest (core/platform: KeyProtection) with an AES-256-GCM key that lives
 * in the Android Keystore and cannot be exported, so a copy of the app's files does not yield the identity.
 * The layout is LinkKeyWrap's.
 *
 * Two kinds of failure, kept apart because the core acts on them differently: a blob that can never open (another
 * key, a changed byte, a Keystore entry that is permanently gone) is null, and the core makes a new identity; a
 * Keystore that cannot answer now (busy after boot, a system error) is KeyException.Unavailable, and the start
 * fails so the next one tries again with the identity intact. Nothing else may escape to Rust.
 */
class KeystoreKeyProtection(private val key: () -> SecretKey) : KeyProtection {
    override fun seal(plain: ByteArray): ByteArray? = guarded("seal") { LinkKeyWrap.seal(key(), plain) }

    override fun open(sealed: ByteArray): ByteArray? = guarded("open") { LinkKeyWrap.open(key(), sealed) }

    private fun guarded(what: String, action: () -> ByteArray): ByteArray? = try {
        action()
    } catch (t: Throwable) {
        if (isPermanent(t)) {
            android.util.Log.w(TAG, "The identity key cannot $what: it is gone", t)
            null
        } else {
            android.util.Log.w(TAG, "The Keystore could not $what the identity key now", t)
            throw KeyException.Unavailable(t.toString())
        }
    }

    companion object {
        private const val TAG = "LinkKeyProtection"
        private const val ALIAS = "link-core-key-wrap"

        /** A failure that will not go away by trying again. */
        internal fun isPermanent(t: Throwable): Boolean =
            t is javax.crypto.AEADBadTagException || // another key, or a changed byte
                t is IllegalArgumentException || // not a sealed key (LinkKeyWrap)
                t is java.security.UnrecoverableKeyException ||
                t is android.security.keystore.KeyPermanentlyInvalidatedException

        /** The wrapping key, created in the Keystore on first use. An entry that exists but does not load is an
         *  error, never a reason to make a new one: replacing it would lose the identity it sealed. */
        fun keystoreKey(): SecretKey {
            val store = java.security.KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            if (store.containsAlias(ALIAS)) {
                return store.getKey(ALIAS, null) as? SecretKey
                    ?: throw java.security.KeyStoreException("the identity wrapping key did not load")
            }
            val generator = javax.crypto.KeyGenerator.getInstance(android.security.keystore.KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
            generator.init(
                android.security.keystore.KeyGenParameterSpec.Builder(
                    ALIAS,
                    android.security.keystore.KeyProperties.PURPOSE_ENCRYPT or android.security.keystore.KeyProperties.PURPOSE_DECRYPT,
                )
                    .setBlockModes(android.security.keystore.KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(android.security.keystore.KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setKeySize(256)
                    .build(),
            )
            return generator.generateKey()
        }
    }
}
