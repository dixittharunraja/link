package in.rodix.link;

import in.rodix.link.security.LinkPolicy;
import in.rodix.link.security.LinkShareUris;
import in.rodix.link.security.LinkStreamTokens;
import in.rodix.link.security.LinkPortalLimits;
import in.rodix.link.net.LinkSweepSchedule;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.util.Arrays;
import java.util.Collections;

/** The pure rules behind the share entry points, stream URLs, the portal, the heartbeat, the subnet
 *  sweep, sessions and remote-control input. */
public class LinkPureRulesTest {
    private static final String OWN = "in.rodix.link";

    // ---- shared items (ShareActivity, MainActivity) ----

    @Test
    public void anotherAppsContentUriIsAccepted() {
        assertTrue(LinkShareUris.acceptable("content", "com.android.providers.media.documents", OWN));
        assertTrue(LinkShareUris.acceptable("CONTENT", "media", OWN));
        assertTrue(LinkShareUris.acceptable("content", "10@media", OWN));
    }

    @Test
    public void fileAndOtherSchemesAreRefused() {
        assertFalse(LinkShareUris.acceptable("file", "", OWN));
        assertFalse(LinkShareUris.acceptable("file", null, OWN));
        assertFalse(LinkShareUris.acceptable("http", "example.com", OWN));
        assertFalse(LinkShareUris.acceptable(null, "media", OWN));
        assertFalse(LinkShareUris.acceptable("content", null, OWN));
        assertFalse(LinkShareUris.acceptable("content", "", OWN));
    }

    @Test
    public void linksOwnAuthoritiesAreRefused() {
        assertFalse(LinkShareUris.acceptable("content", "in.rodix.link.fileprovider", OWN));
        assertFalse(LinkShareUris.acceptable("content", "in.rodix.link.shizuku", OWN));
        assertFalse(LinkShareUris.acceptable("content", "IN.RODIX.LINK.FILEPROVIDER", OWN));
        assertFalse(LinkShareUris.acceptable("content", "0@in.rodix.link.fileprovider", OWN));
        // The debug build is refused its own and the release build's authorities.
        assertFalse(LinkShareUris.acceptable("content", "in.rodix.link.debug.fileprovider", OWN + ".debug"));
        assertFalse(LinkShareUris.acceptable("content", "in.rodix.link.fileprovider", OWN + ".debug"));
        // A different app that merely shares a prefix is someone else.
        assertTrue(LinkShareUris.acceptable("content", "in.rodix.linkother.files", OWN));
    }

    @Test
    public void confirmationListsUpToFiveNames() {
        assertEquals("a\nb", LinkShareUris.summary(Arrays.asList("a", "b"), 2, 0));
        assertEquals("1\n2\n3\n4\n5\nand 2 more", LinkShareUris.summary(Arrays.asList("1", "2", "3", "4", "5", "6", "7"), 7, 0));
        assertTrue(LinkShareUris.summary(Collections.singletonList("a"), 1, 500).contains("only the first 500"));
    }

    // ---- stream URL tokens ----

    @Test
    public void aTokenOpensExactlyItsFile() {
        LinkStreamTokens tokens = new LinkStreamTokens();
        String t1 = tokens.issue("dev", "/a.mp4", 0);
        String t2 = tokens.issue("dev", "/b.mp4", 0);
        assertEquals(64, t1.length());
        assertNotEquals(t1, t2);
        assertEquals("/a.mp4", tokens.redeem(t1, 1).path);
        assertEquals("dev", tokens.redeem(t1, 1).deviceId);
        assertEquals("/b.mp4", tokens.redeem(t2, 1).path);
        assertNull(tokens.redeem(t1.substring(0, 63) + (t1.charAt(63) == '0' ? '1' : '0'), 1));
        assertNull(tokens.redeem(null, 1));
        assertNull(tokens.redeem("short", 1));
    }

    @Test
    public void anUnusedTokenExpiresAfterThirtyMinutes() {
        LinkStreamTokens tokens = new LinkStreamTokens();
        String t = tokens.issue("dev", "/a.mp4", 0);
        assertNotNull(tokens.redeem(t, LinkStreamTokens.IDLE_MS - 1));
        // Used just now, so the idle clock starts again.
        assertNotNull(tokens.redeem(t, 2 * LinkStreamTokens.IDLE_MS - 2));
        assertNull(tokens.redeem(t, 3 * LinkStreamTokens.IDLE_MS));
    }

    @Test
    public void aTokenLastsTwelveHoursAtMostEvenWhenUsed() {
        LinkStreamTokens tokens = new LinkStreamTokens();
        String t = tokens.issue("dev", "/a.mp4", 0);
        long now = 0;
        while (now + LinkStreamTokens.IDLE_MS / 2 < LinkStreamTokens.MAX_MS) {
            now += LinkStreamTokens.IDLE_MS / 2;
            assertNotNull(tokens.redeem(t, now));
        }
        assertNull(tokens.redeem(t, LinkStreamTokens.MAX_MS));
    }

    @Test
    public void atMost256TokensLiveAndTheLeastRecentlyUsedGoesFirst() {
        LinkStreamTokens tokens = new LinkStreamTokens();
        String first = tokens.issue("dev", "/0", 0);
        String second = tokens.issue("dev", "/1", 1);
        assertNotNull(tokens.redeem(first, 2)); // first is now more recent than second
        for (int i = 2; i < LinkStreamTokens.MAX_TOKENS + 1; i++) tokens.issue("dev", "/" + i, 3 + i);
        assertEquals(LinkStreamTokens.MAX_TOKENS, tokens.size());
        assertNull(tokens.redeem(second, 1000));
        assertNotNull(tokens.redeem(first, 1000));
    }

    @Test
    public void theTokenIsTheFirstPathSegment() {
        assertEquals("abc", LinkFsStreamServer.tokenOf("/abc/movie.mkv"));
        assertEquals("abc", LinkFsStreamServer.tokenOf("/abc?x=1"));
        assertEquals("abc", LinkFsStreamServer.tokenOf("/abc"));
        assertNull(LinkFsStreamServer.tokenOf("abc/movie.mkv"));
        assertNull(LinkFsStreamServer.tokenOf(null));
    }

    // ---- the browser portal ----

    @Test
    public void portalStopsAfterTenIdleMinutes() {
        assertFalse(LinkPortalLimits.idleStop(LinkPortalLimits.IDLE_STOP_MS - 1, 0, false));
        assertTrue(LinkPortalLimits.idleStop(LinkPortalLimits.IDLE_STOP_MS, 0, false));
        // Never while a guest is waiting or admitted.
        assertFalse(LinkPortalLimits.idleStop(10 * LinkPortalLimits.IDLE_STOP_MS, 0, true));
    }

    @Test
    public void uploadsAreCappedAndMustFit() {
        long gb = 1024L * 1024 * 1024;
        assertEquals(0, LinkPortalLimits.uploadRefusal(gb, 10 * gb));
        assertEquals(413, LinkPortalLimits.uploadRefusal(LinkPortalLimits.MAX_UPLOAD_BYTES + 1, 1000 * gb));
        assertEquals(507, LinkPortalLimits.uploadRefusal(gb, gb));
        assertEquals(507, LinkPortalLimits.uploadRefusal(1, LinkPortalLimits.FREE_SPACE_RESERVE_BYTES));
        assertEquals(0, LinkPortalLimits.uploadRefusal(gb, -1));
    }

    // ---- heartbeat ----

    @Test
    public void heartbeatGoesOutOnlyAfterTheIntervalWithoutSending() {
        assertFalse(LinkHeartbeat.shouldSend(24_999, 0, false));
        assertTrue(LinkHeartbeat.shouldSend(25_000, 0, false));
        assertFalse(LinkHeartbeat.shouldSend(3_999, 0, true));
        assertTrue(LinkHeartbeat.shouldSend(4_000, 0, true));
    }

    @Test
    public void connectionIsDeadAfterEightySecondsOfSilence() {
        assertFalse(LinkHeartbeat.isDead(79_999, 0));
        assertTrue(LinkHeartbeat.isDead(80_000, 0));
    }

    @Test
    public void nextLookIsTheSoonerOfHeartbeatAndDeath() {
        assertEquals(25_000, LinkHeartbeat.nextDueIn(0, 0, 0, false));
        assertEquals(4_000, LinkHeartbeat.nextDueIn(0, 0, 0, true));
        // Sent just now, but silent for 70 s: death is due first.
        assertEquals(10_000, LinkHeartbeat.nextDueIn(70_000, 70_000, 0, false));
        assertEquals(0, LinkHeartbeat.nextDueIn(100_000, 0, 0, false));
    }

    // ---- subnet sweep ----

    @Test
    public void sweepBacksOffWhileTheScreenIsOn() {
        LinkSweepSchedule s = new LinkSweepSchedule();
        assertTrue(s.shouldSweep(0, true, false));
        long t = 0;
        long[] expected = {60_000, 120_000, 240_000, 480_000, 900_000, 900_000};
        for (long step : expected) {
            assertFalse(s.shouldSweep(t + step - 1, true, false));
            assertTrue(s.shouldSweep(t + step, true, false));
            t += step;
        }
    }

    @Test
    public void sweepWaitsForTheScreenButNotForANetworkChange() {
        LinkSweepSchedule s = new LinkSweepSchedule();
        assertFalse(s.shouldSweep(0, false, false));
        assertTrue(s.shouldSweep(0, false, true));
        // A network change starts the backoff over at its first step.
        assertFalse(s.shouldSweep(59_999, true, false));
        assertTrue(s.shouldSweep(60_000, true, false));
    }

    @Test
    public void resetStartsOver() {
        LinkSweepSchedule s = new LinkSweepSchedule();
        assertTrue(s.shouldSweep(0, true, false));
        s.reset();
        assertTrue(s.shouldSweep(1, true, false));
        assertEquals(900_000, LinkSweepSchedule.delayAfter(99));
    }

    // ---- sessions ----

    @Test
    public void sessionsMakeAPeerActiveUntilTheyEnd() {
        LinkSessions.Table t = new LinkSessions.Table();
        assertFalse(t.isActive("a", 0));
        t.begin("a", LinkSessions.Kind.TRANSFER);
        t.begin("a", LinkSessions.Kind.TRANSFER);
        assertTrue(t.isActive("a", 0));
        assertFalse(t.isActive("b", 0));
        assertFalse(t.anyRealtime(0));
        t.end("a", LinkSessions.Kind.TRANSFER);
        assertTrue(t.isActive("a", 0));
        t.end("a", LinkSessions.Kind.TRANSFER);
        assertFalse(t.isActive("a", 0));
    }

    @Test
    public void touchedSessionsLapse() {
        LinkSessions.Table t = new LinkSessions.Table();
        t.touch("a", LinkSessions.Kind.INPUT, 0);
        assertTrue(t.isActive("a", LinkSessions.TOUCH_MS - 1));
        assertTrue(t.anyRealtime(LinkSessions.TOUCH_MS - 1));
        assertFalse(t.isActive("a", LinkSessions.TOUCH_MS));
        assertFalse(t.anyRealtime(LinkSessions.TOUCH_MS));
    }

    @Test
    public void onlyStreamsAndInputAreRealtime() {
        LinkSessions.Table t = new LinkSessions.Table();
        t.begin("a", LinkSessions.Kind.SPEED_TEST);
        assertFalse(t.anyRealtime(0));
        t.begin("a", LinkSessions.Kind.REMOTE_CONTROL);
        assertTrue(t.anyRealtime(0));
    }

    // ---- remote-control input ----

    @Test
    public void aPresenterOnlyTurnsSlidesWhenRemoteInputIsOff() {
        for (int slideKey : new int[] {8, 9, 14, 25}) {
            assertTrue(LinkPolicy.acceptSpecialKey(slideKey, true, false));
        }
        // Enter, arrows, backspace, select-all, copy, paste and cut need the Remote input switch.
        for (int key : new int[] {1, 4, 5, 6, 7, 12, 40, 41, 42, 43}) {
            assertFalse(LinkPolicy.acceptSpecialKey(key, true, false));
            assertTrue(LinkPolicy.acceptSpecialKey(key, false, true));
        }
        assertFalse(LinkPolicy.acceptSpecialKey(8, false, false));
    }

    @Test
    public void remoteControlInputNeedsTheSwitchAndTheRunningScreenSession() {
        assertTrue(LinkPolicy.acceptRemoteControlInput("pc", true, true, false, "pc"));
        assertFalse(LinkPolicy.acceptRemoteControlInput("pc", false, true, false, "pc"));
        assertFalse(LinkPolicy.acceptRemoteControlInput("pc", true, false, false, "pc"));
        assertFalse(LinkPolicy.acceptRemoteControlInput("pc", true, true, true, "pc"));
        assertFalse(LinkPolicy.acceptRemoteControlInput("pc", true, true, false, "other"));
        assertFalse(LinkPolicy.acceptRemoteControlInput(null, true, true, false, null));
    }

    @Test
    public void aPairedGuestNeedsItsOwnSwitchForTheMode() {
        assertEquals("presenter", LinkPolicy.guestModePermission("presenter"));
        assertEquals("remotecontrol", LinkPolicy.guestModePermission("remotecontrol"));
        assertEquals("remotecontrol", LinkPolicy.guestModePermission("extendscreen"));
        assertEquals("remoteinput", LinkPolicy.guestModePermission("touchpad"));
        assertEquals("remoteinput", LinkPolicy.guestModePermission("anything-else"));
        assertTrue(Arrays.asList(LinkCapabilitiesSchema.ALL_PERMISSION_KEYS).contains("joystick"));
    }

    @Test
    public void permissionVersionChangesOnEverySave() {
        long before = LinkDevicePermissions.version();
        LinkDevicePermissions.useMemoryStorageForTests(null);
        assertNotEquals(before, LinkDevicePermissions.version());
        assertSame(LinkDevicePermissions.getAll(null), LinkDevicePermissions.getAll(null));
    }
}
