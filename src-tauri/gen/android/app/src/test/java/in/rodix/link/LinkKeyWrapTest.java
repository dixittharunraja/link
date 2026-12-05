package in.rodix.link;

import in.rodix.link.crypto.LinkKeyWrap;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.fail;

import java.util.Arrays;

import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;

import org.junit.Test;

// Sealing the TLS key at rest (LinkKeyWrap), with a software AES key standing in for the Keystore one.
public class LinkKeyWrapTest {
    private static SecretKey key() throws Exception {
        KeyGenerator generator = KeyGenerator.getInstance("AES");
        generator.init(256);
        return generator.generateKey();
    }

    private static void assertRefused(SecretKey key, byte[] sealed) {
        try {
            LinkKeyWrap.open(key, sealed);
            fail("must not open");
        } catch (Exception expected) {
            // refused
        }
    }

    @Test
    public void roundTripsAndHidesTheKey() throws Exception {
        SecretKey key = key();
        byte[] pkcs8 = "-pretend PKCS#8 private key bytes-".getBytes();
        byte[] sealed = LinkKeyWrap.seal(key, pkcs8);
        assertArrayEquals(pkcs8, LinkKeyWrap.open(key, sealed));
        assertFalse(new String(sealed, "ISO-8859-1").contains("PKCS#8"));
        // A fresh IV each time.
        assertFalse(Arrays.equals(sealed, LinkKeyWrap.seal(key, pkcs8)));
    }

    @Test
    public void refusesAnotherKeyAChangedByteOrAnotherFormat() throws Exception {
        SecretKey key = key();
        byte[] sealed = LinkKeyWrap.seal(key, new byte[] { 1, 2, 3, 4 });
        assertRefused(key(), sealed);
        for (int i = 0; i < sealed.length; i++) {
            byte[] changed = sealed.clone();
            changed[i] ^= 1;
            assertRefused(key, changed);
        }
        assertRefused(key, Arrays.copyOf(sealed, sealed.length - 1));
        assertRefused(key, new byte[] { 0x30, (byte) 0x82, 0x01 });
    }
}
