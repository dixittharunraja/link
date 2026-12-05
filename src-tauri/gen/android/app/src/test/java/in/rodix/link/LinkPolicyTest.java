package in.rodix.link;

import in.rodix.link.security.LinkPolicy;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.net.InetAddress;

import org.junit.Test;

// Local JVM tests for the security decisions in LinkPolicy. They need no device: LinkPolicy uses
// only plain Java types.
public class LinkPolicyTest {

    // ---- Device ids ----

    @Test
    public void acceptsIdsBothSidesGenerate() {
        // 32 hex characters: Uuid::new_v4().simple() on the desktop, generateDeviceId() here.
        assertTrue(LinkPolicy.isValidDeviceId("0123456789abcdef0123456789abcdef"));
        // Hyphenated UUID kept by older desktop installs.
        assertTrue(LinkPolicy.isValidDeviceId("01234567-89ab-cdef-0123-456789abcdef"));
    }

    @Test
    public void rejectsMalformedAndReservedIds() {
        assertFalse(LinkPolicy.isValidDeviceId(null));
        assertFalse(LinkPolicy.isValidDeviceId(""));
        assertFalse(LinkPolicy.isValidDeviceId("abc"));
        assertFalse(LinkPolicy.isValidDeviceId("0123456789abcdef0123456789abcde")); // 31
        assertFalse(LinkPolicy.isValidDeviceId("0123456789abcdef0123456789abcdef0123456")); // 39
        assertFalse(LinkPolicy.isValidDeviceId("guest-rc:192.168.1.20"));
        assertFalse(LinkPolicy.isValidDeviceId("guest-rc:0123456789abcdef0123456789"));
        assertFalse(LinkPolicy.isValidDeviceId("0123456789abcdef 123456789abcdef0"));
        assertFalse(LinkPolicy.isValidDeviceId("0123456789abcdef/123456789abcdef0"));
        assertFalse(LinkPolicy.isValidDeviceId("0123456789abcdef\n123456789abcdef0"));
    }

    // ---- Remote control ----

    private static final String VIEWER = "0123456789abcdef0123456789abcdef";
    private static final String OTHER = "fedcba9876543210fedcba9876543210";

    @Test
    public void onlyTheSessionViewerMaySignal() {
        assertTrue(LinkPolicy.acceptRemoteControlSignal(VIEWER, VIEWER, "webrtc_answer", false));
        assertTrue(LinkPolicy.acceptRemoteControlSignal(VIEWER, VIEWER, "webrtc_candidate", false));
        assertFalse(LinkPolicy.acceptRemoteControlSignal(OTHER, VIEWER, "webrtc_answer", true));
        assertFalse(LinkPolicy.acceptRemoteControlSignal(OTHER, VIEWER, "webrtc_candidate", true));
        assertFalse(LinkPolicy.acceptRemoteControlSignal(OTHER, VIEWER, "request", true));
        assertFalse(LinkPolicy.acceptRemoteControlSignal(null, VIEWER, "request", true));
        assertFalse(LinkPolicy.acceptRemoteControlSignal(VIEWER, null, "request", true));
    }

    @Test
    public void renegotiationNeedsThePermission() {
        assertTrue(LinkPolicy.acceptRemoteControlSignal(VIEWER, VIEWER, "request", true));
        assertFalse(LinkPolicy.acceptRemoteControlSignal(VIEWER, VIEWER, "request", false));
    }

    @Test
    public void onlyRemoteControlGuestsMayControl() {
        assertTrue(LinkPolicy.guestMayRemoteControl("remotecontrol"));
        assertFalse(LinkPolicy.guestMayRemoteControl("touchpad"));
        assertFalse(LinkPolicy.guestMayRemoteControl("presenter"));
        assertFalse(LinkPolicy.guestMayRemoteControl("extendscreen"));
        assertFalse(LinkPolicy.guestMayRemoteControl(null));
        assertFalse(LinkPolicy.guestMayRemoteControl("RemoteControl"));
    }

    // ---- Notifications ----

    private static final int PUBLIC = 1;
    private static final int PRIVATE = LinkPolicy.VISIBILITY_PRIVATE;
    private static final int SECRET = LinkPolicy.VISIBILITY_SECRET;
    private static final int NONE = LinkPolicy.VISIBILITY_NO_OVERRIDE;

    @Test
    public void secretNotificationsStayOnThePhone() {
        assertEquals(LinkPolicy.MIRROR_SKIP, LinkPolicy.notificationMirrorMode(SECRET, NONE, "Alice", "hi"));
        // The user's own "don't show" setting wins over the app's public flag.
        assertEquals(LinkPolicy.MIRROR_SKIP, LinkPolicy.notificationMirrorMode(PUBLIC, SECRET, "Alice", "hi"));
    }

    @Test
    public void userHiddenContentIsRedacted() {
        assertEquals(LinkPolicy.MIRROR_REDACTED, LinkPolicy.notificationMirrorMode(PUBLIC, PRIVATE, "Alice", "hi"));
    }

    @Test
    public void ordinaryMessagesMirrorInFull() {
        // VISIBILITY_PRIVATE is every app's default, so it alone does not hide anything.
        assertEquals(LinkPolicy.MIRROR_FULL, LinkPolicy.notificationMirrorMode(PRIVATE, NONE, "Alice", "See you at 5pm"));
        assertEquals(LinkPolicy.MIRROR_FULL, LinkPolicy.notificationMirrorMode(PUBLIC, NONE, "Shop", "Your order 123456 has shipped"));
        assertEquals(LinkPolicy.MIRROR_FULL, LinkPolicy.notificationMirrorMode(PRIVATE, NONE, (String) null, null));
        assertEquals(LinkPolicy.MIRROR_FULL, LinkPolicy.notificationMirrorMode(PRIVATE, NONE));
    }

    @Test
    public void oneTimeCodesAreRedacted() {
        assertEquals(LinkPolicy.MIRROR_REDACTED, LinkPolicy.notificationMirrorMode(PUBLIC, NONE, "Bank", "Your OTP is 482913. Do not share it."));
        assertEquals(LinkPolicy.MIRROR_REDACTED, LinkPolicy.notificationMirrorMode(PRIVATE, NONE, "123456 is your verification code", null));
        assertEquals(LinkPolicy.MIRROR_REDACTED, LinkPolicy.notificationMirrorMode(PRIVATE, NONE, "Sign-in", "Use code 482 913 to sign in"));
        // The code may only be in the ticker.
        assertEquals(LinkPolicy.MIRROR_REDACTED, LinkPolicy.notificationMirrorMode(PRIVATE, NONE, "Messages", "New message", "G-4821 is your login code"));
    }

    @Test
    public void otpHeuristic() {
        assertTrue(LinkPolicy.looksLikeOneTimeCode("OTP: 4821"));
        assertTrue(LinkPolicy.looksLikeOneTimeCode("Your security code is 12345678"));
        assertTrue(LinkPolicy.looksLikeOneTimeCode("Enter PIN 0042 to confirm"));
        assertTrue(LinkPolicy.looksLikeOneTimeCode("Verification: 123-456"));
        assertFalse(LinkPolicy.looksLikeOneTimeCode(null));
        assertFalse(LinkPolicy.looksLikeOneTimeCode("Lunch at 1230?"));                    // no keyword
        assertFalse(LinkPolicy.looksLikeOneTimeCode("Use the promo code SPRING"));          // no number
        assertFalse(LinkPolicy.looksLikeOneTimeCode("Call code red at 9876543210"));        // 10 digits
        assertFalse(LinkPolicy.looksLikeOneTimeCode("Ref code 123456789"));                 // 9 digits
        assertFalse(LinkPolicy.looksLikeOneTimeCode("Your code review has 3 comments"));    // short number
        assertFalse(LinkPolicy.looksLikeOneTimeCode("Barcode 12345678"));                   // "code" inside a word
        assertFalse(LinkPolicy.looksLikeOneTimeCode("Verification of 1,500.25 payment"));   // amount, not a code
    }

    // ---- Networks ----

    private static InetAddress addr(String literal) throws Exception {
        return InetAddress.getByName(literal); // literals only: no DNS lookup
    }

    @Test
    public void localNetworkAddresses() throws Exception {
        assertTrue(LinkPolicy.isLocalNetworkAddress(addr("192.168.1.5")));
        assertTrue(LinkPolicy.isLocalNetworkAddress(addr("10.0.0.7")));
        assertTrue(LinkPolicy.isLocalNetworkAddress(addr("172.20.1.1")));
        assertTrue(LinkPolicy.isLocalNetworkAddress(addr("127.0.0.1")));
        assertTrue(LinkPolicy.isLocalNetworkAddress(addr("169.254.3.4")));
        assertTrue(LinkPolicy.isLocalNetworkAddress(addr("fe80::1")));
        assertTrue(LinkPolicy.isLocalNetworkAddress(addr("fd12:3456::1")));
        assertTrue(LinkPolicy.isLocalNetworkAddress(addr("::ffff:192.168.43.10")));
        assertFalse(LinkPolicy.isLocalNetworkAddress(addr("8.8.8.8")));
        assertFalse(LinkPolicy.isLocalNetworkAddress(addr("100.64.1.1")));
        assertFalse(LinkPolicy.isLocalNetworkAddress(addr("2001:db8::1")));
        assertFalse(LinkPolicy.isLocalNetworkAddress(null));
    }

    // ---- Rate limiting ----

    @Test
    public void rateLimiterCapsEachKey() {
        LinkPolicy.RateLimiter limiter = new LinkPolicy.RateLimiter(3, 60_000);
        long t = 1_000_000;
        assertTrue(limiter.tryAcquire("10.0.0.2", t));
        assertTrue(limiter.tryAcquire("10.0.0.2", t + 1));
        assertTrue(limiter.tryAcquire("10.0.0.2", t + 2));
        assertFalse(limiter.tryAcquire("10.0.0.2", t + 3));
        // Another address has its own budget.
        assertTrue(limiter.tryAcquire("10.0.0.3", t + 3));
        // Once the oldest prompt is a full window old, one more is allowed, and only one.
        assertTrue(limiter.tryAcquire("10.0.0.2", t + 60_000));
        assertFalse(limiter.tryAcquire("10.0.0.2", t + 60_000));
    }

    @Test
    public void rateLimiterMemoryIsBounded() {
        LinkPolicy.RateLimiter limiter = new LinkPolicy.RateLimiter(1, 60_000);
        long t = 5_000_000;
        for (int i = 0; i < 256; i++) assertTrue(limiter.tryAcquire("k" + i, t));
        // Full of fresh keys: a new one is refused instead of growing the map.
        assertFalse(limiter.tryAcquire("new", t + 1));
        // After the window the stale keys are pruned and new ones fit again.
        assertTrue(limiter.tryAcquire("new", t + 60_000));
    }

    // ---- openExternal: "Open in Maps" ----

    @Test
    public void acceptsTheMapLinkShape() {
        assertTrue(LinkPolicy.isMapLink("https://www.openstreetmap.org/?mlat=12.971599&mlon=77.594566#map=15/12.971599/77.594566"));
        assertTrue(LinkPolicy.isMapLink("https://www.openstreetmap.org/?mlat=-33.868820&mlon=-151.209296#map=11/-33.868820/-151.209296"));
        assertTrue(LinkPolicy.isMapLink("https://www.openstreetmap.org/?mlat=0.000000&mlon=180.000000&zoom=17"));
        assertTrue(LinkPolicy.isMapLink("https://www.openstreetmap.org/?lat=1&lon=2"));
    }

    @Test
    public void refusesAnythingElse() {
        assertFalse(LinkPolicy.isMapLink(null));
        assertFalse(LinkPolicy.isMapLink("http://www.openstreetmap.org/?mlat=1&mlon=2"));
        assertFalse(LinkPolicy.isMapLink("https://openstreetmap.org/?mlat=1&mlon=2"));
        assertFalse(LinkPolicy.isMapLink("https://www.openstreetmap.org.evil.test/?mlat=1&mlon=2"));
        assertFalse(LinkPolicy.isMapLink("https://www.openstreetmap.org:8443/?mlat=1&mlon=2"));
        assertFalse(LinkPolicy.isMapLink("https://user@www.openstreetmap.org/?mlat=1&mlon=2"));
        assertFalse(LinkPolicy.isMapLink("https://www.openstreetmap.org/edit?mlat=1&mlon=2"));
        assertFalse(LinkPolicy.isMapLink("https://www.openstreetmap.org/?mlat=1&mlat=2"));          // duplicate
        assertFalse(LinkPolicy.isMapLink("https://www.openstreetmap.org/?mlat=1&mlon=2&q=x"));      // other key
        assertFalse(LinkPolicy.isMapLink("https://www.openstreetmap.org/?mlat=91&mlon=2"));         // out of range
        assertFalse(LinkPolicy.isMapLink("https://www.openstreetmap.org/?mlat=1&mlon=180.5"));
        assertFalse(LinkPolicy.isMapLink("https://www.openstreetmap.org/?mlat=1e1&mlon=2"));        // exponent
        assertFalse(LinkPolicy.isMapLink("https://www.openstreetmap.org/?mlat=NaN&mlon=2"));
        assertFalse(LinkPolicy.isMapLink("https://www.openstreetmap.org/?mlat=%31&mlon=2"));        // encoded
        assertFalse(LinkPolicy.isMapLink("https://www.openstreetmap.org/?mlat=&mlon=2"));
        assertFalse(LinkPolicy.isMapLink("https://www.openstreetmap.org/?mlat=1&mlon=2&zoom=20"));
        assertFalse(LinkPolicy.isMapLink("https://www.openstreetmap.org/?mlat=1&mlon=2#layers=H"));
        assertFalse(LinkPolicy.isMapLink("https://www.openstreetmap.org/?mlat=1&mlon=2#map=15/1"));
        assertFalse(LinkPolicy.isMapLink("https://www.openstreetmap.org/?mlat=1&mlon=2#map=15/1/2/3"));
        assertFalse(LinkPolicy.isMapLink("https://www.openstreetmap.org/?mlat=1&mlon=2#map=25/1/2"));
        assertFalse(LinkPolicy.isMapLink("https://www.openstreetmap.org/?mlat=1&mlon=2#"));
        assertFalse(LinkPolicy.isMapLink("javascript:alert(1)//https://www.openstreetmap.org/"));
    }

    // ---- Pool times ----

    @Test
    public void peerTimesAreClampedToADayAhead() {
        long now = 1_700_000_000_000L;
        long day = 86_400_000L;
        assertEquals(now + day, LinkPolicy.latestPeerTime(now));
        assertEquals(now + day, Math.min(Long.MAX_VALUE, LinkPolicy.latestPeerTime(now)));
        assertEquals(now - 5, Math.min(now - 5, LinkPolicy.latestPeerTime(now)));
        assertEquals(Long.MAX_VALUE, LinkPolicy.latestPeerTime(Long.MAX_VALUE - 1));
    }

    // ---- File server roots ----

    @Test
    public void rootContainment() {
        assertTrue(LinkPolicy.isWithinRoot("/storage/emulated/0", "/storage/emulated/0"));
        assertTrue(LinkPolicy.isWithinRoot("/storage/emulated/0/DCIM/a.jpg", "/storage/emulated/0"));
        assertFalse(LinkPolicy.isWithinRoot("/storage/emulated/01/x", "/storage/emulated/0"));
        assertFalse(LinkPolicy.isWithinRoot("/data/data/in.rodix.link", "/storage/emulated/0"));
        assertFalse(LinkPolicy.isWithinRoot(null, "/storage/emulated/0"));
        assertFalse(LinkPolicy.isWithinRoot("/storage/emulated/0", null));
        assertFalse(LinkPolicy.isWithinRoot("/anything", ""));
    }
}
