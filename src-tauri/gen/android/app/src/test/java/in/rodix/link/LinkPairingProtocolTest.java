package in.rodix.link;

import in.rodix.link.crypto.LinkPairingProtocol;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.util.Arrays;

import org.junit.Test;

// Pairing v2 (wire spec D2) against the fixed vectors that core/tests/pairing.rs checks too, and the
// state machine's refusals: version, malformed fields, wrong reveal, replays and deadlines.
public class LinkPairingProtocolTest {
    private static final long TS = 1_700_000_000L;
    private static final byte[] KEY_R = { 0x30, (byte) 0x82, 0x01 };
    private static final byte[] KEY_S = { 0x30, 0x7f, (byte) 0xff };
    private static final String COMMIT_11 = "4a27e6a4022f7cdfe946bce92182d36cd2f0226d713c5f12fb9ddf07ebfb71e5";

    private static byte[] filled(int b) {
        byte[] out = new byte[32];
        Arrays.fill(out, (byte) b);
        return out;
    }

    private static String repeat(String s, int n) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < n; i++) sb.append(s);
        return sb.toString();
    }

    private static LinkPairingProtocol.Refusal refusal(ThrowingRunnable r) {
        try {
            r.run();
        } catch (LinkPairingProtocol.RefusedException e) {
            return e.reason;
        }
        fail("expected a refusal");
        return null;
    }

    private interface ThrowingRunnable {
        void run() throws LinkPairingProtocol.RefusedException;
    }

    @Test
    public void matchesTheSharedVectors() {
        assertEquals(COMMIT_11, LinkPairingProtocol.commitment(filled(0x11)));
        String code = LinkPairingProtocol.code(KEY_R, KEY_S, TS, filled(0x11), filled(0x22));
        assertEquals("8B3F751D", code);
        assertEquals("the order of the keys does not matter", code, LinkPairingProtocol.code(KEY_S, KEY_R, TS, filled(0x11), filled(0x22)));
        assertNotEquals("the order of the nonces does", code, LinkPairingProtocol.code(KEY_R, KEY_S, TS, filled(0x22), filled(0x11)));
    }

    @Test
    public void bothSidesShowTheSameCode() throws Exception {
        long now = 1000;
        LinkPairingProtocol.Outgoing req = new LinkPairingProtocol.Outgoing(TS, filled(0x11), now);
        assertEquals(COMMIT_11, req.commitment());
        assertNull("no reveal before the nonce", req.revealHex());
        LinkPairingProtocol.Incoming resp = LinkPairingProtocol.Incoming.fromRequest(2, req.commitment(), TS, filled(0x22), now);
        String codeR = req.onNonce(resp.nonceHex(), KEY_R, KEY_S, now);
        String codeS = resp.onReveal(req.revealHex(), KEY_S, KEY_R, now);
        assertEquals("8B3F751D", codeR);
        assertEquals("8B3F751D", codeS);
        assertTrue(req.isRevealed());
        assertTrue(resp.isRevealed());
    }

    @Test
    public void aRequestThatIsNotV2IsAVersionMismatch() {
        assertEquals(LinkPairingProtocol.Refusal.VERSION_MISMATCH, refusal(() -> LinkPairingProtocol.Incoming.fromRequest(null, COMMIT_11, TS, filled(0x22), 0)));
        assertEquals(LinkPairingProtocol.Refusal.VERSION_MISMATCH, refusal(() -> LinkPairingProtocol.Incoming.fromRequest(3, COMMIT_11, TS, filled(0x22), 0)));
        assertEquals(LinkPairingProtocol.Refusal.VERSION_MISMATCH, refusal(() -> LinkPairingProtocol.Incoming.fromRequest("2", COMMIT_11, TS, filled(0x22), 0)));
        assertEquals(LinkPairingProtocol.Refusal.VERSION_MISMATCH, refusal(() -> LinkPairingProtocol.Incoming.fromRequest(2.5, COMMIT_11, TS, filled(0x22), 0)));
        assertTrue(LinkPairingProtocol.Incoming.speaksV2(2L));
    }

    @Test
    public void aMalformedCommitmentIsRefused() {
        for (String commit : new String[] { null, "", "abc", repeat("zz", 32), repeat("00", 33) }) {
            assertEquals(commit, LinkPairingProtocol.Refusal.MALFORMED, refusal(() -> LinkPairingProtocol.Incoming.fromRequest(2, commit, TS, filled(0x22), 0)));
        }
    }

    @Test
    public void aWrongRevealIsRefusedAndShowsNoCode() throws Exception {
        LinkPairingProtocol.Incoming resp = LinkPairingProtocol.Incoming.fromRequest(2, COMMIT_11, TS, filled(0x22), 0);
        assertEquals(LinkPairingProtocol.Refusal.WRONG_REVEAL, refusal(() -> resp.onReveal(repeat("33", 32), KEY_S, KEY_R, 0)));
        assertFalse(resp.isRevealed());
        assertEquals(LinkPairingProtocol.Refusal.MALFORMED, refusal(() -> resp.onReveal("11", KEY_S, KEY_R, 0)));
        assertEquals(LinkPairingProtocol.Refusal.MALFORMED, refusal(() -> resp.onReveal(null, KEY_S, KEY_R, 0)));
        // Upper-case hex is the same nonce.
        assertEquals("8B3F751D", resp.onReveal(repeat("11", 32).toUpperCase(), KEY_S, KEY_R, 0));
    }

    @Test
    public void aSecondNonceOrRevealChangesNothing() throws Exception {
        LinkPairingProtocol.Outgoing req = new LinkPairingProtocol.Outgoing(TS, filled(0x11), 0);
        LinkPairingProtocol.Incoming resp = LinkPairingProtocol.Incoming.fromRequest(2, req.commitment(), TS, filled(0x22), 0);
        req.onNonce(resp.nonceHex(), KEY_R, KEY_S, 0);
        resp.onReveal(req.revealHex(), KEY_S, KEY_R, 0);
        assertEquals(LinkPairingProtocol.Refusal.OUT_OF_ORDER, refusal(() -> req.onNonce(repeat("44", 32), KEY_R, KEY_S, 0)));
        assertEquals(repeat("11", 32), req.revealHex());
        assertEquals(LinkPairingProtocol.Refusal.OUT_OF_ORDER, refusal(() -> resp.onReveal(repeat("11", 32), KEY_S, KEY_R, 0)));
        assertEquals(LinkPairingProtocol.Refusal.OUT_OF_ORDER, refusal(() -> resp.onReveal(repeat("55", 32), KEY_S, KEY_R, 0)));
    }

    @Test
    public void aResentRequestIsRecognised() throws Exception {
        LinkPairingProtocol.Incoming resp = LinkPairingProtocol.Incoming.fromRequest(2, COMMIT_11, TS, filled(0x22), 0);
        assertTrue(resp.isSameRequest(COMMIT_11, TS));
        assertFalse(resp.isSameRequest(COMMIT_11, TS + 1));
        assertFalse(resp.isSameRequest(LinkPairingProtocol.commitment(filled(0x66)), TS));
        assertFalse(resp.isSameRequest(null, TS));
    }

    @Test
    public void stepsAfterTheirDeadlineAreRefused() throws Exception {
        LinkPairingProtocol.Outgoing req = new LinkPairingProtocol.Outgoing(TS, filled(0x11), 0);
        LinkPairingProtocol.Incoming resp = LinkPairingProtocol.Incoming.fromRequest(2, req.commitment(), TS, filled(0x22), 0);
        long lateNonce = LinkPairingProtocol.NONCE_TIMEOUT_MS + 1;
        assertTrue(req.nonceOverdue(lateNonce));
        assertEquals(LinkPairingProtocol.Refusal.EXPIRED, refusal(() -> req.onNonce(resp.nonceHex(), KEY_R, KEY_S, lateNonce)));

        LinkPairingProtocol.Outgoing req2 = new LinkPairingProtocol.Outgoing(TS, filled(0x11), 0);
        req2.onNonce(resp.nonceHex(), KEY_R, KEY_S, 0);
        long lateReveal = LinkPairingProtocol.REVEAL_TIMEOUT_MS + 1;
        assertEquals(LinkPairingProtocol.Refusal.EXPIRED, refusal(() -> resp.onReveal(req2.revealHex(), KEY_S, KEY_R, lateReveal)));
        assertFalse(req2.nonceOverdue(3_600_000));
    }

    @Test
    public void noncesAreFresh() {
        assertFalse(Arrays.equals(LinkPairingProtocol.randomNonce(), LinkPairingProtocol.randomNonce()));
        assertEquals(32, LinkPairingProtocol.randomNonce().length);
    }
}
