package in.rodix.link.security;

// The browser portal's limits, apart from its HTTP code so tests can pin them.
//  - It stops by itself after IDLE_STOP_MS without a guest (none waiting, none admitted), like the
//    desktop's portal (core/portal.rs): a forgotten portal would otherwise keep a port open to the
//    whole network, and its watchdog running, until the app was killed.
//  - An upload is refused up front when it is larger than MAX_UPLOAD_BYTES, or would leave less than
//    FREE_SPACE_RESERVE_BYTES free, so a browser cannot fill the phone's storage.
public final class LinkPortalLimits {
    public static final long IDLE_STOP_MS = 10L * 60 * 1000;
    public static final long MAX_UPLOAD_BYTES = 16L * 1024 * 1024 * 1024;
    public static final long FREE_SPACE_RESERVE_BYTES = 512L * 1024 * 1024;

    private LinkPortalLimits() {}

    /** Whether the portal has gone unused long enough to stop. */
    public static boolean idleStop(long now, long lastGuestAt, boolean anyGuest) {
        return !anyGuest && now - lastGuestAt >= IDLE_STOP_MS;
    }

    /** 0 when an upload of this length fits; otherwise the HTTP status to refuse it with
     *  (413 too large, 507 not enough space). usableBytes < 0 means unknown, which is not refused. */
    public static int uploadRefusal(long length, long usableBytes) {
        if (length > MAX_UPLOAD_BYTES) return 413;
        if (usableBytes >= 0 && length > usableBytes - FREE_SPACE_RESERVE_BYTES) return 507;
        return 0;
    }
}
