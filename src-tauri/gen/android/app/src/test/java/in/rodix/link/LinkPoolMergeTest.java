package in.rodix.link;

import in.rodix.link.security.LinkPolicy;
import in.rodix.link.net.LinkPoolMerge;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.LongSupplier;

import org.junit.Test;

// Local JVM tests for the pool-list merge rules (LinkPoolMerge), the Java side of learn() in
// core/pool.rs. The scenarios follow src-tauri/src/core/tests/pool.rs so both sides are held to the
// same outcomes; the trust store is a fake that records which questions were asked.
public class LinkPoolMergeTest {

    private static final String ME = "0000000000000000000000000000000a";
    private static final String PHONE1 = "11111111111111111111111111111111";
    private static final String PHONE2 = "22222222222222222222222222222222";
    private static final String TV = "33333333333333333333333333333333";
    private static final long LATEST = 1_000_000L;
    private static final LongSupplier NOW = () -> LATEST;

    /** A trust store as the rules see it; logs every question so laziness can be checked. */
    private static final class FakePool implements LinkPoolMerge.Lookup {
        final Set<String> paired = new HashSet<>();
        final Map<String, Long> locallyRemoved = new HashMap<>();
        final Map<String, Long> removed = new HashMap<>();
        final List<String> asked = new ArrayList<>();

        @Override public boolean isPaired(String id) { asked.add("isPaired"); return paired.contains(id); }
        @Override public Long locallyRemovedAt(String id) { asked.add("locallyRemovedAt"); return locallyRemoved.get(id); }
        @Override public Long removedAt(String id) { asked.add("removedAt"); return removed.get(id); }
    }

    private static LinkPoolMerge.Decision decide(FakePool pool, String id, String ip, long pairedAt, String sender, String senderIp) {
        return LinkPoolMerge.decideEntry(id, ip, pairedAt, ME, sender, senderIp, LinkPolicy::isValidDeviceId, NOW, pool);
    }

    // ---- Learning new members ----

    @Test
    public void aDeviceIntroducedByAPairedOneIsLearned() {
        FakePool pool = new FakePool();
        pool.paired.add(PHONE1);
        LinkPoolMerge.Decision d = decide(pool, PHONE2, "192.168.1.30", 0, PHONE1, "192.168.1.20");
        assertEquals(LinkPoolMerge.Action.LEARN, d.action);
        assertEquals("192.168.1.30", d.ip);
    }

    @Test
    public void thisDeviceItselfIsNeverAddedAndNoStoreReadHappens() {
        FakePool pool = new FakePool();
        assertSame(LinkPoolMerge.Decision.SKIP, decide(pool, ME, "", 5, PHONE1, "10.0.0.2"));
        assertTrue(pool.asked.isEmpty());
    }

    @Test
    public void malformedAndGuestIdsAreSkipped() {
        FakePool pool = new FakePool();
        assertEquals(LinkPoolMerge.Action.SKIP, decide(pool, "", "10.0.0.5", 5, PHONE1, null).action);
        assertEquals(LinkPoolMerge.Action.SKIP, decide(pool, "guest-rc:10.0.0.5", "10.0.0.5", 5, PHONE1, null).action);
        assertEquals(LinkPoolMerge.Action.SKIP, decide(pool, "phone2", "10.0.0.5", 5, PHONE1, null).action);
        assertTrue("a bad id never reaches the store", pool.asked.isEmpty());
    }

    // ---- Known members ----

    @Test
    public void theSendersOwnEntryGetsTheAddressTheListCameFrom() {
        FakePool pool = new FakePool();
        pool.paired.add(PHONE1);
        LinkPoolMerge.Decision d = decide(pool, PHONE1, "", 0, PHONE1, "192.168.1.20");
        assertEquals(LinkPoolMerge.Action.REFRESH_IP, d.action);
        assertEquals("192.168.1.20", d.ip);
    }

    @Test
    public void anotherEntryWithoutAnAddressDoesNotBorrowTheSenders() {
        FakePool pool = new FakePool();
        pool.paired.add(PHONE2);
        assertEquals(LinkPoolMerge.Action.SKIP, decide(pool, PHONE2, "", 0, PHONE1, "192.168.1.20").action);
    }

    @Test
    public void aKnownMemberOnlyHasItsAddressRefreshedNeverRelearned() {
        // pool.rs: a list can never replace a certificate already trusted.
        FakePool pool = new FakePool();
        pool.paired.add(PHONE1);
        LinkPoolMerge.Decision d = decide(pool, PHONE1, "192.168.1.99", 5, PHONE2, "10.0.0.2");
        assertEquals(LinkPoolMerge.Action.REFRESH_IP, d.action);
        assertEquals("192.168.1.99", d.ip);
        assertEquals("no removal questions for a member", java.util.Arrays.asList("isPaired"), pool.asked);
    }

    @Test
    public void aKnownMemberWithNoAddressAnywhereIsLeftAlone() {
        FakePool pool = new FakePool();
        pool.paired.add(PHONE1);
        assertEquals(LinkPoolMerge.Action.SKIP, decide(pool, PHONE1, "", 0, PHONE1, null).action);
    }

    // ---- Removals and local unpairs ----

    @Test
    public void aDeviceRemovedHereIsNotBroughtBackAndTheSenderIsTold() {
        FakePool pool = new FakePool();
        pool.removed.put(TV, 1_000L);
        LinkPoolMerge.Decision d = decide(pool, TV, "", 500, PHONE1, "10.0.0.2");
        assertEquals(LinkPoolMerge.Action.TELL_SENDER_REMOVED, d.action);
        assertEquals(1_000L, d.removedAt);
    }

    @Test
    public void aPairingAtTheSameTimeAsTheRemovalStillLoses() {
        FakePool pool = new FakePool();
        pool.removed.put(TV, 1_000L);
        assertEquals(LinkPoolMerge.Action.TELL_SENDER_REMOVED, decide(pool, TV, "", 1_000, PHONE1, null).action);
    }

    @Test
    public void theSenderIsNotToldAboutItsOwnRemoval() {
        FakePool pool = new FakePool();
        pool.removed.put(PHONE1, 1_000L);
        assertEquals(LinkPoolMerge.Action.SKIP, decide(pool, PHONE1, "", 500, PHONE1, "10.0.0.2").action);
    }

    @Test
    public void pairingAgainAfterARemovalWinsOverIt() {
        FakePool pool = new FakePool();
        pool.removed.put(TV, 9_000L);
        LinkPoolMerge.Decision d = decide(pool, TV, "", 9_500, PHONE1, null);
        assertEquals(LinkPoolMerge.Action.LEARN, d.action);
        assertEquals(9_500L, d.pairedAt);
    }

    @Test
    public void aDeviceThatUnpairedThisOneIsSkippedAndTheSenderIsNotTold() {
        FakePool pool = new FakePool();
        pool.locallyRemoved.put(TV, 5_000L);
        pool.removed.put(TV, 5_000L);
        assertEquals(LinkPoolMerge.Action.SKIP, decide(pool, TV, "", 1, PHONE1, null).action);
        assertEquals("the pool-wide removal is not consulted", java.util.Arrays.asList("isPaired", "locallyRemovedAt"), pool.asked);
    }

    @Test
    public void aNewerPairingLiftsALocalUnpair() {
        FakePool pool = new FakePool();
        pool.locallyRemoved.put(TV, 5_000L);
        assertEquals(LinkPoolMerge.Action.LEARN, decide(pool, TV, "", 6_000, PHONE1, null).action);
    }

    @Test
    public void aFarFuturePairingTimeIsClamped() {
        FakePool pool = new FakePool();
        LinkPoolMerge.Decision d = decide(pool, TV, "", Long.MAX_VALUE, PHONE1, null);
        assertEquals(LinkPoolMerge.Action.LEARN, d.action);
        assertEquals(LATEST, d.pairedAt);
    }

    @Test
    public void aFarFuturePairingCannotBeatARemovalMadeAtTheLatestTime() {
        FakePool pool = new FakePool();
        pool.removed.put(TV, LATEST);
        assertEquals(LinkPoolMerge.Action.TELL_SENDER_REMOVED, decide(pool, TV, "", Long.MAX_VALUE, PHONE1, null).action);
    }

    @Test
    public void theClockIsReadOnlyForADeviceNotYetPaired() {
        FakePool pool = new FakePool();
        pool.paired.add(PHONE1);
        long[] reads = {0};
        LinkPoolMerge.decideEntry(PHONE1, "10.0.0.1", 5, ME, PHONE2, null, LinkPolicy::isValidDeviceId,
                () -> { reads[0]++; return LATEST; }, pool);
        assertEquals(0, reads[0]);
    }

    // ---- Listed removals ----

    @Test
    public void aRemovalMayNotTargetThisDeviceOrTheSender() {
        assertFalse(LinkPoolMerge.removalApplies(ME, ME, PHONE1, LinkPolicy::isValidDeviceId));
        assertFalse(LinkPoolMerge.removalApplies(PHONE1, ME, PHONE1, LinkPolicy::isValidDeviceId));
        assertTrue(LinkPoolMerge.removalApplies(TV, ME, PHONE1, LinkPolicy::isValidDeviceId));
    }

    @Test
    public void aRemovalOfAMalformedIdIsIgnored() {
        assertFalse(LinkPoolMerge.removalApplies("", ME, PHONE1, LinkPolicy::isValidDeviceId));
        assertFalse(LinkPoolMerge.removalApplies("tv", ME, PHONE1, LinkPolicy::isValidDeviceId));
    }

    @Test
    public void peerTimesAreCappedButOlderTimesKept() {
        assertEquals(LATEST, LinkPoolMerge.clampPeerTime(Long.MAX_VALUE, LATEST));
        assertEquals(5_000L, LinkPoolMerge.clampPeerTime(5_000L, LATEST));
        assertEquals(0L, LinkPoolMerge.clampPeerTime(0L, LATEST));
    }

    // ---- List building and certificates ----

    @Test
    public void aMissingAddressFallsBackToTheLiveConnection() {
        assertEquals("10.0.0.7", LinkPoolMerge.listedIp(null, () -> "10.0.0.7"));
        assertEquals("10.0.0.7", LinkPoolMerge.listedIp("", () -> "10.0.0.7"));
        assertEquals("192.168.1.20", LinkPoolMerge.listedIp("192.168.1.20", () -> { throw new AssertionError("not asked"); }));
        assertEquals("", LinkPoolMerge.listedIp(null, () -> null));
    }

    @Test
    public void aPemBodyIsTheBase64WithoutMarkersOrWhitespace() {
        // The same PEM shape as pem() in core/tests/helpers.rs, plus the line breaks Base64.DEFAULT adds.
        assertEquals("AQID", LinkPoolMerge.pemBody("-----BEGIN CERTIFICATE-----\nAQID\n-----END CERTIFICATE-----\n"));
        assertEquals("AQIDBAUG", LinkPoolMerge.pemBody("-----BEGIN CERTIFICATE-----\r\nAQID\r\n BAUG\t\n-----END CERTIFICATE-----"));
    }

    @Test
    public void aWrappedPemReadsBackToTheSameBody() {
        String pem = LinkPoolMerge.wrapPem("AQID\n");
        assertEquals("-----BEGIN CERTIFICATE-----\nAQID\n-----END CERTIFICATE-----", pem);
        assertEquals("AQID", LinkPoolMerge.pemBody(pem));
    }

    // ---- Addresses ----

    @Test
    public void bareIpDropsTheMappedPrefixAndPort() {
        assertEquals("192.168.1.20", LinkPoolMerge.bareIp("::ffff:192.168.1.20"));
        assertEquals("192.168.1.20", LinkPoolMerge.bareIp("192.168.1.20:41234"));
        assertEquals("100.64.0.3", LinkPoolMerge.bareIp("100.64.0.3"));
        assertNull(LinkPoolMerge.bareIp(null));
    }

    @Test
    public void bareIpKeepsWholeIpv6Addresses() {
        // The old split cut every IPv6 address at its first colon ("fe80::1" became "fe80").
        assertEquals("fe80::1", LinkPoolMerge.bareIp("fe80::1"));
        assertEquals("2001:db8::7", LinkPoolMerge.bareIp("2001:db8::7"));
        assertEquals("fe80:0:0:0:1c2b:3cff:fe4d:5e6f%wlan0", LinkPoolMerge.bareIp("fe80:0:0:0:1c2b:3cff:fe4d:5e6f%wlan0"));
    }

    @Test
    public void bareIpUnwrapsBracketsAndDropsTheirPort() {
        assertEquals("fe80::1%wlan0", LinkPoolMerge.bareIp("[fe80::1%wlan0]:5555"));
        assertEquals("2001:db8::1", LinkPoolMerge.bareIp("[2001:db8::1]"));
        assertEquals("10.0.0.4", LinkPoolMerge.bareIp("[::ffff:10.0.0.4]:80"));
    }

    @Test
    public void bareIpHandlesSocketAddressStringsAndMappedForms() {
        assertEquals("192.168.1.20", LinkPoolMerge.bareIp("/192.168.1.20:41234"));
        assertEquals("192.168.1.20", LinkPoolMerge.bareIp("host.local/192.168.1.20:41234"));
        assertEquals("192.168.1.20", LinkPoolMerge.bareIp("::FFFF:192.168.1.20"));
        assertEquals("192.168.1.20", LinkPoolMerge.bareIp("::ffff:192.168.1.20:41234"));
        // A hex tail is ordinary IPv6, not a mapped IPv4 address.
        assertEquals("::ffff:abcd", LinkPoolMerge.bareIp("::ffff:abcd"));
    }

    // ---- Certificates ----

    private static final String TEST_CERT_PEM = "-----BEGIN CERTIFICATE-----\n"
            + "MIIBNzCB3qADAgECAgkAs1Xkqdjn9CAwCgYIKoZIzj0EAwMwDzENMAsGA1UEAxME\n"
            + "dGVzdDAgFw0yNjExMjYxNTAzNTlaGA8yMTI2MTEwMjE1MDM1OVowDzENMAsGA1UE\n"
            + "AxMEdGVzdDBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABPudYQGQ0q8kkNKm9Ak5\n"
            + "wW5zEozXrVmF4QOLgiUjLaeVr2qMYwXHbMDd/p1hMjhNKpJiTxVnJFGJmL1030Wl\n"
            + "8dWjITAfMB0GA1UdDgQWBBQajtuGGzG1oJ0g8rINnRuFZzxX5jAKBggqhkjOPQQD\n"
            + "AwNIADBFAiEAkyh5duVlgEx1Yx+DlYzlj+kgWlpnMo8hoyLy1+Y/TN0CIBt3sIoo\n"
            + "5nzhQee2i0mhK+Ph7uTeytx08cDJRI63Ww5E\n"
            + "-----END CERTIFICATE-----\n";

    @Test
    public void aRealCertificateYieldsItsDer() {
        byte[] der = LinkPoolMerge.certDer(TEST_CERT_PEM);
        assertTrue(der != null && der.length > 100);
        assertEquals(0x30, der[0] & 0xFF); // DER SEQUENCE
        // CRLF line endings, as a Windows peer may send, read the same.
        assertTrue(java.util.Arrays.equals(der, LinkPoolMerge.certDer(TEST_CERT_PEM.replace("\n", "\r\n"))));
    }

    @Test
    public void aMalformedCertificateIsRejectedNotThrown() {
        // Each of these used to throw out of the whole merge (android.util.Base64) or be stored as
        // trust in a certificate nothing could ever present. Now only that entry is skipped.
        assertNull(LinkPoolMerge.certDer(null));
        assertNull(LinkPoolMerge.certDer(""));
        assertNull(LinkPoolMerge.certDer("-----BEGIN CERTIFICATE-----\n!!not base64!!\n-----END CERTIFICATE-----"));
        assertNull(LinkPoolMerge.certDer("-----BEGIN CERTIFICATE-----\nAQID\n-----END CERTIFICATE-----")); // base64, not a cert
        assertNull(LinkPoolMerge.certDer("-----BEGIN CERTIFICATE-----\n-----END CERTIFICATE-----"));
    }

    // ---- Blocklist ----

    @Test
    public void aBlockedDeviceIsNeverLearnedOrRefreshedFromAList() {
        FakePool pool = new FakePool();
        java.util.function.Predicate<String> blocked = PHONE1::equals;
        LinkPoolMerge.Decision learn = LinkPoolMerge.decideEntry(PHONE1, "10.0.0.9", 5, ME, PHONE2, null,
                LinkPolicy::isValidDeviceId, blocked, NOW, pool);
        assertSame(LinkPoolMerge.Action.SKIP, learn.action);
        assertTrue("decided before any store read", pool.asked.isEmpty());

        pool.paired.add(PHONE1);
        LinkPoolMerge.Decision refresh = LinkPoolMerge.decideEntry(PHONE1, "10.0.0.9", 5, ME, PHONE2, null,
                LinkPolicy::isValidDeviceId, blocked, NOW, pool);
        assertSame(LinkPoolMerge.Action.SKIP, refresh.action);
    }

    @Test
    public void theBlocklistOnlyAffectsTheBlockedDevice() {
        FakePool pool = new FakePool();
        LinkPoolMerge.Decision d = LinkPoolMerge.decideEntry(PHONE2, "10.0.0.8", 5, ME, PHONE1, null,
                LinkPolicy::isValidDeviceId, PHONE1::equals, NOW, pool);
        assertSame(LinkPoolMerge.Action.LEARN, d.action);
    }
}
