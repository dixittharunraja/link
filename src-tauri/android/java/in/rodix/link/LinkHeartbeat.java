package in.rodix.link;

// When the main connection sends a heartbeat and when it gives up on a peer. The same rules run in
// core/transport.rs, so both ends agree:
//  - a heartbeat goes out only if nothing at all was sent on that connection for the interval;
//  - the interval is ACTIVE_INTERVAL_MS while this side has a session with that peer (a remote control
//    or camera stream, input relay, a file transfer, audio, the speed test; see LinkSessions) and
//    IDLE_INTERVAL_MS otherwise, so an idle phone sends one small packet per peer every 25 s;
//  - a connection on which nothing was received for DEAD_AFTER_MS is dead (any packet counts).
// TCP keepalive is on as well, as a backstop. Pure, so tests can pin the schedule.
final class LinkHeartbeat {
    static final long ACTIVE_INTERVAL_MS = 4_000;
    static final long IDLE_INTERVAL_MS = 25_000;
    static final long DEAD_AFTER_MS = 80_000;

    private LinkHeartbeat() {}

    static long interval(boolean activeSession) {
        return activeSession ? ACTIVE_INTERVAL_MS : IDLE_INTERVAL_MS;
    }

    static boolean isDead(long now, long lastRxAt) {
        return now - lastRxAt >= DEAD_AFTER_MS;
    }

    static boolean shouldSend(long now, long lastTxAt, boolean activeSession) {
        return now - lastTxAt >= interval(activeSession);
    }

    /** How long until this connection next needs looking at: its next heartbeat or the moment it
     *  would count as dead, whichever is sooner. Never negative. */
    static long nextDueIn(long now, long lastTxAt, long lastRxAt, boolean activeSession) {
        long send = lastTxAt + interval(activeSession) - now;
        long dead = lastRxAt + DEAD_AFTER_MS - now;
        return Math.max(0, Math.min(send, dead));
    }
}
