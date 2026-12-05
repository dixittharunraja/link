package in.rodix.link;

import in.rodix.link.security.LinkPolicy;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

// The order in which a pair request is judged (LinkPairAdmission.judge): only a request that passes the
// version, rate limit, freshness and replay checks may use up the QR's one-time token.
public class LinkPairAdmissionTest {
    private static final long NOW_MS = 1_700_000_000_000L;
    private static final long TS = NOW_MS / 1000;

    private final LinkPolicy.RateLimiter limiter = new LinkPolicy.RateLimiter(5, 60_000);
    private final LinkPolicy.PairReplayGuard guard = new LinkPolicy.PairReplayGuard();
    private final LinkPairingWindow window = new LinkPairingWindow();

    private LinkPairAdmission.Verdict judge(Object version, long ts, String token, String ip, String fp, boolean visible) {
        return LinkPairAdmission.judge(version, ts, token, ip, fp, visible, NOW_MS, limiter, guard, window);
    }

    /** Whether the QR token still works: a valid v2 request from a fresh address gets QR. */
    private boolean tokenStillValid(String token) {
        return judge(2, TS + 7, token, "10.0.0.250", "fp-check", false) == LinkPairAdmission.Verdict.QR;
    }

    @Test
    public void anOldVersionRequestDoesNotConsumeTheQrToken() {
        String token = window.open(NOW_MS);
        assertEquals(LinkPairAdmission.Verdict.OLD_VERSION, judge(null, TS, token, "10.0.0.1", "fp-old", false));
        assertTrue(LinkPairAdmission.Verdict.OLD_VERSION.admitted());
        assertTrue(tokenStillValid(token));
    }

    @Test
    public void aStaleRequestDoesNotConsumeTheQrToken() {
        String token = window.open(NOW_MS);
        assertEquals(LinkPairAdmission.Verdict.STALE, judge(2, TS - 121, token, "10.0.0.2", "fp-a", false));
        assertTrue(tokenStillValid(token));
    }

    @Test
    public void aReplayedTimestampDoesNotConsumeTheQrToken() {
        String token = window.open(NOW_MS);
        // Another certificate took this timestamp first (an ordinary request on a visible device).
        assertEquals(LinkPairAdmission.Verdict.MANUAL, judge(2, TS, null, "10.0.0.3", "fp-first", true));
        assertEquals(LinkPairAdmission.Verdict.REPLAYED, judge(2, TS, token, "10.0.0.4", "fp-second", false));
        assertTrue(tokenStillValid(token));
    }

    @Test
    public void aRequestWithoutACertificateDoesNotConsumeTheQrToken() {
        String token = window.open(NOW_MS);
        assertEquals(LinkPairAdmission.Verdict.NO_CERTIFICATE, judge(2, TS, token, "10.0.0.5", null, false));
        assertTrue(tokenStillValid(token));
    }

    @Test
    public void aRateLimitedRequestDoesNotConsumeTheQrToken() {
        String token = window.open(NOW_MS);
        for (int i = 0; i < 5; i++) judge(null, TS, null, "10.0.0.6", "fp-flood", false);
        assertEquals(LinkPairAdmission.Verdict.RATE_LIMITED, judge(2, TS + 1, token, "10.0.0.6", "fp-flood", false));
        assertFalse(LinkPairAdmission.Verdict.RATE_LIMITED.admitted());
        assertTrue(tokenStillValid(token));
    }

    @Test
    public void aValidRequestConsumesTheTokenOnce() {
        String token = window.open(NOW_MS);
        assertEquals(LinkPairAdmission.Verdict.QR, judge(2, TS, token, "10.0.0.7", "fp-good", false));
        // Used: a second device presenting it is a conflict, and the token no longer works.
        assertEquals(LinkPairAdmission.Verdict.CONFLICT, judge(2, TS + 1, token, "10.0.0.8", "fp-late", false));
        assertFalse(tokenStillValid(token));
    }

    @Test
    public void aHiddenDeviceRefusesRequestsWithoutAToken() {
        window.open(NOW_MS);
        assertEquals(LinkPairAdmission.Verdict.CLOSED, judge(2, TS, null, "10.0.0.9", "fp-x", false));
        assertEquals(LinkPairAdmission.Verdict.BAD_TOKEN, judge(2, TS + 2, "made-up", "10.0.0.10", "fp-y", false));
    }

    @Test
    public void aUsedTokenIsReplacedAtOnceSoTheNextDeviceCanScan() {
        String first = window.open(NOW_MS);
        assertEquals(LinkPairAdmission.Verdict.QR, judge(2, TS, first, "10.0.0.13", "fp-one", false));
        String second = window.currentToken(NOW_MS);
        assertTrue(second != null && !second.equals(first));
        assertEquals(LinkPairAdmission.Verdict.QR, judge(2, TS + 1, second, "10.0.0.14", "fp-two", false));
        window.close();
        assertEquals(null, window.currentToken(NOW_MS));
    }
}
