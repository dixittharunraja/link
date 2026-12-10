package `in`.rodix.link

import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import uniffi.app_lib.KeyException
import org.junit.Test

// The Keystore itself is not in a JVM test, so a software AES key stands in for it.
class KeystoreKeyProtectionTest {
    private fun aesKey(): SecretKey = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
    private val pem = "-----BEGIN PRIVATE KEY-----\nMIIE\n-----END PRIVATE KEY-----\n".toByteArray()

    @Test
    fun roundTripsAndHidesTheKey() {
        val key = aesKey()
        val keys = KeystoreKeyProtection { key }
        val sealed = keys.seal(pem)!!
        assertFalse(String(sealed, Charsets.ISO_8859_1).contains("PRIVATE KEY"))
        assertArrayEquals(pem, keys.open(sealed))
    }

    @Test
    fun refusesAnotherKey() {
        val mine = aesKey()
        val sealed = KeystoreKeyProtection { mine }.seal(pem)!!
        val other = aesKey()
        assertNull(KeystoreKeyProtection { other }.open(sealed))
    }

    @Test
    fun aKeystoreThatCannotAnswerIsUnavailableNotGone() {
        val keys = KeystoreKeyProtection { throw java.security.KeyStoreException("busy") }
        assertThrows(KeyException.Unavailable::class.java) { keys.open(byteArrayOf(1, 2, 3)) }
        assertThrows(KeyException.Unavailable::class.java) { keys.seal(pem) }
    }

    @Test
    fun aBlobThatIsNotSealedIsGone() {
        val key = aesKey()
        assertNull(KeystoreKeyProtection { key }.open(byteArrayOf(1, 2, 3)))
    }
}
