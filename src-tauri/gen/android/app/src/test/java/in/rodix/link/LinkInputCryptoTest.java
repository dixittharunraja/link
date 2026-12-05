package in.rodix.link;

import in.rodix.link.security.LinkPolicy;
import in.rodix.link.crypto.LinkInputCrypto;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.nio.charset.StandardCharsets;
import java.util.Arrays;

import org.junit.Test;

// The sealed UDP input format (wire spec E) against the spec's fixed vectors, which the desktop's
// core/tests/input_crypto.rs checks too, plus the pair request freshness rules (spec D1).
public class LinkInputCryptoTest {
    private static final String TOKEN = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
    private static final String V1 = "0166a88562cec3269b0000000000000001f84f52c3d7f215d420b4e40275b91ae4c820e17976e3c627ab";
    private static final String V2 = "0166a88562cec3269b0000000000000002fb77f4246ccb1f8c7dfc176fdab657dc63e993a603f8c8abf924";
    private static final String V3 = "0166a88562cec3269b01020304050607084bedbbe69dd2c0e2f64b49c2abb881fa71ed75f24f7392694610604a4d119086";

    private static byte[] hex(String s) {
        byte[] out = new byte[s.length() / 2];
        for (int i = 0; i < out.length; i++) out[i] = (byte) Integer.parseInt(s.substring(i * 2, i * 2 + 2), 16);
        return out;
    }

    private static String toHex(byte[] b) {
        StringBuilder sb = new StringBuilder();
        for (byte x : b) sb.append(String.format("%02x", x & 0xff));
        return sb.toString();
    }

    private static LinkInputCrypto.Opened open(LinkInputCrypto.Key key, byte[] d) {
        return LinkInputCrypto.open(key, d, d.length);
    }

    @Test
    public void hkdfMatchesSpec() {
        LinkInputCrypto.Key key = LinkInputCrypto.derive(TOKEN);
        assertEquals("52988fc9d61b615c647405d3b7621a8ac8bf47497e5f2cd935ac8756819942dd", toHex(key.key));
        assertEquals("66a88562cec3269b", toHex(key.id));
    }

    @Test
    public void sealMatchesSpecVectors() {
        LinkInputCrypto.Key key = LinkInputCrypto.derive(TOKEN);
        assertEquals(V1, toHex(LinkInputCrypto.seal(key, 1, "move 3 -2")));
        assertEquals(V2, toHex(LinkInputCrypto.seal(key, 2, "click left")));
        assertEquals(V3, toHex(LinkInputCrypto.seal(key, 0x0102030405060708L, "js 0 0 0 0 0 0 0")));
    }

    @Test
    public void sealerNumbersFromOne() {
        LinkInputCrypto.Sealer sealer = new LinkInputCrypto.Sealer(TOKEN);
        assertEquals(V1, toHex(sealer.seal("move 3 -2")));
        assertEquals(V2, toHex(sealer.seal("click left")));
    }

    @Test
    public void openMatchesSpecVectors() {
        LinkInputCrypto.Key key = LinkInputCrypto.derive(TOKEN);
        LinkInputCrypto.Opened a = open(key, hex(V1));
        assertNotNull(a);
        assertEquals(1, a.counter);
        assertEquals("move 3 -2", a.line);
        LinkInputCrypto.Opened c = open(key, hex(V3));
        assertNotNull(c);
        assertEquals(0x0102030405060708L, c.counter);
        assertEquals("js 0 0 0 0 0 0 0", c.line);
    }

    @Test
    public void everyFlippedBitIsRefused() {
        LinkInputCrypto.Key key = LinkInputCrypto.derive(TOKEN);
        byte[] good = hex(V2);
        for (int i = 0; i < good.length * 8; i++) {
            byte[] bad = good.clone();
            bad[i / 8] ^= (byte) (1 << (i % 8));
            assertNull("bit " + i, open(key, bad));
        }
    }

    @Test
    public void truncatedAndWrongKeyAreRefused() {
        LinkInputCrypto.Key key = LinkInputCrypto.derive(TOKEN);
        byte[] good = hex(V1);
        assertNull(LinkInputCrypto.open(key, good, good.length - 1));
        assertNull(open(key, Arrays.copyOf(good, good.length - 1)));
        assertNull(open(key, Arrays.copyOf(good, 33)));

        LinkInputCrypto.Key other = LinkInputCrypto.derive("ffeeddccbbaa99887766554433221100ffeeddccbbaa99887766554433221100");
        assertNull(open(other, good));
        // Even with the other key's id forced into the header, the tag fails.
        byte[] forged = good.clone();
        System.arraycopy(other.id, 0, forged, 1, 8);
        assertNull(open(other, forged));
    }

    @Test
    public void counterZeroAndPlaintextAreRefused() {
        LinkInputCrypto.Key key = LinkInputCrypto.derive(TOKEN);
        byte[] zero = hex(V1);
        Arrays.fill(zero, 9, 17, (byte) 0);
        assertNull(open(key, zero));
        byte[] plain = (TOKEN + " move 1 1").getBytes(StandardCharsets.UTF_8);
        assertNull(LinkInputCrypto.keyIdOf(plain, plain.length));
        assertNull(open(key, plain));
    }

    @Test
    public void invalidUtf8IsRefused() throws Exception {
        // Seal bytes that are not UTF-8 by hand: a valid tag over a bad line is still refused.
        LinkInputCrypto.Key key = LinkInputCrypto.derive(TOKEN);
        byte[] header = Arrays.copyOf(hex(V1), LinkInputCrypto.HEADER_LEN);
        header[16] = 9; // counter 9
        byte[] nonce = new byte[12];
        nonce[11] = 9;
        javax.crypto.Cipher cipher = javax.crypto.Cipher.getInstance("ChaCha20-Poly1305"); // the JVM name
        cipher.init(javax.crypto.Cipher.ENCRYPT_MODE, new javax.crypto.spec.SecretKeySpec(key.key, "ChaCha20"),
                new javax.crypto.spec.IvParameterSpec(nonce));
        cipher.updateAAD(header);
        byte[] body = cipher.doFinal(new byte[]{(byte) 0xff, (byte) 0xfe, 'x'});
        byte[] datagram = Arrays.copyOf(header, header.length + body.length);
        System.arraycopy(body, 0, datagram, header.length, body.length);
        assertNull(open(key, datagram));
    }

    @Test
    public void replayOfAnAcceptedDatagramIsRefused() {
        LinkInputCrypto.Key key = LinkInputCrypto.derive(TOKEN);
        LinkInputCrypto.ReplayWindow window = new LinkInputCrypto.ReplayWindow();
        LinkInputCrypto.Opened first = open(key, hex(V1));
        assertTrue(window.accept(first.counter));
        LinkInputCrypto.Opened again = open(key, hex(V1));
        assertNotNull(again); // it opens, but the window refuses it
        assertFalse(window.accept(again.counter));
    }

    @Test
    public void replayWindowMatchesSpec() {
        LinkInputCrypto.ReplayWindow w = new LinkInputCrypto.ReplayWindow();
        assertFalse(w.accept(0));
        assertTrue(w.accept(100));
        assertTrue(w.accept(99));
        assertTrue(w.accept(98));
        assertFalse(w.accept(99));
        assertTrue(w.accept(37));   // 100 - 63
        assertFalse(w.accept(36));  // 100 - 64
        assertTrue(w.accept(1000));
        assertFalse(w.accept(100));
        assertFalse(w.accept(1000));
    }

    @Test
    public void replayWindowHandlesUnsignedCounters() {
        LinkInputCrypto.ReplayWindow w = new LinkInputCrypto.ReplayWindow();
        assertTrue(w.accept(0x8000000000000000L)); // above 2^63: still "higher" than 0
        assertFalse(w.accept(5));                  // far below the window
        assertTrue(w.accept(-1L));                 // 2^64 - 1, the last counter
        assertFalse(w.accept(-1L));
    }

    @Test
    public void sealerStopsWhenTheCounterIsUsedUp() throws Exception {
        LinkInputCrypto.Sealer sealer = new LinkInputCrypto.Sealer(TOKEN);
        java.lang.reflect.Field last = LinkInputCrypto.Sealer.class.getDeclaredField("last");
        last.setAccessible(true);
        ((java.util.concurrent.atomic.AtomicLong) last.get(sealer)).set(-2L);
        byte[] lastOne = sealer.seal("x");
        assertNotNull(lastOne);
        assertArrayEquals(hex("ffffffffffffffff"), Arrays.copyOfRange(lastOne, 9, 17));
        assertNull(sealer.seal("y"));
        assertNull(sealer.seal("z"));
    }

    // ---- D1: pair request freshness ----

    private static final long NOW = 1700000000L;

    @Test
    public void pairTimestampFreshness() {
        for (long ts : new long[]{1700000000L, 1699999880L, 1700000120L, 1699999999L, 1700000060L}) {
            assertTrue("fresh " + ts, LinkPolicy.isFreshPairTimestamp(ts, NOW));
        }
        for (long ts : new long[]{1699999879L, 1700000121L, 1700000000000L, 0L, -1L, Long.MIN_VALUE, Long.MAX_VALUE}) {
            assertFalse("stale " + ts, LinkPolicy.isFreshPairTimestamp(ts, NOW));
        }
    }

    @Test
    public void pairReplayGuardSequence() {
        LinkPolicy.PairReplayGuard guard = new LinkPolicy.PairReplayGuard();
        assertTrue(guard.admit("fpA", NOW, NOW));
        assertTrue(guard.admit("fpA", NOW, NOW + 5));
        assertFalse(guard.admit("fpB", NOW, NOW + 5));
        assertTrue(guard.admit("fpB", NOW + 1, NOW + 5));
    }

    @Test
    public void pairReplayGuardForgetsStaleTimestamps() {
        LinkPolicy.PairReplayGuard guard = new LinkPolicy.PairReplayGuard();
        assertTrue(guard.admit("fpA", NOW, NOW));
        // Long after, the entry is gone (a request with that timestamp would fail freshness anyway).
        assertTrue(guard.admit("fpB", NOW, NOW + 1000));
    }
}
